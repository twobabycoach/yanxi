// SPDX-License-Identifier: MPL-2.0
const { createHash } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');
const { ReviewEngine, MODEL, Rating, hash, recallGrades, validRecall } = require('./review-engine.cjs');
const { uuid, validFollowUp, validResearch } = require('./research-record.cjs');
const { poolPath } = require('./review-pool.cjs');
const { applyGrade, replayReviewBranches } = require('./review-recovery-replay.cjs');

const clockDefault = 120_000;
const collections = ['pool', 'poolCards', 'followUps'];
const editKinds = new Set(['keep-history-after-edit', 'reset-after-edit']);
const grades = new Set([Rating.Again, Rating.Hard, Rating.Good, Rating.Easy]);
const json = value => JSON.parse(JSON.stringify(value));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (...rows) => [...new Set(rows.flatMap(row => Object.keys(row ?? {})))].sort();

function date(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString() === value ? new Date(time) : null;
}

async function readSnapshot(raw, libraryVersion) {
  if (typeof raw !== 'string') throw Error('需要原始 JSON 快照。');
  let data;
  try { data = JSON.parse(raw); } catch (_) { throw Error('快照不是有效的 JSON。'); }
  if (!object(data) || !object(data.cards) || !Array.isArray(data.logs)
      || typeof data.retention !== 'number' || data.libraryVersion !== libraryVersion) {
    throw Error('快照格式或 FSRS 库版本与研习 1.43.0 不一致。');
  }
  for (const name of collections) {
    if (data[name] === undefined) continue;
    if (!object(data[name]) || Object.entries(data[name]).some(([id, value]) =>
      !object(value) || id !== value.id || Object.hasOwn(Object.prototype, id) || id === 'prototype')) {
      throw Error('快照中的 ' + name + ' 记录格式异常。');
    }
  }
  for (const row of Object.values(data.cards)) {
    if (!object(row) || !Number.isSafeInteger(row.revision) || !date(row.state?.dueAt)
        || (row.state.lastReviewAt !== null && !date(row.state.lastReviewAt))) {
      throw Error('快照内有无法核验的卡片状态。');
    }
  }
  const seen = new Set();
  for (const log of data.logs) {
    if (!uuid.test(log?.id) || !uuid.test(log.cardID) || !date(log.created) || seen.has(log.id.toLowerCase())
        || log.before?.cardId !== log.cardID) {
      throw Error('快照内有无效或重复的事件编号、卡片编号或时间。');
    }
    if (editKinds.has(log.kind) ? typeof log.oldHash !== 'string' || typeof log.newHash !== 'string'
      : log.kind !== undefined || !grades.has(log.review?.rating) || log.after?.cardId !== log.cardID) {
      throw Error('快照内有无法识别的评分或卡片修改事件。');
    }
    seen.add(log.id.toLowerCase());
  }
  let engine;
  try { engine = await new ReviewEngine({ read: async () => raw }).init(); }
  catch (_) { throw Error('快照未通过研习的复习状态校验。'); }
  return { data, engine, sha256: createHash('sha256').update(raw).digest('hex') };
}

function resolve(base, values) {
  const changes = values.filter(value => !equal(value, base));
  const value = changes.length ? changes[0] : base;
  return { value, conflict: changes.some(change => !equal(value, change)) };
}

function groupEvents(events) {
  const grouped = new Map();
  for (const event of events) {
    if (!grouped.has(event.cardID)) grouped.set(event.cardID, []);
    grouped.get(event.cardID).push(event);
  }
  return grouped;
}

