// SPDX-License-Identifier: MPL-2.0
const { TFile } = require('obsidian');
const { isMacDesktop, isMobile } = require('./runtime.cjs');
const { sourcesInNote, uuid } = require('./research-record.cjs');
const { poolSource, webOrigin } = require('./review-pool.cjs');

const noteLimit = 12_000_000;
const displayName = file => file.basename || file.path.split('/').at(-1).replace(/\.md$/, '');
const sourceKey = source => source.kind + '/' + (source.kind === 'wanderread' ? source.item + '/' : '') + source.id;

class SourceCatalog {
  constructor(vault, pool = () => []) {
    this.vault = vault;
    this.pool = pool;
    this.cache = new WeakMap();
  }
  async fromFile(file, fresh = false) {
    if (!(file instanceof TFile) || file.extension !== 'md' || file.stat.size > noteLimit) return [];
    const { mtime, size } = file.stat;
    const saved = this.cache.get(file);
    if (!fresh && saved && Number.isFinite(mtime) && saved.mtime === mtime && saved.size === size) return saved.entries;
    const text = await (fresh ? this.vault.read(file) : this.vault.cachedRead(file));
    const entries = sourcesInNote(text).map(entry => ({ ...entry, file }));
    this.cache.set(file, { mtime, size, entries });
    return entries;
  }
  async browse(preferred, { includePool = true, signal } = {}) {
    const files = this.vault.getMarkdownFiles().filter(file => file.stat.size <= noteLimit);
    files.sort((a, b) => Number(b.path === preferred) - Number(a.path === preferred)
      || (b.stat.mtime || 0) - (a.stat.mtime || 0) || a.path.localeCompare(b.path));
    const entries = includePool ? this.pool().filter(row => row.text).map(poolSource) : [];
    const directKeys = new Set(entries.map(sourceKey));
    let unread = 0;
    // Bound concurrent reads on mobile, especially for files awaiting download.
    const batchSize = isMobile ? 3 : 12;
    for (let start = 0; start < files.length; start += batchSize) {
      if (signal?.aborted) throw signal.reason || Error('查找已取消。');
      const group = await Promise.allSettled(files.slice(start, start + batchSize).map(file => this.fromFile(file)));
      for (const result of group) {
        if (result.status === 'fulfilled') {
          for (const entry of result.value) if (!directKeys.has(sourceKey(entry))) entries.push(entry);
        }
        else unread++;
      }
    }
    return { entries, unread };
  }
  async resolve(reference, { archived = false } = {}) {
    const key = sourceKey(reference);
    if (reference.poolId && !archived) {
      const cached = this.pool().find(row => row.id === reference.poolId && sourceKey(row) === key);
      if (cached) return { entry: poolSource(cached), relocated: false };
    }
    const hinted = this.vault.getAbstractFileByPath(reference.path);
    const direct = await this.fromFile(hinted, true).catch(() => []);
    const local = direct.filter(entry => sourceKey(entry) === key);
    if (local.length === 1) return { entry: local[0], relocated: false };
    const { entries, unread } = await this.browse(reference.path, { includePool: !archived });
    const matches = entries.filter(entry => sourceKey(entry) === key);
    if (matches.length > 1) return { issue: '有多份相同标记的摘录，请在笔记库中核对原件。' };
    if (matches.length === 1) {
      const entry = matches[0];
      if (entry.poolId) return { entry, relocated: true };
      const confirmed = await this.fromFile(entry.file, true).catch(() => []);
      const fresh = confirmed.filter(candidate => sourceKey(candidate) === key);
      if (fresh.length === 1) return { entry: fresh[0], relocated: entry.file.path !== reference.path };
    }
    return { issue: unread ? '部分笔记暂不可读，先确认文件已同步，再重新查找。'
      : archived ? '还没有找到这条摘录的笔记。可以在漫读或研贴把它送到笔记。' : '暂未找到原摘录。留题时的材料仍在。' };
  }
}

const validVault = value => typeof value === 'string' && value.length > 0 && value.length <= 250 && !/[\p{Cc}]/u.test(value);

function returnParameters(origin) {
  if (!origin || !uuid.test(origin.id) || !validVault(origin.vault) || !['pool', 'review'].includes(origin.from)) return null;
  return '&resume=' + origin.id + '&from=' + origin.from;
}

