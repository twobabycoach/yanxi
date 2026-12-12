// SPDX-License-Identifier: MPL-2.0
const { Notice, TFile } = require('obsidian');
const { isMacDesktop, isMobile, sha256, randomUUID } = require('./runtime.cjs');
const { draftUsages } = require('./draft-evidence.cjs');
const { clipboardFingerprint } = require('./review-pool.cjs');
const { uuid } = require('./research-record.cjs');
const { noteLimit } = require('./research-sources.cjs');

const usageID = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):[1-9]\d*$/;
const isMarkdown = file => file instanceof TFile && file.extension === 'md' && file.stat.size <= noteLimit;
const safeHint = value => typeof value === 'string' && value.length <= 4096 && !/[\0\r\n\\]/.test(value)
  && value.split('/').every(part => part && part !== '.' && part !== '..');

class DraftUsageIndex {
  constructor(plugin, pool = () => []) {
    this.plugin = plugin;
    this.vault = plugin.app.vault;
    this.files = new Map();
    this.jobs = new WeakMap();
    this.pending = new Set();
    this.pool = pool;
  }

  start() {
    const { plugin, vault } = this;
    plugin.registerObsidianProtocolHandler('pfr-draft-use', params => this.open(params).catch(error => new Notice(error.message)));
    const { workspace } = plugin.app;
    if (!isMacDesktop || !vault.on || !vault.adapter.getBasePath || !workspace.onLayoutReady) return;
    for (const event of ['create', 'modify']) plugin.registerEvent(vault.on(event, file => this.queue(file)));
    plugin.registerEvent(vault.on('rename', file => this.queue(file)));
    plugin.registerEvent(vault.on('delete', file => {
      this.pending.delete(file);
      this.files.delete(file);
      this.jobs.delete(file);
      this.queue();
    }));
    plugin.register(() => {
      this.closed = true;
      clearTimeout(this.timer);
    });
    workspace.onLayoutReady(() => { if (!this.closed) void this.prime(); });
  }

