// SPDX-License-Identifier: MPL-2.0
// Run the actual installable entry point with only the WebView and Obsidian APIs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { createHash, randomUUID, webcrypto } = require('node:crypto');
const { cardBlock, parseCards } = require('../src/review-engine.cjs');
const { researchBlock } = require('../src/research-record.cjs');
const { clozeCard } = require('../src/review-pool.cjs');
const manifest = require('../manifest.json');
const state = '.obsidian/plugins/' + manifest.id + '/review-state.json';
const source = readFileSync(require.resolve('../main.js'), 'utf8');
const created = '2025-01-24T00:00:00.000Z';
const cloze = clozeCard('记忆需要主动提取。', 4, 8, '动词');
const note = cardBlock({ question: '为什么要间隔复习？📖', answer: '主动提取。', created }) +
  '\n```pfr-card\n' + JSON.stringify({ ...cloze, created }) + '\n```\n' +
  researchBlock({ version: 2, id: randomUUID(), created, claim: '这份证据足够吗？',
    materials: [{ text: '样本仅限某一个班级。' }], answer: { reason: '需要区分样本与总体。' } });
const filePath = '学习/提取练习.md';
const desktopCards = parseCards(note, filePath);
const randomOnly = { getRandomValues: values => webcrypto.getRandomValues(values) };

class Element {
  constructor(tag = 'div', options = {}) {
    this.tag = tag;
    this.text = options.text || '';
    this.children = [];
    this.value = '';
    this.dataset = {};
    this.ownerDocument = {};
    this.events = {};
  }
  createEl(tag, options) {
    const e = new Element(tag, options);
    e.parentElement = this;
    this.children.push(e);
    return e;
  }
  createDiv(opts) { return this.createEl('div', opts); }
  createSpan(opts) { return this.createEl('span', opts); }
  setText(text) { this.text = text; }
  get textContent() { return this.text + this.children.map(e => e.textContent).join(''); }
  set textContent(text) { this.empty(); this.text = text; }
  empty() { this.children = []; this.text = ''; }
  addClass() {} setAttribute() {} focus() { this.focused = true; }
  remove() { this.parentElement.children = this.parentElement.children.filter(e => e !== this); }
  addEventListener(evt, work) { this.events[evt] = work; }
  querySelectorAll(tag) { return this.children.flatMap(e => [...(e.tag === tag ? [e] : []), ...e.querySelectorAll(tag)]); }
}
class Modal {
  constructor(app) {
    this.app = app; this.modalEl = new Element();
    this.contentEl = this.modalEl.createDiv(); this.titleEl = new Element();
    this.scope = { register() {} };
  }
  open() { this.ready = Promise.resolve(this.onOpen()); }
  close() { this.onClose?.(); }
}

