// SPDX-License-Identifier: MPL-2.0
// Only the test harness has Node. Every plugin module runs in the same isolated WebView.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash, webcrypto, randomUUID } = require('node:crypto');

function mobile(isTablet = false) {
  let dialog;
  const notices = [], doc = new EventTarget();
  doc.getSelection = () => doc.selection;
  class Element extends EventTarget {
    constructor(tag = 'div', options = {}) {
      super();
      this.tag = tag;
      this.children = [];
      this.ownerDocument = doc;
      this.dataset = {};
      this.attributes = { ...options.attr };
      this.text = options.text || '';
      this.value = '';
      this.selectionStart = this.selectionEnd = 0;
    }
    createEl(tag, options) {
      const child = new Element(tag, options);
      this.children.push(child);
      child.parentElement = this;
      return child;
    }
    createSpan(options) { return this.createEl('span', options); }
    createDiv(options) { return this.createEl('div', options); }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this.children = []; this.text = value; }
    setText(text) { this.textContent = text; }
    empty() { this.textContent = ''; }
    setAttribute(name, value) { this.attributes[name] = value; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    focus() { doc.activeElement = this; this.dispatchEvent(new Event('focus')); }
    blur() { doc.activeElement = null; this.dispatchEvent(new Event('blur')); }
    scrollIntoView() {}
    addClass() {}
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    getClientRects() { return this.hidden ? [] : [{}]; }
    querySelectorAll(tag) { return this.children.flatMap(e => [...(e.tag === tag ? [e] : []), ...e.querySelectorAll(tag)]); }
    button(name) {
      const button = this.querySelectorAll('button').find(node => !node.hidden && node.textContent === name);
      assert.ok(button, 'missing ' + name);
      return button;
    }
    click() { assert.ok(!this.disabled); this.dispatchEvent(new Event('click')); }
  }
  class Modal {
    constructor(app) {
      this.app = app;
      this.modalEl = new Element();
      this.titleEl = this.modalEl.createDiv();
      this.contentEl = this.modalEl.createDiv();
      this.scope = { register() {} };
    }
    open() { dialog = this; this.ready = Promise.resolve(this.onOpen?.()); }
    close() { this.onClose?.(); }
  }
  class TFile {
    constructor(name) { this.path = name; this.extension = 'md'; this.stat = { size: 50, mtime: 50 }; }
  }
  const obsidian = { Platform: { isMobile: true, isIosApp: true, isTablet, isPhone: !isTablet },
    TFile, Modal, SuggestModal: Modal, Notice: class { constructor(text) { notices.push(text); } }, setIcon() {} };
  const context = vm.createContext({ crypto: webcrypto, TextEncoder, URL, AbortController, Date });
  const modules = new Map([['obsidian', obsidian]]);
  function load(name) {
    if (modules.has(name)) return modules.get(name);
    assert.ok(name.startsWith('./'), 'desktop dependency: ' + name);
    const source = fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
    const module = { exports: {} };
    modules.set(name, module.exports);
    vm.runInContext('(function(require, module, exports){\n' + source + '\n})', context, { filename: name })(load, module, module.exports);
    modules.set(name, module.exports);
    return module.exports;
  }
  return { get dialog() { return dialog; }, doc, Element, TFile, load, notices };
}