  queue(file) {
    if (this.closed) return;
    if (file instanceof TFile && file.extension === 'md') this.pending.add(file);
    else if (file?.children) {
      for (const child of this.vault.getMarkdownFiles()) {
        if (child.path.startsWith(file.path + '/')) this.pending.add(child);
      }
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const files = [...this.pending];
      this.pending.clear();
      this.reading = this.readBatch(files, true);
      void this.reading.then(() => this.publish());
    }, 180);
  }

  async readBatch(files, fresh = false) {
    const batch = isMobile ? 3 : 16;
    for (let start = 0; start < files.length && !this.closed; start += batch) {
      await Promise.allSettled(files.slice(start, start + batch).map(file => this.readCurrent(file, fresh)));
    }
  }

  async readCurrent(file, fresh) {
    if (!isMarkdown(file)) { this.files.delete(file); return; }
    const job = {};
    this.jobs.set(file, job);
    const text = await (fresh ? this.vault.read(file) : this.vault.cachedRead(file));
    if (this.closed || this.jobs.get(file) !== job || this.vault.getAbstractFileByPath(file.path) !== file) return;
    this.setRows(file, text);
  }

  setRows(file, text) {
    const rows = draftUsages(text);
    if (rows.length) this.files.set(file, rows);
    else this.files.delete(file);
  }

  updateText(file, text) {
    if (this.closed || !isMarkdown(file) || this.vault.getAbstractFileByPath(file.path) !== file) return;
    this.jobs.delete(file);
    this.setRows(file, text);
    void this.publish();
  }

  prime() {
    if (!this.initial) this.initial = this.readBatch(this.vault.getMarkdownFiles()).then(() => {
      this.ready = true;
      void this.publish();
    });
    return this.initial;
  }

  publish() {
    if (!isMacDesktop || !this.ready || this.closed || !this.vault.adapter.getBasePath) return;
    this.write = (this.write ?? Promise.resolve()).then(async () => {
      if (this.closed) return;
      const records = [], pfrUses = [];
      const clipboard = new Map(this.pool().filter(entry => entry.kind === 'pfr' && entry.clipboardApp && entry.text)
        .map(entry => [entry.id, {
          fingerprint: clipboardFingerprint(entry),
          originURL: entry.originURL, capturedAt: entry.capturedAt || entry.receivedAt
        }]));
      for (const [file, uses] of this.files) {
        if (this.vault.getAbstractFileByPath(file.path) !== file) { this.files.delete(file); continue; }
        for (const { item, note, id, section, paragraph } of uses) {
          const location = { note, id, section, paragraph, path: file.path, title: file.basename };
          if (item) records.push({ item, ...location });
          else pfrUses.push({ ...location, ...clipboard.get(note) });
        }
      }
      records.sort((a, b) => a.path.localeCompare(b.path));
      pfrUses.sort((a, b) => a.path.localeCompare(b.path));
      const body = JSON.stringify({ version: 1, uses: records, pfrUses });
      if (body === this.published) return;
      const { mkdir, realpath, rename, unlink, writeFile } = require('fs/promises');
      const { homedir } = require('os');
      const { dirname, join } = require('path');
      const vault = await realpath(this.vault.adapter.getBasePath());
      const key = sha256(vault);
      const destination = join(homedir(), 'Library/Caches/local.wanderread.mac/draft-usages', key + '.json');
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const stage = destination + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(stage, body, { mode: 0o600, flag: 'wx' });
        if (this.closed) return;
        await rename(stage, destination);
        this.published = body;
      } finally { await unlink(stage).catch(() => {}); }
    }).catch(() => {});
    return this.write;
  }

  matching(uses, target) {
    const item = target.kind === 'pfr' ? null : target.item;
    return uses.find(use => use.id === target.id && use.item === item && use.note === target.note);
  }

  async checked(file, target) {
    if (!isMarkdown(file)) return false;
    const { workspace } = this.plugin.app;
    const view = workspace.getLeavesOfType('markdown').find(leaf => leaf.view?.file === file && leaf.view.editor)?.view;
    const text = view?.editor.getValue() ?? await this.vault.read(file);
    return Boolean(this.matching(draftUsages(text), target));
  }

  async resolve(target) {
    const hint = safeHint(target.file) ? this.vault.getAbstractFileByPath(target.file) : null;
    if (await this.checked(hint, target).catch(() => false)) return hint;
    await this.prime();
    if (this.reading) await this.reading;
    if (this.pending.size) await this.readBatch([...this.pending], true);
    const files = [...this.files].filter(([file, uses]) => file !== hint && this.matching(uses, target)).map(([file]) => file);
    const matches = (await Promise.all(files.map(async file =>
      await this.checked(file, target).catch(() => false) ? file : null))).filter(Boolean);
    if (matches.length > 1) throw Error('有多处相同的用稿位置。请回到漫读刷新后重试。');
    if (!matches.length) throw Error('没有找到这处引文。它可能已从稿件移除。');
    return matches[0];
  }

  async open(target) {
    if (!usageID.test(target.id) || !uuid.test(target.note)
      || (target.kind === 'pfr' ? target.item != null : !uuid.test(target.item))) throw Error('用稿链接不完整。');
    const file = await this.resolve(target);
    const { workspace } = this.plugin.app;
    const leaf = workspace.getLeavesOfType('markdown').find(leaf => leaf.view?.file === file) || workspace.getLeaf('tab');
    await workspace.revealLeaf(leaf);
    if (leaf.view?.file !== file || !leaf.view.editor || leaf.view.getMode?.() === 'preview')
      await leaf.openFile(file, { active: true, state: { mode: 'source' } });
    workspace.setActiveLeaf(leaf, { focus: !isMobile });
    const editor = leaf.view?.editor;
    const use = editor && this.matching(draftUsages(editor.getValue()), target);
    if (!use) throw Error('稿件已打开，引文的位置刚有变动。');
    const from = editor.offsetToPos(use.start), to = editor.offsetToPos(use.end);
    editor.setSelection(from, to);
    editor.scrollIntoView({ from, to }, true);
    if (!isMobile) editor.focus();
  }
}

module.exports = { DraftUsageIndex };
