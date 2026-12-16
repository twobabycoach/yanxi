// SPDX-License-Identifier: MPL-2.0
// Scheduling delegates to unmodified official ts-fsrs 6.0.1 / FSRS-7.
const { DefaultScheduler, FSRSVersion, Rating } = require('./vendor/node_modules/ts-fsrs/dist/index.umd.js');
const { sha256, randomUUID } = require('./runtime.cjs');
const { uuid, validSource, validResearch, researchHash, validFollowUp, recallFrame, studyHint } = require('./research-record.cjs');
const { poolPath, validCloze, clipboardFingerprint } = require('./review-pool.cjs');
const MODEL = 'FSRS-7';
const LIBRARY_VERSION = FSRSVersion.replace(/^v/, '');
const recallGrades = Object.freeze({ missed: Rating.Again, partial: Rating.Again, wrong: Rating.Again, assisted: Rating.Again,
  effortful: Rating.Hard, recalled: Rating.Good, fluent: Rating.Easy });
const hash = card => card.version === 2 ? researchHash(card)
  : sha256(JSON.stringify([card.question, card.answer]));
const clone = value => JSON.parse(JSON.stringify(value));
const validRecall = value => value?.version === 1 && uuid.test(value.id) && typeof value.question === 'string' && value.question.trim()
  && typeof value.answer === 'string' && value.answer.trim() && value.question.length + value.answer.length <= 100000
  && (value.groupId == null || uuid.test(value.groupId))
  && (value.origin == null || validSource(value.origin))
  && (value.kind !== 'cloze' || validCloze(value.cloze));