test('iPhone consumes only shortcut captures, verifies the snapshot, and deduplicates renamed copies after restart', async () => {
  const { load } = mobile();
  const { PoolReceiver, mobileInbox } = load('./review-pool.cjs');
  const { ReviewEngine } = load('./review-engine.cjs');
  const capture = '20261212-paper-1572';
  const note = ['---', 'yanxi_mobile: 1', 'capture: ' + capture, 'captured_at: 2026-12-12T11:03:22+08:00',
    'source: https://example.com/excerpt', '---', '原文和出处。'].join('\n');
  const first = mobileInbox + '/摘录.md', renamed = mobileInbox + '/另一份.txt';
  const body = new Map([[first, note], [mobileInbox + '/无关.md', '普通笔记']]);
  const directories = new Set([mobileInbox]);
  const adapter = {
    exists: async name => {
      assert.ok(name.startsWith(mobileInbox), 'private desktop path: ' + name);
      return body.has(name) || directories.has(name);
    },
    list: async () => ({ files: [...body.keys()] }),
    mkdir: async dir => directories.add(dir),
    read: async name => body.get(name),
    stat: async name => ({ size: body.get(name).length }),
    rename: async (from, to) => {
      assert.ok(!body.has(to) && body.has(from));
      body.set(to, body.get(from)); body.delete(from);
    }
  };
  let snapshot = null, writes = 0;
  const storage = {
    read: async () => snapshot,
    write: async data => { writes++; snapshot = data; body.set(first, note + '同步期间有新内容'); }
  };
  const plugin = { manifest: { id: 'test' }, app: { vault: { adapter, configDir: '.obsidian' } },
    reviewUI: { engine: await new ReviewEngine(storage).init(), refreshDesk() {} } };
  const receiver = new PoolReceiver(plugin);
  await Promise.all([receiver.receive(), receiver.receive()]);
  assert.equal(body.get(first), note + '同步期间有新内容');
  const digest = createHash('sha256').update('yanxi-mobile\0' + capture).digest('hex');
  const id = [digest.slice(0, 8), digest.slice(8, 12), '5' + digest.slice(13, 16), '8' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
  assert.equal(plugin.reviewUI.engine.pool[0].id, id);
  body.set(renamed, note);
  plugin.reviewUI.engine = await new ReviewEngine(storage).init();
  await new PoolReceiver(plugin).receive();
  assert.equal(writes, 1);
  assert.equal(plugin.reviewUI.engine.pool.length, 1);
  assert.ok(body.has(first) && !body.has(renamed));
  assert.equal(body.get(mobileInbox + '/已入池/另一份.txt'), note);
  for (let i = 0; i < 61; i++) body.set(mobileInbox + '/' + i + '.md', note.replace(capture, capture + '-' + i));
  await new PoolReceiver(plugin).receive();
  assert.equal(plugin.reviewUI.engine.pool.length, 62);
  assert.ok(body.has(mobileInbox + '/已入池/60.md'));
});

test('iPhone press preserves the selected word when WebKit collapses the selection before click', async () => {
  const host = mobile();
  const { PoolPane } = host.load('./review-pool-view.cjs');
  const { ReviewEngine } = host.load('./review-engine.cjs');
  const engine = await new ReviewEngine({ read: async () => null, write: async () => {} }).init();
  const entry = { id: randomUUID(), kind: 'pfr', title: '材料', text: '劳动过程与价值增殖过程', receivedAt: new Date().toISOString() };
  await engine.importPool([entry]);
  const ui = { plugin: { app: {}, settings: {} }, engine, refreshDesk() {} };
  const pane = new PoolPane({ ui }, new host.Element());
  pane.refresh();
  assert.equal(pane.layout.dataset.view, 'list');
  pane.toggleBatch();
  assert.equal(pane.list.querySelectorAll('label').length, 1);
  assert.equal(pane.list.querySelectorAll('button').length, 0);
  pane.endSelection();
  pane.list.querySelectorAll('button')[0].click();
  assert.equal(pane.layout.dataset.view, 'excerpt');
  const quote = pane.quote;
  host.doc.selection = { anchorNode: quote, focusNode: quote, isCollapsed: false, getRangeAt: () => ({
    startContainer: quote, startOffset: 0, toString: () => '劳动过程',
    cloneRange: () => ({ selectNodeContents() {}, setEnd() {}, toString: () => '' })
  }) };
  const create = pane.detail.button('挖空卡');
  create.dispatchEvent(new Event('pointerdown'));
  host.doc.selection = null;
  create.click();
  const modal = host.dialog;
  await modal.ready;
  const input = modal.entryField, mark = modal.contentEl.button('挖空选中文字');
  assert.equal(mark.attributes['aria-keyshortcuts'], 'Meta+Shift+K');
  assert.equal(input.value, entry.text);
  assert.match(modal.contentEl.textContent, /1 个空/);
  assert.notEqual(host.doc.activeElement, input);
  input.focus();
  input.setSelectionRange(1, 1);
  host.doc.dispatchEvent(new Event('selectionchange'));
  assert.ok(mark.disabled);
  input.setSelectionRange(5, 11);
  host.doc.dispatchEvent(new Event('selectionchange'));
  assert.ok(!mark.disabled);
  mark.dispatchEvent(new Event('pointerdown'));
  input.setSelectionRange(0, 0);
  host.doc.dispatchEvent(new Event('selectionchange'));
  input.blur();
  mark.click();
  assert.match(modal.contentEl.textContent, /2 个空/);
  modal.contentEl.button('一起回忆').click();
  modal.saveButton.click();
  await engine.tail;
  assert.equal(engine.poolCards.length, 1);
  assert.equal(engine.poolCards[0].answer, '〔1〕 劳动过程\n〔2〕 价值增殖过程');
  assert.deepEqual(host.notices.filter(message => !message.startsWith('已保存')), []);
});

test('iPad evidence search uses vault and safe web links; returning to the draft selects the original sentence without a keyboard', async () => {
  const host = mobile(true);
  const { SourceCatalog } = host.load('./research-sources.cjs');
  const { DraftEvidenceWorkflow } = host.load('./draft-evidence-view.cjs');
  const { openDraftOverview } = host.load('./draft-overview-view.cjs');
  const file = new host.TFile('论文.md');
  const claim = '统一评分量表提高评分一致性。';
  const pool = [
    { kind: 'pfr', clipboardApp: '浏览器', id: randomUUID(), originURL: 'https://example.org/test', text: '统一评分量表可以帮助评分。' },
    { kind: 'pfr', clipboardApp: '浏览器', id: randomUUID(), originURL: 'javascript:alert(1)', text: '另一个统一评分量表有局限。' },
    { kind: 'wanderread', item: randomUUID(), id: randomUUID(), text: '评分一致性取决于评价方式。' }
  ];
  let selection;
  const editor = { getValue: () => claim, getSelection: () => claim, getCursor: point => point === 'from' ? 0 : claim.length,
    posToOffset: offset => offset, offsetToPos: offset => offset,
    setSelection: (a, b) => { selection = [a, b]; }, scrollIntoView() {}, focus: () => assert.fail('opened keyboard') };
  const leaf = { view: { file, editor } };
  const vault = { adapter: { getBasePath: () => assert.fail('desktop API') }, getName: () => '研究库',
    getAbstractFileByPath: () => file, getMarkdownFiles: () => [file], cachedRead: async () => claim };
  const workspace = { getLeavesOfType: () => [leaf], revealLeaf: async () => {}, setActiveLeaf: (_, opts) => assert.ok(!opts.focus) };
  const commands = new Map(), protocols = new Set();
  const plugin = { app: { vault, workspace }, settings: { assistMode: 'local' }, addCommand: cmd => commands.set(cmd.id, cmd),
    registerObsidianProtocolHandler: id => protocols.add(id), registerEditorExtension: () => assert.fail('desktop extension') };
  const ui = { plugin, engine: { pool, followUps: [], data: { cards: {} } }, sources: new SourceCatalog(vault, () => pool) };
  const workflow = new DraftEvidenceWorkflow(ui);
  workflow.start();
  assert.ok(protocols.has('pfr-draft-use') && !protocols.has('pfr-evidence-return'));
  assert.equal(commands.get('draft-evidence').editorCheckCallback(false, editor, leaf.view), true);
  const dialog = host.dialog;
  await dialog.ready;
  assert.equal(dialog.rows.length, 3);
  assert.equal(dialog.results.querySelectorAll('a').length, 1);
  assert.equal(dialog.results.querySelectorAll('a')[0].attributes.href, pool[0].originURL);
  assert.doesNotMatch(dialog.results.textContent, /核对原页|核对出处/);
  assert.equal(dialog.session.anchor.digest, createHash('sha256').update(claim).digest('hex'));
  await workflow.resume(dialog.session.id);
  assert.deepEqual(selection, [0, claim.length]);
  await openDraftOverview(ui, file, leaf.view);
  assert.match(host.dialog.contentEl.textContent, /命令面板/);
  assert.deepEqual(host.notices, []);
});