async function boot({ tablet = false, disk = new Map(), useProcess = true } = {}) {
  const commands = new Map(), imports = new Set(), protocols = new Map(), calls = [], notices = [], cleanups = [];
  const listeners = {}, document = { body: new Element(), hidden: false };
  let pending;
  const window = { clearTimeout() { pending = null; }, setTimeout(f) { pending = f; return 1; } };
  const settings = { enabled: true, token: 'paired', reviewGamepad: true, assistMode: 'local', localAssist: { enabled: true } };
  const adapter = {
    exists: async path => { calls.push(path); return disk.has(path); },
    read: async path => { if (!disk.has(path)) throw Error('missing file'); return disk.get(path); },
    write: async (path, text) => { disk.set(path, text); },
    remove: async path => { disk.delete(path); },
    rename: async (temp, file) => { assert.ok(!disk.has(file)); disk.set(file, disk.get(temp)); disk.delete(temp); },
    getFullPath() { throw Error('a mobile adapter cannot provide local filesystem access'); }
  };
  if (useProcess) adapter.process = async (path, fn) => { const next = fn(await adapter.read(path)); disk.set(path, next); return next; };
  class TFile {}
  const file = Object.assign(new TFile(), { path: filePath, extension: 'md', stat: { mtime: 5, size: note.length } });
  const vault = { configDir: '.obsidian', adapter, on() {}, getMarkdownFiles: () => [file],
    read: async () => note, cachedRead: async () => note, getAbstractFileByPath: path => path === filePath ? file : null };
  const workspace = { getLeavesOfType: () => [], getActiveFile: () => file, getActiveViewOfType: () => null,
    on() {}, onLayoutReady: f => f() };
  class Plugin {
    constructor() { this.app = { vault, workspace }; this.manifest = manifest; }
    async loadData() { return { ...settings }; }
    async saveData(next) { calls.push('saveData'); Object.assign(settings, next); }
    addSettingTab() {} addRibbonIcon() {} registerView() {} registerEvent() {}
    registerDomEvent(_doc, evt, fn) { listeners[evt] = fn; }
    register(clean) { cleanups.push(clean); }
    addCommand(c) { commands.set(c.id, c); }
    registerObsidianProtocolHandler(name, fn) { protocols.set(name, fn); }
    registerMarkdownCodeBlockProcessor() {}
  }
  const host = { Plugin, TFile, Modal, ItemView: class {}, MarkdownView: class {}, SuggestModal: class extends Modal {},
    PluginSettingTab: class {}, Setting: class {}, setIcon() {}, Notice: class { constructor(s) { notices.push(s); } },
    Platform: { isIosApp: true, isMobileApp: true, isMobile: true, isPhone: !tablet, isTablet: tablet, isMacOS: tablet },
    MarkdownRenderer: { render: async (_, text, el) => el.setText(text) } };
  const context = { module: {}, Date, TextEncoder, TextDecoder, URL, AbortController, console, document, window,
    crypto: tablet ? webcrypto : randomOnly, require(name) {
      imports.add(name);
      if (name !== 'obsidian') throw Error('Desktop module in WebView: ' + name);
      return host;
    } };
  runInNewContext(source, context);
  const plugin = new context.module.exports();
  await plugin.onload();
  const ui = plugin.reviewUI;
  assert.ok(ui, plugin.reviewError);
  const flush = async () => { const f = pending; pending = null; await f?.(); };
  const background = async hidden => { document.hidden = hidden; listeners.visibilitychange(); await flush(); };
  await flush();
  return { ui, plugin, commands, protocols, settings, adapter, disk, calls, imports, notices, background,
    unload: () => cleanups.reverse().forEach(clean => clean()) };
}