function wanderURL(source, draft, { revisit = false, origin } = {}) {
  if (source.kind !== 'wanderread' || !uuid.test(source.item) || !uuid.test(source.id)) return null;
  const url = 'wanderread://read?item=' + source.item + '&note=' + source.id;
  if (origin) {
    const parameters = returnParameters(origin);
    return !draft && !revisit && parameters ? url + '&vault=' + encodeURIComponent(origin.vault) + parameters : null;
  }
  if (!draft) return revisit ? url + '&revisit=1' : url;
  if (!uuid.test(draft.id) || typeof draft.vault !== 'string' || !draft.vault || draft.vault.length > 250 || /[\r\n\0]/.test(draft.vault)
      || (draft.evidence != null && !uuid.test(draft.evidence))) return null;
  return url + (revisit ? '&revisit=1' : '') + '&draft=' + draft.id + '&vault=' + encodeURIComponent(draft.vault)
    + (draft.evidence ? '&evidence=' + draft.evidence : '');
}

async function vaultTarget(vault) {
  if (isMacDesktop && typeof vault.adapter.getBasePath === 'function') {
    try {
      const { readFile, realpath } = require('fs/promises');
      const { homedir } = require('os');
      const base = await realpath(vault.adapter.getBasePath());
      const registry = JSON.parse(await readFile(homedir() + '/Library/Application Support/obsidian/obsidian.json', 'utf8'));
      for (const [id, value] of Object.entries(registry.vaults || {})) {
        if (typeof value.path === 'string' && (value.path === base || await realpath(value.path).catch(() => null) === base)) return id;
      }
    } catch (_) { /* The vault name also works for an unregistered profile. */ }
  }
  return vault.getName();
}

function openWander(source, draft, options) {
  const url = wanderURL(source, draft, options);
  if (!url || !isMacDesktop) throw Error('可从这条 Obsidian 摘录查看出处。');
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/open', ['-b', 'local.wanderread.mac', url], { timeout: 8000 }, error => {
      if (error) reject(Error('暂时打不开漫读，可继续查阅 Obsidian 里的摘录。'));
      else resolve();
    });
  });
}

function clipboardSource(source) {
  return source.kind === 'pfr' && uuid.test(source.id) && typeof source.clipboardApp === 'string' && source.clipboardApp.length
    && typeof source.text === 'string' && source.text.trim();
}

function clipboardURL(source, vault) {
  if (!clipboardSource(source) || !validVault(vault)) return null;
  return 'pfr://excerpt?note=' + source.id + '&vault=' + encodeURIComponent(vault);
}

async function openClipboardExcerpt(id, vault) {
  if (!uuid.test(id) || !isMacDesktop) throw Error('暂时打不开研贴。');
  const target = await vaultTarget(vault);
  const url = 'pfr://excerpt?note=' + id + '&vault=' + encodeURIComponent(target);
  const { execFile } = require('child_process');
  await new Promise((resolve, reject) => {
    execFile('/usr/bin/open', ['-b', 'app.socialsciencepaste.mac', url], { timeout: 8000 },
      error => error ? reject(Error('暂时打不开研贴。')) : resolve());
  });
}

async function openClipboardEvidence(source, { id, evidence, vault, from }) {
  if (!clipboardURL(source, vault) || !uuid.test(id) || !uuid.test(evidence) || !isMacDesktop
    || from != null && !returnParameters({ id, vault, from }))
    throw Error('这条研贴摘录缺少可核对的出处。');
  const { mkdir, writeFile, unlink } = require('fs/promises');
  const { homedir } = require('os');
  const { join } = require('path');
  const { execFile } = require('child_process');
  const directory = join(homedir(), 'Library/Caches/app.socialsciencepaste.mac/evidence-requests');
  const file = join(directory, evidence + '.json');
  await mkdir(directory, { mode: 0o700, recursive: true });
  await writeFile(file, JSON.stringify({
    version: 1, ticket: evidence, ...(from ? { resume: id, returnOrigin: from } : { draft: id }),
    vault, note: source.id, quote: source.text,
    title: source.title, app: source.clipboardApp, sourceBundleID: source.sourceBundleID,
    originURL: webOrigin(source.originURL), capturedAt: source.capturedAt, receivedAt: source.receivedAt
  }), { mode: 0o600, flag: 'wx' });
  try {
    await new Promise((resolve, reject) => {
      execFile('/usr/bin/open', ['-b', 'app.socialsciencepaste.mac', 'pfr://evidence?ticket=' + evidence],
        { timeout: 8000 }, error => error ? reject(Error('暂时打不开研贴。')) : resolve());
    });
  } catch (error) {
    await unlink(file).catch(() => {});
    throw error;
  }
}

module.exports = { SourceCatalog, noteLimit, displayName, sourceKey, wanderURL, openWander, vaultTarget,
  clipboardSource, clipboardURL, openClipboardExcerpt, openClipboardEvidence };
