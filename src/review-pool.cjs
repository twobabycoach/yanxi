// SPDX-License-Identifier: MPL-2.0
const { isMobile, randomUUID, sha256 } = require('./runtime.cjs');
const { uuid, sourceLabels } = require('./research-record.cjs');

const poolPath = '研习/加工池.md';
const poolHost = Object.freeze({ path: poolPath, basename: '加工池' });
const acceptedKind = 'review-pool-excerpt';
const poolFolders = ['pool-inbox', 'pool-receipts'];
const mobileInbox = '研习/手机收件箱';
const mobileArchive = mobileInbox + '/已入池';
const mobileHeader = /^(?:\uFEFF)?---\r?\nyanxi_mobile: 1\r?\ncapture: ([a-zA-Z0-9-]{12,80})\r?\ncaptured_at: ([^\r\n]{1,48})\r?\nsource: ?([^\r\n]{0,2048})\r?\n---\r?\n/;
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit;
const short = (value, limit) => bounded(value, limit) ? value.trim() : '';
const uuidString = value => typeof value === 'string' && uuid.test(value);
const blank = '〔…〕';
const clozePassageLimit = 4000;

function webOrigin(value) {
  if (!bounded(value, 2048) || /[\r\n\0]/.test(value)) return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && url.hostname && !url.username && !url.password
      ? url.href : '';
  } catch (_) { return ''; }
}

const webDocument = value => webOrigin(value).split('#', 1)[0];

function poolEntry(request) {
  const supported = request.version === 1 || (request.version === 2 && request.referenceTranslation != null);
  if (!supported || request.kind !== acceptedKind || !uuidString(request.id)
    || !Object.hasOwn(sourceLabels, request.source) || request.source === 'obsidian'
    || (request.source === 'wanderread' && !uuidString(request.item))
    || !bounded(request.text, 48_000) || (!request.text.trim() && request.image !== true)) {
    throw Error('这条摘录的内容或出处不完整。');
  }
  const app = request.source === 'pfr' ? short(request.clipboardApp, 280) : '';
  const entry = {
    id: request.id.toLowerCase(), kind: request.source, text: app ? request.text : request.text.trim(),
    title: short(request.title, 1000), locator: short(request.locator, 500),
    citekey: short(request.citekey, 200), comment: short(request.comment, 8000),
    image: request.image === true, receivedAt: new Date().toISOString()
  };
  if (app) {
    entry.clipboardApp = app;
    const url = webOrigin(request.originURL);
    if (url) entry.originURL = url;
    const bundle = short(request.sourceBundleID, 250);
    if (/^[a-z0-9][a-z0-9.-]+$/i.test(bundle)) entry.sourceBundleID = bundle;
    if (typeof request.capturedAt === 'string' && request.capturedAt.length <= 40 && Number.isFinite(Date.parse(request.capturedAt)))
      entry.capturedAt = new Date(request.capturedAt).toISOString();
  }
  if (request.source === 'wanderread') entry.item = request.item.toLowerCase();
  if (request.referenceTranslation != null) {
    const reference = request.referenceTranslation;
    if (request.source !== 'wanderread' || !entry.text || !bounded(reference?.text, 48_000) || !reference.text.trim()) {
      throw Error('这条摘录的参考译文为空或超出长度。');
    }
    entry.referenceTranslation = { text: reference.text.trim(), checkReferences: reference.checkReferences === true };
  }
  if (uuidString(request.parentId) && request.parentId.toLowerCase() !== entry.id)
    entry.parentId = request.parentId.toLowerCase();
  if (bounded(request.pdfPath, 4096) && request.pdfPath.startsWith('/') && /\.pdf$/i.test(request.pdfPath)
    && !/[\r\n\0]/.test(request.pdfPath) && request.source === 'pfr') entry.pdfPath = request.pdfPath;
  if (request.source === 'pfr' && !app && request.locationVerified !== true) entry.locationUnverified = true;
  return entry;
}

