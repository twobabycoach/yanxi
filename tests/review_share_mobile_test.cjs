// SPDX-License-Identifier: MPL-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { renderShareCard, templates, cardFormats } = require('../src/review-share-layout.cjs');

function openShare(win, isMobile = true) {
  let modal, serial = 0;
  const encoded = [], saved = [], requested = [], folders = [];
  class Element {
    constructor() {
      this.classList = { toggle() {} };
      this.ownerDocument = { defaultView: win };
    }
    createEl() { return new Element(); }
    createDiv() { return new Element(); }
    createSpan() { return new Element(); }
    empty() {} addClass() {} setAttribute() {} addEventListener() {} focus() {}
    querySelectorAll() { return [modal.canvas]; }
    toBlob(callback) { encoded.push(data => callback(new Blob([data], { type: 'image/png' }))); }
  }
  class Modal {
    open() {
      modal = this;
      this.modalEl = this.titleEl = this.contentEl = new Element();
      this.onOpen();
    }
  }
  const mocks = {
    obsidian: { Modal, SuggestModal: Modal },
    './runtime.cjs': { isMobile, randomUUID: () => String(++serial).padStart(8, '0') },
    './review-round.cjs': {},
    './review-view.cjs': {
      button: (_, text, click) => Object.assign(new Element(), { text, click }),
      iconLabel: (target, _, label) => { target.text = label; }
    },
    './review-share.cjs': { shareContent: card => card, shareSourceFields: async () => [], shareCardFields: () => [], shareFooter: () => ({}) },
    './review-share-layout.cjs': { templates, cardFormats, renderShareCard(canvas) { canvas.width = 1440; canvas.height = 1800; }, paintTemplateThumbnail() {} }
  };
  const context = { module: {}, require(name) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    requested.push(name);
    throw Error('Unexpected external dependency: ' + name);
  } };
  runInNewContext(readFileSync(require.resolve('../src/review-share-view.cjs'), 'utf8'), context);
  const vault = { createBinary: async (path, data) => saved.push({ path, data }) };
  const plugin = { app: { vault }, folders: async path => folders.push(path) };
  const closed = context.module.exports.openCardShare({ plugin, engine: { data: { cards: {} } } },
    { question: '研究问题', answer: '判断依据' });
  return { modal, closed, encoded, saved, requested, folders, vault };
}

test('the mobile share sheet receives only the latest PNG in the tap event, and cancelling never creates a file', async () => {
  const shared = [];
  const win = { File, navigator: { canShare: ({ files }) => files[0].type === 'image/png',
    share(payload) { shared.push(payload); return Promise.reject({ name: 'AbortError' }); } } };
  const { modal, encoded, requested, saved, closed } = openShare(win);
  assert.equal(modal.primary.disabled, true);
  modal.layout = 'notes';
  modal.paint();
  encoded[1]('new');
  await modal.preparing;
  encoded[0]('old');
  await Promise.resolve();
  assert.equal(modal.primary.text, '分享图片');
  assert.equal(modal.primary.disabled, false);
  const pending = modal.primary.click();
  assert.equal(shared.length, 1);
  assert.deepEqual(Object.keys(shared[0]), ['files']);
  await pending;
  assert.equal(await shared[0].files[0].text(), 'new');
  assert.equal(shared[0].files[0].name, '研习知识卡-叠页-竖版.png');
  assert.equal(modal.status.textContent, modal.summary());
  win.navigator.share = async () => { throw Error('not allowed'); };
  await modal.primary.click();
  assert.match(modal.status.textContent, /存到库中/);
  assert.deepEqual(saved, []);
  assert.deepEqual(requested, []);
  modal.onClose();
  await closed;
  assert.equal(modal.canvas.width, 0);
});

test('mobile without Web Share or clipboard always offers a unique vault PNG, with retry after write failure', async () => {
  const { modal, encoded, saved, requested, folders, vault } = openShare({ navigator: {} });
  assert.equal(modal.save.text, '存到库中');
  assert.equal(modal.primary.hidden, true);
  for (let i = 0; i < 2; i++) {
    const action = modal.save.click();
    await modal.save.click(); // ignore duplicate taps while awaiting encoding
    encoded.shift()('image-' + i);
    await action;
    assert.equal(saved[i].path, folders[i]);
    assert.match(saved[i].path, /^研习\/分享卡\/研习知识卡-展页-竖版-\w+\.png$/);
    assert.equal(new TextDecoder().decode(saved[i].data), 'image-' + i);
    assert.ok(modal.status.textContent.includes(saved[i].path));
  }
  assert.notEqual(saved[0].path, saved[1].path);
  vault.createBinary = async () => { throw Error('private path'); };
  const action = modal.save.click();
  encoded.shift()('retry');
  await action;
  assert.match(modal.status.textContent, /保存失败/);
  assert.equal(modal.save.disabled, false);
  assert.deepEqual(requested, []);
});

test('unsupported file sharing and denied clipboard access never trigger Electron on mobile', async () => {
  const win = { File, ClipboardItem: class {}, navigator: { canShare: () => false, share() {},
    clipboard: { write: async () => { throw Error('denied'); } } } };
  const { modal, encoded, requested } = openShare(win);
  encoded.shift()('png');
  await modal.preparing;
  assert.equal(modal.primary.text, '复制图片');
  assert.equal(modal.primary.hidden, false);
  const copy = modal.primary.click();
  encoded.shift()('png');
  await copy;
  assert.match(modal.status.textContent, /存到库中/);
  assert.deepEqual(requested, []);
  const desktop = openShare(win, false);
  assert.equal(desktop.modal.save.text, '保存 PNG');
  assert.equal(desktop.modal.primary.text, '复制图片');
  assert.equal(desktop.encoded.length, 0);
});

test('mobile rendering retains full portrait resolution and constrains long cards without truncating content', () => {
  const drawn = [];
  const ctx = new Proxy({
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    measureText(text) { return { width: [...text].length * 28 }; },
    fillText(line) { drawn.push(line); }
  }, { get(target, key) { return target[key] ?? (() => {}); } });
  const canvas = { getContext: () => ctx };
  const paint = answer => renderShareCard(canvas, { question: '案由', answer }, {}, 'paper', false, 'portrait', { mobile: true });
  paint('结论');
  assert.equal(canvas.width, 1440);
  assert.equal(canvas.height, 1800);
  paint('保持研究的可重复性。'.repeat(170) + '完');
  assert.ok(canvas.width * canvas.height < 4_020_000);
  assert.ok(drawn.some(line => line.endsWith('完')));
});