test('mobile runtime keeps UTF-8 identifiers compatible with the desktop hash at padding boundaries', () => {
  const module = {};
  runInNewContext(readFileSync(require.resolve('../src/runtime.cjs'), 'utf8'), {
    module, crypto: randomOnly, TextEncoder, require(name) { assert.equal(name, 'obsidian'); return { Platform: { isIosApp: true } }; }
  });
  const { sha256, randomUUID: uuid, utf8Length } = module.exports;
  for (const text of ['', '提取练习📖\0甲', '\ud800', 'x'.repeat(1e6), ...[55,56,63,64,65,119,120].map(n => 'a'.repeat(n))]) {
    assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'));
    assert.equal(utf8Length(text), Buffer.byteLength(text));
  }
  assert.match(uuid(), /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
});

for (const tablet of [false, true]) test((tablet ? 'iPad' : 'iPhone') + ' boots without Node, grades all three card types, resumes and reopens', async () => {
  assert.equal(manifest.isDesktopOnly, false);
  const env = await boot({ tablet, useProcess: tablet });
  const { ui, commands, imports, calls, disk, protocols, plugin } = env;
  assert.equal(calls.includes('saveData'), false);
  assert.equal(calls.some(p => /\/(checks|pool-inbox|inbox)$/.test(p)), false);
  assert.equal(protocols.has('pfr-intake'), false);
  assert.equal(protocols.has('pfr-evidence-return'), false);
  for (const id of ['create-cloze-card', 'capture-note-excerpt', 'open-review-desk', 'open-review-pool', 'start-review', 'draft-evidence']) {
    assert.ok(commands.get(id)?.icon, id);
  }
  const catalog = await ui.index(true);
  assert.equal(catalog.cards.length, 3);
  for (const c of catalog.cards) assert.equal(c.hash, desktopCards.find(d => d.id === c.id).hash);
  commands.get('start-review').callback();
  const modal = ui.researchSession;
  await modal.ready;
  const control = pattern => {
    const result = modal.contentEl.querySelectorAll('button').find(el => !el.hidden && pattern.test(el.textContent));
    assert.ok(result, pattern + ' ' + modal.contentEl.textContent + ' ' + env.notices.join(' '));
    return result;
  };
  for (let n = 1; n <= 3; n++) {
    assert.equal(modal.contentEl.scrollTop, 0);
    assert.equal(modal.reviewPad, null, 'a desktop controller setting does not enable mobile polling');
    modal.contentEl.scrollTop = 357;
    const reveal = control(/^(对照答案|先想一想|对照我的判断)/);
    assert.ok(!reveal.focused);
    await reveal.events.click();
    if (n === 1) {
      await env.background(true);
      await env.background(false);
      modal.close();
      commands.get('start-review').callback();
      assert.equal(ui.researchSession, modal);
      await modal.ready;
    }
    const grade = control(/^想起来了/);
    await Promise.all([grade.events.click(), grade.events.click()]);
    assert.equal(JSON.parse(disk.get(state)).logs.length, n, env.notices.join(' '));
  }
  assert.equal(modal.answers, 3);
  await control(/^完成/).events.click();
  assert.equal(ui.researchSession, null);
  assert.equal(JSON.parse(disk.get(state + '.bak')).logs.length, 2);
  assert.deepEqual([...imports], ['obsidian']);
  await plugin.updateSettings({ mobileAssistMode: 'cloud' });
  assert.equal(env.settings.assistMode, 'local');
  assert.equal(env.settings.token, 'paired');
  env.unload();
  const again = await boot({ tablet: !tablet, disk });
  assert.equal(again.ui.engine.data.logs.length, 3);
  assert.equal(again.ui.engine.due((await again.ui.index(true)).cards).length, 0);
  again.unload();
});

test('foreground refresh validates external records, conflict during a grade never overwrites another device', async () => {
  const env = await boot();
  const { ui, disk, adapter } = env;
  const { cards } = await ui.index(true);
  const remote = JSON.stringify({ ...JSON.parse(disk.get(state)), retention: 0.93 });
  adapter.process = async (file, fn) => { disk.set(file, remote); disk.set(file, fn(remote)); };
  await assert.rejects(ui.engine.rate(cards[0], 3, 0), /别处更改/);
  assert.equal(disk.get(state), remote);
  assert.equal(ui.engine.data.logs.length, 0);
  await env.background(true);
  await env.background(false);
  assert.equal(ui.engine.data.retention, 0.93);
  disk.set(state, '{partial');
  await assert.rejects(ui.engine.refreshFromDisk(), /无法读取/);
  assert.equal(ui.engine.storage.saved, remote);
  await assert.rejects(ui.engine.rate(cards[0], 3, 0), /别处更改/);
  assert.equal(disk.get(state), '{partial');
  env.unload();
});

test('interrupted mobile write stops further edits when the saved result is unknown and preserves backup', async () => {
  const { ui, disk, adapter, unload } = await boot();
  const { cards } = await ui.index(true);
  const saved = disk.get(state);
  adapter.process = async (p, fn) => { disk.set(p, fn(saved).slice(0, 25)); throw Error('interrupted'); };
  await assert.rejects(ui.engine.rate(cards[0], 3, 0), /interrupted/);
  assert.equal(disk.get(state + '.bak'), saved);
  assert.equal(ui.engine.data.logs.length, 0);
  await assert.rejects(ui.engine.rate(cards[0], 3, 0), /停止写入/);
  unload();
});

test('closing the sheet during a successful save resumes at the next card', async () => {
  const { commands, ui, disk, adapter, unload } = await boot();
  const start = commands.get('start-review').callback;
  start();
  const modal = ui.researchSession;
  await modal.ready;
  const button = re => modal.contentEl.querySelectorAll('button').find(b => !b.hidden && re.test(b.textContent));
  await button(/^(对照答案|先想一想|对照我的判断)/).events.click();
  const process = adapter.process;
  adapter.process = (...args) => { modal.close(); return process(...args); };
  await button(/^想起来了/).events.click();
  assert.equal(modal.closed, true);
  assert.equal(JSON.parse(disk.get(state)).logs.length, 1);
  const answered = modal.lastRoundRow.card.id;
  start();
  await modal.ready;
  assert.equal(ui.researchSession, modal);
  assert.notEqual(modal.lastRoundRow.card.id, answered);
  assert.ok(button(/^(对照答案|先想一想|对照我的判断)/));
  assert.equal(modal.answers, 1);
  unload();
});

test('foreground refuses a rollback, a fork and missing progress, then accepts a compatible update', async () => {
  const { ui, disk, unload } = await boot();
  const { cards } = await ui.index(true);
  const older = disk.get(state);
  await ui.engine.rate(cards[0], 3, 0);
  const saved = disk.get(state);
  const fork = JSON.parse(saved), rollback = JSON.parse(saved);
  fork.logs[0].id = randomUUID();
  rollback.cards[cards[0].id].revision = 0;
  for (const external of [older, JSON.stringify(fork), JSON.stringify(rollback)]) {
    disk.set(state, external);
    await assert.rejects(ui.engine.refreshFromDisk(), /未切换进度/);
    assert.equal(ui.engine.storage.saved, saved);
    assert.equal(ui.engine.data.logs.length, 1);
    await assert.rejects(ui.engine.rate(cards[1], 3, 0), /别处更改/);
    assert.equal(disk.get(state), external);
  }
  disk.delete(state);
  await assert.rejects(ui.engine.refreshFromDisk(), /保留备份/);
  disk.set(state, JSON.stringify({ ...JSON.parse(saved), retention: 0.91 }));
  assert.equal(await ui.engine.refreshFromDisk(), true);
  assert.equal(ui.engine.data.logs.length, 1);
  unload();
});

test('desktop rechecks for a mobile sync after staging a replacement and preserves the backup', async () => {
  const { ReviewStorage } = require('../src/review-storage.cjs');
  const disk = new Map([[state, 'previous']]);
  const adapter = {
    exists: async p => disk.has(p), read: async p => disk.get(p),
    write: async (p, text) => { disk.set(p, text); if (p.endsWith('.tmp')) disk.set(state, 'synced'); },
    remove: async p => { disk.delete(p); },
    rename: async () => assert.fail('must not replace the newly arrived record')
  };
  const storage = new ReviewStorage({ configDir: '.obsidian', adapter }, manifest.id);
  await storage.read();
  await assert.rejects(storage.write('local'), /别处更改/);
  assert.equal(disk.get(state), 'synced');
  assert.equal(disk.get(state + '.bak'), 'previous');
  assert.equal(disk.size, 2);
  disk.delete(state);
  await assert.rejects(storage.read(), /保留备份/);
});

test('editing desktop preferences preserves newly synced mobile options', async () => {
  const context = { module: {}, require: name => {
    assert.equal(name, 'obsidian');
    return { Plugin: class {}, PluginSettingTab: class {}, Platform: { isDesktop: true } };
  } };
  runInNewContext(source, context);
  const plugin = new context.module.exports();
  plugin.settings = { mobileAssistMode: 'cloud', enabled: true, token: 'paired' };
  plugin.loadData = async () => ({ ...plugin.settings, mobileAssistMode: 'off', mobileReviewGamepad: true });
  plugin.saveData = async next => assert.deepEqual({ ...next }, {
    mobileAssistMode: 'off', mobileReviewGamepad: true, enabled: true, token: 'paired', reviewFeedback: false
  });
  await plugin.updateSettings({ reviewFeedback: false });
});