function clipboardFingerprint(entry) {
  return entry.clipboardFingerprint || sha256(entry.clipboardApp + '\0' + entry.text.trim());
}

function poolSource(entry) {
  return { kind: entry.kind, id: entry.id, item: entry.item, poolId: entry.id, text: entry.text,
    title: entry.title, locator: entry.locator, citekey: entry.citekey, originURL: entry.originURL,
    clipboardApp: entry.clipboardApp, sourceBundleID: entry.sourceBundleID,
    capturedAt: entry.capturedAt, receivedAt: entry.receivedAt,
    note: entry.note,
    file: { path: entry.note?.path || poolPath, basename: entry.title || sourceLabels[entry.kind] + '摘录' } };
}

function mobileEntry(note) {
  const header = mobileHeader.exec(note);
  if (!header) return null;
  const [metadata, capture, timestamp, source] = header;
  const originURL = webOrigin(source);
  const text = note.slice(metadata.length);
  if (!bounded(text, 48_000) || (!text.trim() && !originURL)) return null;
  // The identifier travels inside the note, including in renamed sync copies.
  const hash = sha256('yanxi-mobile\0' + capture);
  const id = [hash.slice(0, 8), hash.slice(8, 12), '5' + hash.slice(13, 16), '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
  const linkOnly = !text.trim();
  return {
    id, kind: 'mobile', text: linkOnly ? originURL : text,
    title: originURL ? new URL(originURL).hostname : (text.trim().split(/\r?\n/, 1)[0].slice(0, 72) || '手机摘录'),
    locator: '', citekey: '', comment: '', image: false,
    receivedAt: new Date().toISOString(),
    ...(originURL && { originURL }),
    ...(Number.isFinite(Date.parse(timestamp)) && { capturedAt: new Date(timestamp).toISOString() }),
    ...(linkOnly && { parked: true })
  };
}

function validCloze(cloze) {
  if (Array.isArray(cloze?.blanks)) {
    if (!bounded(cloze.text, clozePassageLimit) || cloze.blanks.length < 2) return false;
    let end = 0, context = '';
    for (const range of cloze.blanks) {
      if (!range || !Number.isInteger(range.start) || !Number.isInteger(range.end)
        || range.start < end || range.end <= range.start || range.end > cloze.text.length
        || range.end - range.start > 100 || !bounded(range.hint, 100)
        || !cloze.text.slice(range.start, range.end).trim()) return false;
      context += cloze.text.slice(end, range.start);
      end = range.end;
    }
    return Boolean((context + cloze.text.slice(end)).trim());
  }
  return bounded(cloze?.before, clozePassageLimit) && bounded(cloze?.after, clozePassageLimit)
    && bounded(cloze?.answer, 100) && Boolean(cloze.answer.trim())
    && cloze.before.length + cloze.after.length + cloze.answer.length <= clozePassageLimit
    && Boolean((cloze.before + cloze.after).trim()) && bounded(cloze.hint, 100);
}

function clozeCard(sentence, start, end, hint = '', id = randomUUID()) {
  const cloze = { before: sentence.slice(0, start), answer: sentence.slice(start, end), after: sentence.slice(end), hint: hint.trim() };
  if (!validCloze(cloze)) throw Error('选一个不超过 100 字的词或短语，保留能提示答案的上下文。');
  return { id, version: 1, created: new Date().toISOString(), kind: 'cloze', cloze,
    question: cloze.before + blank + cloze.after + (cloze.hint ? '（' + cloze.hint + '）' : ''), answer: cloze.answer };
}

function combinedCloze(text, ranges, id = randomUUID()) {
  const cloze = { text, blanks: ranges.map(({ start, end, hint }) => ({ start, end, hint: hint.trim() })) };
  if (!validCloze(cloze)) throw Error('多处一起挖空时，请保留能提示答案的上下文。');
  const parts = clozeParts(cloze);
  const question = parts.map(part => typeof part === 'string' ? part : part.mask).join('');
  const hint = clozeHint(cloze);
  return { id, version: 1, created: new Date().toISOString(), kind: 'cloze', cloze,
    question: question + (hint ? '（' + hint + '）' : ''),
    answer: parts.filter(part => typeof part !== 'string').map(part => part.mask + ' ' + part.answer).join('\n') };
}

function clozeParts(cloze) {
  if (!cloze.blanks) return [cloze.before, { mask: blank, answer: cloze.answer }, cloze.after];
  const parts = [];
  let end = 0;
  for (const [index, range] of cloze.blanks.entries()) {
    parts.push(cloze.text.slice(end, range.start), { mask: '〔' + (index + 1) + '〕', answer: cloze.text.slice(range.start, range.end) });
    end = range.end;
  }
  parts.push(cloze.text.slice(end));
  return parts;
}

function clozeHints(cloze) {
  if (cloze.blanks) return cloze.blanks.flatMap((range, index) => range.hint ? ['〔' + (index + 1) + '〕' + range.hint] : []);
  return cloze.hint ? [cloze.hint] : [];
}

const clozeHint = cloze => clozeHints(cloze).join(' · ');

function markCloze(sentence, ranges, start, end) {
  if (sentence.length > clozePassageLimit) throw Error('请把练习范围缩到 ' + clozePassageLimit + ' 字以内。');
  const selected = sentence.slice(start, end);
  const answer = selected.trim();
  if (!answer) throw Error('先选中要挖空的词或短语。');
  start += selected.indexOf(answer);
  end = start + answer.length;
  const known = ranges.find(range => range.start === start && range.end === end);
  if (known) return known;
  if (ranges.some(range => range.start < end && start < range.end)) throw Error('这段文字和已有的空重叠了。');
  const id = randomUUID();
  clozeCard(sentence, start, end, '', id);
  return { id, start, end, hint: '' };
}

function shiftClozes(before, after, ranges) {
  if (before === after || !ranges.length) return ranges;
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(before.length, after.length) && before[prefix] === after[prefix]) prefix++;
  while (suffix < Math.min(before.length, after.length) - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const delta = after.length - before.length;
  return ranges.flatMap(range => {
    if (range.end <= prefix) return [range];
    if (range.start >= before.length - suffix) return [{ ...range, start: range.start + delta, end: range.end + delta }];
    return [];
  });
}

function clozeLine(el, cloze, revealed = false) {
  for (const part of clozeParts(cloze)) {
    if (typeof part === 'string') el.createSpan({ text: part });
    else el.createEl('mark', { cls: revealed ? 'pfr-cloze-revealed' : 'pfr-cloze-mask',
      text: revealed ? part.answer : part.mask, attr: revealed ? {} : { 'aria-label': part.mask === blank ? '待回忆的内容' : '第 ' + part.mask.slice(1, -1) + ' 空' } });
  }
}

class PoolReceiver {
  constructor(plugin) {
    this.plugin = plugin;
    this.base = plugin.app.vault.configDir + '/plugins/' + plugin.manifest.id;
  }
  async receive() {
    if (this.receiving) return this.receiving;
    this.receiving = this.readSources().finally(() => { this.receiving = null; });
    return this.receiving;
  }
  async readSources() {
    // The Mac bridge owns its private queue and acknowledgements, even in a synced vault.
    if (isMobile) return this.readMobileInbox();
    const results = await Promise.allSettled([this.readInbox(), this.readMobileInbox()]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  async readMobileInbox() {
    const { adapter } = this.plugin.app.vault;
    if (!(await adapter.exists(mobileInbox))) return;
    const { files } = await adapter.list(mobileInbox);
    const batch = [];
    for (const path of files) {
      if (!path.startsWith(mobileInbox + '/')) continue;
      const name = path.slice(mobileInbox.length + 1);
      if (name.includes('/') || !/\.(md|txt)$/i.test(name) || name.startsWith('.')) continue;
      const stat = await adapter.stat(path);
      if (!stat || stat.size > 220_000) continue;
      let note;
      try { note = await adapter.read(path); } catch (_) { continue; }
      const entry = mobileEntry(note);
      if (entry) batch.push({ path, name, note, entry });
      // Mobile uses event-driven intake, so a single refresh must drain the
      // complete listing. Bound memory without waiting for another foreground.
      if (batch.length >= 60) {
        if (!isMobile) break;
        await this.importMobileBatch(batch.splice(0));
      }
    }
    if (batch.length) await this.importMobileBatch(batch);
  }
  async importMobileBatch(batch) {
    const { adapter } = this.plugin.app.vault;
    const engine = this.plugin.reviewUI.engine;
    const result = await engine.importPool(batch.map(item => item.entry));
    if (result.changed) this.plugin.reviewUI.refreshDesk();
    if (!(await adapter.exists(mobileArchive))) await adapter.mkdir(mobileArchive);
    for (const { path, name, note, entry } of batch) {
      const saved = engine.data.pool?.[entry.id];
      if (result.rejected[entry.id] || saved?.kind !== 'mobile' ||
          (!saved.discarded && (saved.text !== entry.text || saved.originURL !== entry.originURL))) continue;
      // iCloud can replace a file between the initial read and saving the pool.
      let current;
      try { current = await adapter.read(path); } catch (_) { continue; }
      if (current !== note) continue;
      const target = mobileArchive + '/' + name;
      const extension = name.slice(name.lastIndexOf('.'));
      const destination = await adapter.exists(target) ? mobileArchive + '/' + entry.id + '-' + randomUUID() + extension : target;
      await adapter.rename(path, destination);
    }
  }
  async readInbox() {
    const { adapter } = this.plugin.app.vault;
    const inbox = this.base + '/' + poolFolders[0];
    const receipts = this.base + '/' + poolFolders[1];
    if (!(await adapter.exists(inbox))) return;
    const { files } = await adapter.list(inbox);
    if (!files.length) return;
    if (!(await adapter.exists(receipts))) await adapter.mkdir(receipts);
    const received = [];
    for (const path of files.slice(0, 60)) {
      const name = path.split('/').at(-1);
      const id = name.slice(0, -5);
      if (!name.endsWith('.json') || !uuidString(id) || id !== id.toLowerCase()) continue;
      const stat = await adapter.stat(path);
      if (!stat || stat.size > 400_000) continue;
      let request;
      try { request = JSON.parse(await adapter.read(path)); } catch (_) { continue; }
      if (request?.id !== id || request.token !== this.plugin.settings.token || request.kind !== acceptedKind) continue;
      try { received.push({ path, name, id, entry: poolEntry(request) }); }
      catch (error) {
        await this.receipt(receipts, name, { id, ok: false, error: error.message });
        await adapter.remove(path);
      }
    }
    if (!received.length) return;
    const result = await this.plugin.reviewUI.engine.importPool(received.map(value => value.entry));
    for (const { id, path, name, entry } of received) {
      const error = result.rejected[id];
      const saved = this.plugin.reviewUI.engine.data.pool?.[id];
      const hasText = Boolean(saved?.text || (saved?.discarded && entry.text));
      const hasReference = Boolean(saved?.referenceTranslation?.text);
      await this.receipt(receipts, name, { id, ok: !error, hasText, hasReference, ...(error ? { error } : {}) });
      await adapter.remove(path);
    }
    if (result.changed) this.plugin.reviewUI.refreshDesk();
  }
  receipt(folder, name, body) {
    return this.plugin.app.vault.adapter.write(folder + '/' + name,
      JSON.stringify({ version: 1, kind: acceptedKind, token: this.plugin.settings.token, ...body }));
  }
}

module.exports = { poolPath, poolHost, mobileInbox, poolEntry, poolSource, clipboardFingerprint, webOrigin, webDocument, clozePassageLimit, validCloze,
  clozeCard, combinedCloze, clozeParts, clozeLine, clozeHint, clozeHints, markCloze, shiftClozes, PoolReceiver };