function verifySingle(base, { card, events, engine }, commonEngine) {
  if (card.revision < (base?.revision ?? 0) + events.length) return false;
  let state = base?.state ?? events[0]?.before ?? card.state;
  let signature = base?.hash ?? events[0]?.oldHash ?? events[0]?.hash ?? card.hash;
  if (!base && (state?.reps !== 0 || state.lastReviewAt !== null
      || !date(state.dueAt))) return false;
  if (!base) {
    const fresh = engine.scheduler.newCard({ now: date(state.dueAt) });
    if (!equal(state, json({ ...fresh, cardId: card.state.cardId }))) return false;
  }
  const schedulers = engine.data.retention === commonEngine.data.retention ? [engine] : [engine, commonEngine];
  for (const log of events) {
    if (!equal(log.before, state)) return false;
    if (editKinds.has(log.kind)) {
      if (log.oldHash !== signature || typeof log.newHash !== 'string') return false;
      signature = log.newHash;
      if (log.kind === 'reset-after-edit') {
        const fresh = engine.scheduler.newCard({ now: date(log.created) });
        state = json({ ...fresh, cardId: card.state.cardId });
      }
      continue;
    }
    const grade = log.review?.rating;
    if (log.kind !== undefined || log.model !== MODEL || log.libraryVersion !== engine.data.libraryVersion
        || ![1, 2].includes(log.cardVersion) || !grades.has(grade) || signature !== log.hash
        || (state.lastReviewAt && log.created < state.lastReviewAt)
        || (log.recall !== undefined && (!log.recall || recallGrades[log.recall.outcome] !== grade
          || typeof log.recall.hintSeen !== 'boolean' || (log.recall.outcome === 'assisted' && !log.recall.hintSeen)))) return false;
    const reproducible = schedulers.some(scheduler => {
      try {
        const expected = applyGrade(scheduler, state, log, date(log.created));
        return equal(log.review, expected.revlog) && equal(log.after, expected.card);
      } catch (error) {
        if (error.code !== 'schedule-chain') throw error;
        return false;
      }
    });
    if (!reproducible) return false;
    state = log.after;
  }
  return signature === card.hash && equal(state, card.state);
}

function selectPreserved(base, variants) {
  const [first] = variants;
  if (variants.every(({ card, events }) => equal(card, first.card) && equal(events, first.events))) return first;
  if (!base || variants.some(({ card, events }) => card.file !== base.file || card.suspended !== base.suspended
      || card.revision !== base.revision + events.length)) return null;
  const longest = variants.reduce((left, right) => left.events.length >= right.events.length ? left : right);
  return variants.every(({ events }) => equal(events, longest.events.slice(0, events.length))) ? longest : null;
}

function mergeCollections(base, devices, block) {
  const parts = Object.create(null);
  for (const name of keys(base, ...devices.map(device => device.data))) {
    if (name === 'cards' || name === 'logs') continue;
    if (!collections.includes(name)) {
      const { value, conflict } = resolve(base[name], devices.map(device => device.data[name]));
      if (conflict) block('snapshot-field-conflict', '各设备对同一个快照字段进行了不同的修改。', { field: name });
      if (value !== undefined) parts[name] = value;
      continue;
    }
    const entries = [];
    for (const id of keys(base[name], ...devices.map(device => device.data[name]))) {
      const { value, conflict } = resolve(base[name]?.[id], devices.map(device => device.data[name]?.[id]));
      if (conflict) block('collection-conflict', '同一条记录有冲突的修改或删除。', { collection: name, id });
      if (value !== undefined) entries.push([id, value]);
    }
    if (entries.length || base[name] || devices.some(device => device.data[name])) parts[name] = Object.fromEntries(entries);
  }
  return parts;
}