function revive(card) {
  const copy = { ...card };
  for (const key of ['dueAt', 'lastReviewAt']) if (copy[key] != null) { copy[key] = new Date(copy[key]); if (!Number.isFinite(copy[key].getTime())) throw Error('卡片日期无效，未改动复习记录。'); }
  return copy;
}
function parseCards(text, file) {
  const result = [];
  let fence = null, lines = [];
  for (const row of text.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    if (!row[0]) continue;
    const line = row[1];
    const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!fence) {
      if (match) {
        fence = { char: match[1][0], length: match[1].length, card: match[2].trim() === 'pfr-card', start: row.index };
        lines = [];
      }
      continue;
    }
    if (match && match[1][0] === fence.char && match[1].length >= fence.length && !match[2].trim()) {
      if (fence.card) {
        let value; try { value = JSON.parse(lines.join('\n')); } catch (_) { fence = null; continue; }
        if (validRecall(value) || validResearch(value)) {
          result.push({ ...value, file, hash: hash(value), start: fence.start, end: row.index + line.length });
        }
      }
      fence = null;
    } else lines.push(line);
  }
  return result;
}
function cardBlock({ question, answer, excerptID = null, created = new Date().toISOString(), frame, hint, origin }) {
  if (!question.trim() || !answer.trim()) throw Error('请填写问题和答案。');
  const cue = studyHint(hint);
  const value = { version: 1, id: randomUUID(), created, question: question.trim(), answer: answer.trim(), excerptID,
    ...(recallFrame(frame) && { frame }), ...(cue && { hint: cue }), ...(validSource(origin) && { origin }) };
  return '\n\n```pfr-card\n' + JSON.stringify(value, null, 2) + '\n```\n';
}
function distinctCards(cards) {
  const seen = new Map(), conflicts = new Set();
  for (const card of cards) {
    if (seen.has(card.id)) conflicts.add(card.id);
    seen.set(card.id, card);
  }
  return { cards: [...seen.values()].filter(card => !conflicts.has(card.id)), conflicts: [...conflicts] };
}
class ReviewEngine {
  constructor(storage) { this.storage = storage; this.data = { version: 1, model: MODEL, libraryVersion: LIBRARY_VERSION, retention: 0.9, cards: {}, logs: [] }; this.tail = Promise.resolve(); this.failed = null; }
  async init() {
    const raw = await this.storage.read();
    if (raw != null) {
      try {
        const data = JSON.parse(raw);
        if (data.version !== 1 || data.model !== MODEL || !data.cards || !Array.isArray(data.logs) || !(data.retention >= 0.7 && data.retention <= 0.97)) throw Error('不支持的数据版本或保留率');
        for (const [id, value] of Object.entries(data.cards)) {
          if (!uuid.test(id) || value.model !== MODEL || !Number.isInteger(value.revision) || value.revision < 0 || typeof value.hash !== 'string' || typeof value.file !== 'string' || typeof value.suspended !== 'boolean' || !value.state || value.state.cardId !== id || !value.state.dueAt || !['stability', 'stabilityFast', 'difficulty', 'scheduledDays', 'reps', 'lapses', 'learningStep'].every(k => Number.isFinite(value.state[k]) && value.state[k] >= 0) || ![0,1,2,3].includes(value.state.state)) throw Error('卡片状态不完整');
          revive(value.state);
        }
        this.data = { ...data, libraryVersion: LIBRARY_VERSION };
      } catch (e) { this.failed = '复习记录无法读取，已停止写入，请先恢复备份：' + e.message; throw Error(this.failed); }
    }
    this.scheduler = await DefaultScheduler({ version: MODEL, desiredRetention: this.data.retention, enableFuzz: false });
    const probe = this.scheduler.newCard({ now: new Date() });
    if (!('stabilityFast' in probe)) throw Error('未加载到 FSRS7，复习已停止。');
    return this;
  }
  refreshFromDisk() {
    // Serialize foreground sync with pending ratings. A malformed or missing
    // replacement must not advance the snapshot used for conflict detection.
    const task = this.tail.then(async () => {
      if (this.failed) throw Error(this.failed);
      const raw = await this.storage.snapshot();
      if (raw === this.storage.saved) return false;
      if (raw == null) throw Error('复习记录暂不可用，请等笔记库同步完成。');
      const current = await new ReviewEngine({ read: async () => raw }).init();
      // Grade/edit events are append-only, and even discarded excerpts retain
      // their identity. Never silently switch to a stale or divergent history.
      const remote = current.data;
      if (this.data.logs.some((log, i) => log?.id !== remote.logs[i]?.id)
        || this.data.logs.length > remote.logs.length
        || Object.entries(this.data.cards).some(([id, card]) =>
          !remote.cards[id] || remote.cards[id].revision < card.revision)
        || Object.keys(this.data.pool || {}).some(id => !remote.pool?.[id])
        || Object.keys(this.data.poolCards || {}).some(id => !remote.poolCards?.[id]))
        throw Error('同步文件缺少本机记录或作答历史不一致，未切换进度。请等同步完成后重新读取。');
      this.data = current.data;
      this.scheduler = current.scheduler;
      this.storage.saved = raw;
      return true;
    });
    this.tail = task.catch(() => {});
    return task;
  }
  mutate(work, didCommit = () => {}) {
    const task = this.tail.then(async () => {
      if (this.failed) throw Error(this.failed);
      const next = clone(this.data), result = await work(next);
      try { await this.storage.write(JSON.stringify(next, null, 2)); }
      catch (e) { if (e.uncertain) this.failed = '复习记录保存结果无法确认，已停止写入。请重新打开组件并检查备份。'; throw e; }
      this.data = next; didCommit(); return result;
    });
    this.tail = task.catch(() => {}); return task;
  }
  async synchronize(cards, now = new Date()) {
    const { cards: unique, conflicts } = distinctCards(cards);
    const changed = unique.some(c => !this.data.cards[c.id] || this.data.cards[c.id].file !== c.file);
    if (changed) await this.mutate(next => {
      for (const card of unique) {
        if (next.cards[card.id]) { next.cards[card.id].file = card.file; continue; }
        const created = new Date(card.created || now);
        if (!Number.isFinite(created.getTime()) || created > new Date(now.getTime() + 300000)) throw Error('卡片创建时间无效');
        const state = this.scheduler.newCard({ now: created }); state.cardId = card.id;
        next.cards[card.id] = { model: MODEL, file: card.file, hash: card.hash, revision: 0, suspended: false, state };
      }
    });
    return { cards: unique, conflicts };
  }
  status(card) {
    const saved = this.data.cards[card.id];
    if (!saved) throw Error('尚未建立卡片记录');
    return { revision: saved.revision, changed: saved.hash !== card.hash, suspended: saved.suspended, dueAt: new Date(saved.state.dueAt) };
  }
  due(cards, now = new Date()) { return cards.filter(c => { const s = this.status(c); return !s.changed && !s.suspended && s.dueAt <= now; }).sort((a, b) => this.status(a).dueAt - this.status(b).dueAt); }
  preview(card, now = new Date()) {
    const saved = this.data.cards[card.id]; if (!saved || saved.hash !== card.hash) throw Error('卡片内容已改变，请先选择如何处理历史');
    return [...this.scheduler.preview({ card: revive(saved.state), now })];
  }
  async rate(card, grade, expectedRevision, now = new Date(), judgmentCorrect, recall) {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw Error('回答时间无效');
    if (![Rating.Again, Rating.Hard, Rating.Good, Rating.Easy].includes(grade)) throw Error('无效的回答等级');
    if (recall && (recallGrades[recall.outcome] !== grade || (recall.outcome === 'assisted' && recall.hintSeen !== true))) {
      throw Error('本次回忆结果与复习等级不一致。');
    }
    return this.mutate(next => {
      const saved = next.cards[card.id];
      if (!saved || saved.hash !== card.hash || saved.revision !== expectedRevision || saved.suspended) throw Error('卡片已被修改或已经回答，请刷新后重试。');
      const before = revive(saved.state);
      if (before.lastReviewAt && now < before.lastReviewAt) throw Error('回答时间早于上次复习，未改动记录。');
      const result = this.scheduler.review({ card: before, grade, now });
      saved.state = result.card; saved.revision++;
      const judgment = card.version === 2 ? (typeof judgmentCorrect === 'boolean' ? { judgmentCorrect } : { selfRated: true }) : {};
      next.logs.push({ id: randomUUID(), model: MODEL, libraryVersion: LIBRARY_VERSION, cardID: card.id, cardVersion: card.version, hash: card.hash,
        review: result.revlog, before, after: result.card, created: now.toISOString(), ...judgment,
        ...(recall && { recall: { outcome: recall.outcome, hintSeen: recall.hintSeen === true } }) });
      return result;
    });
  }
  get pool() { return Object.values(this.data.pool || {}).filter(entry => !entry.trashedAt && !entry.discarded); }
  get poolTrash() { return Object.values(this.data.pool || {}).filter(entry => entry.trashedAt && !entry.discarded); }
  get poolCards() {
    return Object.values(this.data.poolCards || {}).filter(card => {
      const entry = this.data.pool?.[card.poolId];
      return entry && !entry.trashedAt && !entry.discarded && (validRecall(card) || validResearch(card));
    })
      .map(card => ({ ...card, file: poolPath, hash: hash(card) }));
  }
  async importPool(entries) {
    const rejected = Object.create(null);
    const canComplete = (existing, row) => !existing.discarded &&
      ((!existing.text && row.text) || (row.referenceTranslation && !existing.referenceTranslation));
    const apply = (pool, row) => {
      const existing = pool[row.id];
      if (!existing) { pool[row.id] = row; return true; }
      if (existing.kind !== row.kind || existing.item !== row.item) {
        rejected[row.id] = '摘录编号与已有来源重复。';
      } else if (row.referenceTranslation && (existing.discarded || (existing.text && existing.text !== row.text))) {
        rejected[row.id] = '加工池中已移除这条摘录，或保存的原文不同。请从原文重新摘录。';
      } else if (canComplete(existing, row)) {
        pool[row.id] = { ...existing, text: existing.text || row.text };
        if (row.referenceTranslation && !existing.referenceTranslation) pool[row.id].referenceTranslation = row.referenceTranslation;
        return true;
      }
      return false;
    };
    await this.tail;
    if (entries.every(row => {
      const existing = this.data.pool?.[row.id];
      return existing && !canComplete(existing, row);
    })) {
      const existing = { ...this.data.pool };
      for (const row of entries) apply(existing, row);
      return { changed: false, rejected };
    }
    const changed = await this.mutate(next => {
      next.pool ??= {};
      let added = false;
      for (const row of entries) if (apply(next.pool, row)) added = true;
      return added;
    });
    return { changed, rejected };
  }
  parkPool(id, parked) { return this.managePool([id], parked ? 'park' : 'unpark'); }
  async managePool(ids, action) {
    if (!['park', 'unpark', 'trash', 'restore', 'purge'].includes(action)) throw Error('不支持此项摘录操作。');
    const unique = [...new Set(ids)];
    if (!unique.length) return;
    await this.mutate(next => {
      const fromTrash = action === 'restore' || action === 'purge';
      const deleting = action === 'trash' || action === 'purge';
      const referenced = deleting ? new Set(Object.values(next.poolCards || {}).map(card => card.poolId)) : null;
      const entries = unique.map(id => {
        const entry = next.pool?.[id];
        if (!entry || entry.discarded || Boolean(entry.trashedAt) !== fromTrash) {
          throw Error('所选摘录的状态已改变，请刷新后再试。');
        }
        if (referenced?.has(id)) throw Error('其中有摘录已制卡。请先调整选择。');
        return entry;
      });
      const at = new Date().toISOString();
      for (const entry of entries) {
        switch (action) {
          case 'park': entry.parked = true; break;
          case 'unpark': delete entry.parked; break;
          case 'trash': entry.trashedAt = at; break;
          case 'restore': delete entry.trashedAt; break;
          case 'purge':
            // Keep only the delivery identity so a retried inbox request cannot bring the text back.
            next.pool[entry.id] = { id: entry.id, kind: entry.kind, item: entry.item, discarded: true };
            break;
        }
      }
    });
  }
  async narrowClipboardExcerpt(id, expectedText, from, to) {
    return this.mutate(next => {
      const parent = next.pool?.[id];
      if (parent?.kind !== 'pfr' || parent.trashedAt || parent.discarded || parent.text !== expectedText)
        throw Error('原摘录已改动，请重新打开后圈选。');
      const quote = expectedText.replace(/\r\n?/g, '\n');
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > quote.length || from >= to)
        throw Error('请在原摘录里圈选一小段。');
      const text = quote.slice(from, to).trim();
      if (!text || text === quote.trim() || /[\uD800-\uDFFF]/u.test(text))
        throw Error('请在原摘录里圈选一小段。');
      const existing = Object.values(next.pool).find(row =>
        row.parentId === id && row.text === text && !row.trashedAt && !row.discarded);
      if (existing) return existing.id;
      const child = randomUUID();
      const { parked, ...provenance } = parent;
      next.pool[child] = { ...provenance, id: child, parentId: id, text, comment: '', image: false,
        receivedAt: new Date().toISOString(),
        ...(parent.clipboardApp && { clipboardFingerprint: clipboardFingerprint(parent),
          capturedAt: parent.capturedAt || parent.receivedAt }) };
      return child;
    });
  }
  savePoolCard(poolId, card, now) { return this.savePoolCards(poolId, [card], now); }
  saveBatchCards(poolId, cards) { return this.savePoolCards(poolId, cards, new Date(), undefined, true); }
  async savePoolCards(poolId, cards, now = new Date(), edit, waitingOnly = false) {
    if (!cards.length || cards.some(card => !(validRecall(card) || validResearch(card)))
      || new Set(cards.map(card => card.id)).size !== cards.length) throw Error('请补全每条练习的内容。');
    await this.mutate(next => {
      const entry = next.pool?.[poolId];
      if (!entry || entry.trashedAt || entry.discarded) throw Error('这条摘录当前不在加工池中。');
      next.poolCards ??= {};
      if (waitingOnly && (entry.parked || !entry.text || Object.values(next.poolCards).some(card => card.poolId === poolId)))
        throw Error('这条摘录已不在待处理范围内，可以跳过这条。');
      if (edit && (cards[0].id !== edit.id || next.poolCards[edit.id]?.poolId !== poolId
        || hash(next.poolCards[edit.id]) !== edit.hash)) throw Error('这道练习已改动，请重新打开。');
      for (const card of cards) {
        const previous = next.poolCards[card.id];
        const signature = hash(card);
        if (card.id === edit?.id) {
          this.updateEditedCard(next, { ...card, hash: signature }, false, now, edit);
          next.poolCards[card.id] = { ...card, poolId };
          continue;
        }
        if (previous?.poolId === poolId && hash(previous) === signature) continue;
        if (next.cards[card.id]) throw Error('这条练习的编号已存在，请重新打开。');
        const state = this.scheduler.newCard({ now });
        state.cardId = card.id;
        next.poolCards[card.id] = { ...card, poolId };
        next.cards[card.id] = { model: MODEL, file: poolPath, hash: signature, revision: 0, suspended: false, state };
      }
      delete entry.parked;
    });
  }
  updateEditedCard(next, card, reset, now, expected) {
    const saved = next.cards[card.id];
    if (!saved) throw Error('卡片不存在');
    if (expected && (saved.revision !== expected.revision || saved.hash !== expected.hash || saved.suspended))
      throw Error('这道练习已改动或作答，请重新打开。');
    if (saved.hash !== card.hash || reset) {
      next.logs.push({ id: randomUUID(), kind: reset ? 'reset-after-edit' : 'keep-history-after-edit',
        cardID: card.id, before: saved.state, oldHash: saved.hash, newHash: card.hash, created: now.toISOString() });
    }
    if (reset) { saved.state = this.scheduler.newCard({ now }); saved.state.cardId = card.id; }
    saved.hash = card.hash;
    saved.revision++;
  }
  async acceptEdit(card, reset, expected) {
    await this.mutate(next => {
      this.updateEditedCard(next, card, reset, new Date(), expected);
    });
  }
  async suspend(card, value) {
    await this.mutate(next => {
      if (!next.cards[card.id]) throw Error('卡片不存在');
      next.cards[card.id].suspended = value;
      next.cards[card.id].revision++;
      if (!value && next.followUps?.[card.id]?.linked) delete next.followUps[card.id];
    });
  }
  get followUps() { return Object.values(this.data.followUps || {}).filter(validFollowUp); }
  async saveFollowUp(entry, revision) {
    if (!validFollowUp(entry)) throw Error('请核对待核问题和回看的日期。');
    await this.mutate(next => {
      if (entry.linked) {
        const state = next.cards[entry.id];
        if (!state || (revision != null && state.revision !== revision)) throw Error('原练习已有改动，请重新打开。');
        if (!state.suspended) {
          state.suspended = true;
          state.revision++;
        }
      }
      next.followUps ??= {};
      if (typeof next.followUps !== 'object' || Array.isArray(next.followUps)) throw Error('待核记录格式无效。');
      next.followUps[entry.id] = clone(entry);
    });
  }
  async removeFollowUp(id) {
    if (!this.followUps.some(entry => entry.id === id)) return;
    await this.mutate(next => { delete next.followUps[id]; });
  }
  async saveWithdrawal(records) {
    if (!records.every(entry => entry.recheck && validFollowUp(entry))) throw Error('引文或出处太长，暂时无法保存到待核。');
    await this.mutate(next => {
      next.followUps ??= {};
      if (typeof next.followUps !== 'object' || Array.isArray(next.followUps)) throw Error('待核记录格式无效。');
      for (const entry of records) {
        if (entry.linked && !next.cards[entry.id]?.suspended) throw Error('关联的练习已更新，请重新打开证据总览。');
        next.followUps[entry.id] = clone(entry);
      }
    });
  }
  async dismissFollowUp(entry, dismissed) {
    await this.mutate(next => {
      const saved = next.followUps?.[entry.id];
      const current = saved ?? (entry.linked && next.cards[entry.id]?.suspended && dismissed ? entry : null);
      if (!validFollowUp(current)) throw Error('这条待核已更新，请重新打开。');
      const updated = { ...current };
      if (dismissed) updated.dismissed = true;
      else delete updated.dismissed;
      next.followUps ??= {};
      next.followUps[entry.id] = updated;
    });
  }
  async moveFollowUps(from, to) {
    if (from === to) return;
    const moved = path => path === from || path?.startsWith(from + '/') ? to + path.slice(from.length) : path;
    const needsMove = entry => moved(entry.file) !== entry.file || moved(entry.material?.source.path) !== entry.material?.source.path;
    const movesSource = row => row.note && (moved(row.note.path) !== row.note.path || moved(row.note.archivePath) !== row.note.archivePath);
    await this.tail;
    if (!this.followUps.some(needsMove) && !Object.values(this.data.pool || {}).some(movesSource)) return false;
    await this.mutate(next => {
      for (const entry of Object.values(next.followUps || {}).filter(validFollowUp)) {
        entry.file = moved(entry.file);
        if (entry.material) entry.material.source.path = moved(entry.material.source.path);
      }
      for (const row of Object.values(next.pool || {}).filter(movesSource)) {
        row.note.path = moved(row.note.path);
        row.note.archivePath = moved(row.note.archivePath);
        row.title = row.note.path.split('/').at(-1).replace(/\.md$/i, '');
      }
    });
    return true;
  }
  async retention(value) {
    if (!(value >= 0.7 && value <= 0.97)) throw Error('保留率须在 70%—97% 之间');
    const scheduler = await DefaultScheduler({ version: MODEL, desiredRetention: value, enableFuzz: false });
    await this.mutate(next => { next.retention = value; }, () => { this.scheduler = scheduler; });
    // Existing due dates are deliberately preserved; policy applies to future answers.
  }
}
module.exports = { ReviewEngine, parseCards, distinctCards, cardBlock, Rating, MODEL, hash, recallGrades, validRecall };