function validateRelations(state, base, devices, block) {
  for (const [id, card] of Object.entries(state.poolCards ?? {})) {
    const parent = typeof card.poolId === 'string' && Object.hasOwn(state.pool ?? {}, card.poolId)
      ? state.pool[card.poolId] : null;
    const schedule = state.cards[id];
    if (!parent || parent.discarded || parent.trashedAt) {
      block('pool-parent-unavailable', '一台设备制了卡，合并后它的摘录却已删除或进入废纸篓。', { cardID: id });
    }
    if (!(validRecall(card) || validResearch(card)) || !schedule || schedule.file !== poolPath || schedule.hash !== hash(card)) {
      block('pool-card-mismatch', '加工池卡片的内容和复习状态无法对应。', { cardID: id });
    }
  }
  for (const [id, followUp] of Object.entries(state.followUps ?? {})) {
    if (!validFollowUp(followUp) || (followUp.linked && !state.cards[id]?.suspended)) {
      block('follow-up-mismatch', '待核记录格式不兼容，或无法对应到已暂停的卡片。', { cardID: id });
    }
  }
  // These collections retain identity even after an excerpt is purged.
  for (const name of ['pool', 'poolCards']) {
    for (const id of Object.keys(base[name] ?? {})) {
      const missing = devices.filter(device => !Object.hasOwn(device.data[name] ?? {}, id)).map(device => device.label);
      if (missing.length) block('collection-entry-missing', '设备快照缺少已有的加工池记录或删除标记。', { collection: name, id, devices: missing });
    }
  }
  for (const [id, original] of Object.entries(base.pool ?? {})) {
    const stale = devices.filter(device => {
      const entry = device.data.pool?.[id];
      return entry && (entry.kind !== original.kind || entry.item !== original.item
        || (original.discarded && !equal(entry, original)));
    }).map(device => device.label);
    if (stale.length) {
      block('pool-identity-conflict', '设备快照中的摘录身份有变化，或包含共同快照已经永久删除的摘录。', { id, devices: stale });
    }
  }
}

function mergeLogs(byId, orders, block) {
  const next = new Map();
  const degree = new Map([...byId.keys()].map(id => [id, 0]));
  for (const events of orders) {
    for (let index = 1; index < events.length; index++) {
      const left = events[index - 1].id, right = events[index].id;
      if (!next.has(left)) next.set(left, new Set());
      if (next.get(left).has(right)) continue;
      next.get(left).add(right);
      degree.set(right, degree.get(right) + 1);
    }
  }
  // Map insertion and adjacency order are stable for the sorted device labels.
  const ready = [...degree].filter(([, count]) => count === 0).map(([id]) => id);
  const merged = [];
  for (let index = 0; index < ready.length; index++) {
    const id = ready[index];
    merged.push(byId.get(id));
    for (const successor of next.get(id) ?? []) {
      const count = degree.get(successor) - 1;
      degree.set(successor, count);
      if (count === 0) ready.push(successor);
    }
  }
  if (merged.length !== byId.size) block('event-order-conflict', '设备各自的记录顺序与重放顺序无法同时成立。');
  return merged;
}

function inventory(rows, label, block) {
  const cards = new Map();
  for (const row of rows) {
    if (!uuid.test(row?.id) || typeof row.hash !== 'string' || typeof row.file !== 'string'
        || (row.contentHash !== undefined && typeof row.contentHash !== 'string')) {
      block('note-inventory-invalid', '笔记卡片清单含有无效的编号、内容签名或路径。', { device: label });
      continue;
    }
    if (cards.has(row.id)) {
      block('note-card-duplicate', '同一份笔记副本出现了重复的卡片编号。', { device: label, cardID: row.id });
    }
    cards.set(row.id, { hash: row.hash, contentHash: row.contentHash ?? row.hash, file: row.file });
  }
  return cards;
}

function inspectNotes(baseNoteCards, devices, base, cards, block) {
  if (baseNoteCards === undefined && devices.every(device => device.noteCards === undefined)) return [];
  if (!Array.isArray(baseNoteCards) || devices.some(device => !Array.isArray(device.noteCards))) {
    block('note-inventory-incomplete', '请同时提供共同快照和所有设备的完整笔记副本，才能判断笔记卡片的改动。');
    return [];
  }
  const common = inventory(baseNoteCards, 'base', block);
  const notes = devices.map(device => inventory(device.noteCards, device.label, block));
  const changes = [];
  for (const id of [...new Set([...common.keys(), ...notes.flatMap(note => [...note.keys()])])].sort()) {
    const original = common.get(id);
    const states = notes.map(note => note.get(id));
    const { value, conflict } = resolve(original, states);
    const changedDevices = devices.filter((_, index) => !equal(states[index], original)).map(device => device.label);
    if (!changedDevices.length) continue;
    if (conflict) {
      block('note-card-conflict', '同一张笔记卡在各设备有不同的修改、移动或删除。', { cardID: id, devices: changedDevices });
      continue;
    }
    const scheduleConflicts = devices.filter((device, index) => equal(states[index], original)
      && (!equal(device.data.cards[id], base.cards[id]) || device.byCard.has(id))).map(device => device.label);
    const contentChanged = original && value?.contentHash !== original.contentHash;
    if (contentChanged && scheduleConflicts.length) {
      block('note-card-schedule-conflict', '笔记卡被修改或删除，另一台设备仍在按原有卡片记录复习。', {
        cardID: id, noteDevices: changedDevices, scheduleDevices: scheduleConflicts,
      });
    }
    const action = !original ? 'added' : !value ? 'removed' : contentChanged ? 'edited' : 'moved';
    const scheduleNeedsReview = Boolean(value && cards[id] && value.hash !== cards[id].hash);
    changes.push({ cardID: id, action, devices: changedDevices, scheduleNeedsReview });
  }
  return changes;
}

async function previewRecovery({ base, devices, clockToleranceMs = clockDefault, baseNoteCards }) {
  if (!Array.isArray(devices) || devices.length < 2
      || devices.some(device => typeof device?.label !== 'string' || !device.label.trim()
        || !Number.isSafeInteger(device.clockOffsetMs ?? 0))
      || new Set(devices.map(device => device.label)).size !== devices.length
      || !Number.isSafeInteger(clockToleranceMs) || clockToleranceMs < 0) {
    throw Error('需要至少两台不同设备，时钟偏差与容差须为有效整数毫秒。');
  }

  const report = { status: 'ready', fsrs: MODEL, clockToleranceMs, base: null, devices: [],
    noteInventoryProvided: baseNoteCards !== undefined, noteChanges: [],
    summary: { appendedEvents: 0, duplicateEvents: 0, replayedCards: 0 }, cards: [], issues: [] };
  const block = (code, message, details = {}) => {
    report.status = 'blocked';
    report.issues.push({ code, message, ...details });
  };
  const result = (recovery = null) => ({ report, recovery });
  const expectedLibrary = new ReviewEngine(null).data.libraryVersion;
  const summaries = await Promise.all([{ label: 'base', snapshot: base }, ...devices].map(async device => {
    try { return { ...device, ...await readSnapshot(device.snapshot, expectedLibrary) }; }
    catch (error) {
      return { failed: true, label: device.label, message: error.message };
    }
  }));
  for (const [index, snapshot] of summaries.entries()) {
    if (snapshot.failed) block('invalid-snapshot', snapshot.message, index ? { device: snapshot.label } : { snapshot: 'base' });
  }
  if (report.status === 'blocked') return result();

  const [common, ...unordered] = summaries;
  const branches = unordered.sort((left, right) => (left.label > right.label) - (left.label < right.label));
  report.base = { sha256: common.sha256, events: common.data.logs.length };
  const allEvents = new Map();
  const canonicalIds = new Map(common.data.logs.map(log => [log.id.toLowerCase(), log.id]));
  for (const branch of branches) {
    const prefix = branch.data.logs.slice(0, report.base.events);
    if (!equal(prefix, common.data.logs)) {
      block('base-mismatch', '设备日志不包含完整且内容一致的共同前缀。', { device: branch.label });
      continue;
    }
    branch.events = branch.data.logs.slice(report.base.events);
    branch.byCard = groupEvents(branch.events);
    report.devices.push({ label: branch.label, sha256: branch.sha256, newEvents: branch.events.length,
      clockOffsetMs: branch.clockOffsetMs ?? 0, offsetProvided: branch.clockOffsetMs !== undefined });
    for (const event of branch.events) {
      const key = event.id.toLowerCase();
      const priorId = canonicalIds.get(key);
      if (priorId !== undefined) {
        const prior = allEvents.get(priorId);
        if (!equal(prior, event)) {
          block('event-id-collision', '同一个事件编号在不同快照里的内容不相同。', { eventID: event.id, device: branch.label });
        } else report.summary.duplicateEvents++;
      } else {
        canonicalIds.set(key, event.id);
        allEvents.set(event.id, event);
      }
    }
  }
  report.summary.appendedEvents = allEvents.size;
  if (report.status === 'blocked') return result();

  const candidate = mergeCollections(common.data, branches, block);
  const mergedCards = Object.create(null);
  const replayedOrders = [];
  const cardIDsInEvents = Object.fromEntries([...allEvents.values()].map(event => [event.cardID, true]));
  for (const cardID of keys(common.data.cards, cardIDsInEvents, ...branches.map(branch => branch.data.cards))) {
    const original = common.data.cards[cardID];
    const variants = branches.map(branch => ({
      label: branch.label, card: branch.data.cards[cardID], events: branch.byCard.get(cardID) ?? [],
      engine: branch.engine, clockOffsetMs: branch.clockOffsetMs,
    }));
    const missing = variants.filter(({ card, events }) => !card && (original || events.length));
    if (missing.length) {
      block('card-state-missing', '某设备缺少已有的卡片状态或作答对应的卡片状态。', {
        cardID, devices: missing.map(variant => variant.label),
      });
      continue;
    }
    const changed = variants.filter(({ card, events }) => card && (events.length || !equal(card, original)));
    if (!changed.length) {
      mergedCards[cardID] = original;
      continue;
    }
    const preserved = selectPreserved(original, changed);
    let card, mode;
    if (preserved) {
      if (!changed.every(variant => verifySingle(original, variant, common.engine))) {
        block('schedule-chain', '卡片的内容版本、作答记录或最终排程无法核对。', { cardID });
        continue;
      }
      card = preserved.card;
      mode = 'preserved';
    } else {
      const labels = changed.map(variant => variant.label);
      if (changed.some(variant => variant.engine.data.retention !== common.data.retention)
          || candidate.retention !== common.data.retention) {
        block('retention-conflict', '同卡的排程分叉跨越了保留率修改，历史日志没有记录每次使用的保留率。', { cardID, devices: labels });
        continue;
      }
      try {
        const replayed = replayReviewBranches({ cardId: cardID, baseCard: original, branches: changed,
          engine: common.engine, clockToleranceMs });
        card = replayed.card;
        for (const event of replayed.events) allEvents.set(event.id, event);
        replayedOrders.push(replayed.events);
        report.summary.replayedCards++;
        mode = 'replayed';
      } catch (error) {
        if (!error.code) throw error;
        block(error.code, error.message, { cardID, devices: labels });
        continue;
      }
    }
    mergedCards[cardID] = card;
    report.cards.push({ cardID, mode, devices: changed.map(variant => variant.label),
      newEvents: new Set(changed.flatMap(variant => variant.events.map(event => event.id))).size,
      revisionBefore: original?.revision ?? null, revisionAfter: card.revision,
      dueBefore: original?.state.dueAt ?? null, dueAfter: card.state.dueAt,
      lastReviewBefore: original?.state.lastReviewAt ?? null, lastReviewAfter: card.state.lastReviewAt });
  }
  report.noteChanges = inspectNotes(baseNoteCards, branches, common.data, mergedCards, block);
  if (report.status === 'blocked') return result();
  candidate.cards = mergedCards;
  validateRelations(candidate, common.data, branches, block);
  const suffix = mergeLogs(allEvents, [...branches.map(branch => branch.events), ...replayedOrders], block);
  if (report.status === 'blocked') return result();
  candidate.logs = [...common.data.logs, ...suffix];

  const recovery = json(candidate);
  await new ReviewEngine({ read: async () => JSON.stringify(recovery) }).init();
  return result(recovery);
}

module.exports = { previewRecovery };
