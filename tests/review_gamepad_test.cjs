// SPDX-License-Identifier: MPL-2.0
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { reviewGamepad, gamepadDefaults, gamepadBindings, remapGamepadButton, captureGamepadButton } = require('../src/review-gamepad.cjs');

function control(x = 0, y = 0) {
  const attrs = new Map();
  return {
    isConnected: true, clicks: 0, disabled: false, hidden: false,
    getClientRects() { return this.hidden ? [] : [this.getBoundingClientRect()]; },
    getBoundingClientRect: () => ({ x, y, width: 90, height: 40 }),
    closest() { return null; },
    getAttribute(name) { return attrs.get(name); },
    setAttribute(name, value) { attrs.set(name, value); },
    removeAttribute(name) { attrs.delete(name); },
    click() { this.clicks++; }
  };
}

function fixture({ enabled = true, missing = false, denied = false, mappings } = {}) {
  const view = new EventTarget(), doc = new EventTarget();
  const container = control(), modal = { containerEl: container };
  const pad = { index: 0, mapping: 'standard', connected: true, buttons: Array.from({ length: 17 }, () => ({})), axes: [0, 0] };
  const panels = [container], statuses = [];
  const front = control(), hint = control(), skip = control(), pause = control(), source = control(), share = control();
  const ratings = [control(0, 0), control(100, 0), control(0, 48), control(100, 48)];
  let nextFrame, polls = 0, rated = false, busy = false, focused = true;
  const detect = () => {
    polls++;
    if (denied) throw new Error('PermissionsPolicy');
    return [pad];
  };
  Object.assign(view, { navigator: { getGamepads: missing ? undefined : detect },
    requestAnimationFrame(cb) { nextFrame = cb; return 42; }, cancelAnimationFrame() { nextFrame = undefined; } });
  Object.assign(doc, { defaultView: view, hasFocus: () => focused, querySelectorAll: () => panels });
  container.ownerDocument = doc;
  const toggle = front.click.bind(front);
  front.click = () => { toggle(); rated = true; };
  const controller = reviewGamepad(modal, { enabled: () => enabled, isBusy: () => busy, reveal: () => front,
    ratings: () => rated ? ratings : [], hint: () => ({ tagName: 'DETAILS', querySelector: () => hint }),
    skip: () => skip, pause: () => pause, source: () => source, share: () => share,
    bindings: () => mappings, onStatus: status => statuses.push(status) });
  const tick = (...buttons) => {
    pad.buttons.forEach((button, index) => { button.pressed = buttons.includes(index); });
    nextFrame?.();
  };
  return { controller, modal, pad, doc, view, panels, statuses, front, hint, skip, pause, source, share, ratings, tick, polls: () => polls,
    busy: value => { busy = value; }, focused: value => { focused = value; } };
}

const chosen = (f, index) => f.ratings[index].getAttribute('data-pfr-gamepad-selected') === 'true';

test('connected confirm reveals fresh answers and requires explicitly selecting a rating', () => {
  const f = fixture();
  f.tick(0);
  assert.equal(f.front.clicks, 0, 'a held button on connection must be released');
  f.tick(); f.tick(0); f.tick(0);
  assert.equal(f.front.clicks, 1);
  f.tick(); f.tick(0);
  assert.equal(f.ratings.reduce((sum, b) => sum + b.clicks, 0), 0);
  f.tick(); f.tick(15);
  assert.equal(chosen(f, 0), true);
  f.tick(); f.tick(15);
  assert.equal(chosen(f, 1), true);
  f.tick(); f.tick(13); f.tick(13);
  assert.equal(chosen(f, 3), true);
  f.tick(); f.tick(0); f.tick(0);
  assert.equal(f.ratings[3].clicks, 1);
  assert.equal(chosen(f, 3), false);
  f.tick(); f.tick(0);
  assert.equal(f.ratings[3].clicks, 1);
  assert.deepEqual(f.statuses, ['waiting', 'ready']);
  f.controller.stop();
});

test('controller pauses for a covered modal, lack of focus, editing and busy, with neutral rearming', () => {
  const f = fixture();
  f.tick(); f.tick(0); f.tick(); f.tick(15);
  assert.equal(chosen(f, 0), true);
  f.panels.push(control());
  f.tick(0);
  assert.equal(chosen(f, 0), false);
  f.panels.pop();
  f.tick(0);
  assert.equal(f.ratings[0].clicks, 0);
  f.tick(); f.tick(15);
  f.doc.activeElement = { closest: selector => selector.includes('textarea') };
  f.tick(0);
  assert.equal(chosen(f, 0), false);
  f.doc.activeElement = undefined;
  f.tick(); f.tick(15);
  assert.equal(chosen(f, 0), true);
  f.focused(false); f.view.dispatchEvent(new Event('blur')); f.focused(true); f.tick(0);
  assert.equal(chosen(f, 0), false);
  f.tick(); f.tick(15);
  f.busy(true); f.tick(0);
  assert.equal(f.ratings[0].clicks, 0);
  f.busy(false); f.tick(0); f.tick(); f.tick(15); f.tick(); f.tick(0);
  assert.equal(f.ratings[0].clicks, 1);
  f.controller.stop();
});

test('stick dead zone, chord guard and auxiliary buttons cannot accidentally confirm', () => {
  const f = fixture();
  f.tick(); f.tick(0); f.tick();
  f.pad.axes = [0.29, 0.23]; f.tick();
  assert.equal(chosen(f, 0), false);
  f.pad.axes = [0.82, 0]; f.tick(0);
  assert.equal(chosen(f, 0), false, 'direction plus confirm must not select or rate');
  f.pad.axes = [0, 0]; f.tick();
  f.pad.axes = [0.82, 0]; f.tick();
  assert.equal(chosen(f, 0), true);
  f.pad.axes = [0, 0]; f.tick(); f.tick(1);
  assert.equal(chosen(f, 0), false);
  f.tick(); f.tick(2); f.tick(2);
  assert.equal(f.hint.clicks, 1);
  f.tick(); f.tick(4);
  assert.equal(f.skip.clicks, 1);
  const before = f.polls();
  f.controller.stop(); f.tick(0);
  assert.equal(f.polls(), before);
});

test('standard mapping and API support are reported without breaking mouse or keyboard operation', () => {
  const f = fixture();
  f.pad.mapping = '';
  f.tick(); f.tick(0);
  assert.deepEqual(f.statuses, ['waiting', 'unsupported']);
  assert.equal(f.front.clicks, 0);
  f.pad.mapping = 'standard'; f.tick(0); f.tick(); f.tick(0);
  assert.equal(f.front.clicks, 1);
  f.controller.stop();
  assert.deepEqual(fixture({ missing: true }).statuses, ['unsupported']);
  assert.deepEqual(fixture({ enabled: false }).statuses, []);
  const denied = fixture({ denied: true });
  denied.tick(); denied.tick();
  assert.deepEqual(denied.statuses, ['waiting', 'unsupported']);
  assert.equal(denied.polls(), 1);
});

test('remapped confirmation and auxiliary buttons use the saved choices and remain independent', () => {
  const swap = remapGamepadButton(gamepadDefaults, 'confirm', 5);
  assert.equal(swap.displaced, 'source');
  assert.deepEqual(gamepadBindings(swap.values), swap.values);
  assert.equal(gamepadBindings({ ...gamepadDefaults, confirm: 5 }), gamepadDefaults, 'duplicate settings fall back as a unit');
  assert.equal(remapGamepadButton(gamepadDefaults, 'confirm', 16), null, 'the system button is reserved');
  const f = fixture({ mappings: swap.values });
  f.tick(); f.tick(0);
  assert.equal(f.front.clicks, 0);
  assert.equal(f.source.clicks, 1);
  f.tick(); f.tick(3); f.tick(3);
  f.tick(); f.tick(8);
  assert.equal(f.pause.clicks, 1);
  assert.equal(f.share.clicks, 1);
  f.tick(); f.tick(5);
  f.tick(); f.tick(15); f.tick(15, 5);
  assert.equal(chosen(f, 0), true);
  assert.equal(f.ratings[0].clicks, 0, 'confirming while still holding direction cannot rate');
  f.tick(); f.tick(5);
  assert.equal(f.ratings[0].clicks, 1);
  f.controller.stop();
});

test('physical binding capture rejects held keys, chords, the guide button and covered dialogs', () => {
  const f = fixture({ enabled: false });
  const found = [];
  const stop = captureGamepadButton(f.modal, { onButton: index => found.push(index) });
  f.tick(0);
  f.tick(); f.tick(16);
  f.tick(); f.tick(1, 3); f.tick(3);
  f.panels.push(control());
  f.tick(); f.tick(4);
  f.panels.pop(); f.tick(4);
  assert.deepEqual(found, []);
  f.tick(); f.tick(5); f.tick(5);
  assert.deepEqual(found, [5]);
  const priorPolls = f.polls();
  f.tick(6);
  assert.equal(f.polls(), priorPolls, 'the single-input capture unsubscribes before invoking its callback');
  stop();
});

test('mapping editor stages conflicts and defaults until explicit confirmation and discards canceled draft', async () => {
  let modal;
  class Element {
    constructor(text = '') { this.textContent = text; this.dataset = {}; }
    createEl(tag, options) { return new Element(options?.text); }
    createDiv(options) { return this.createEl('div', options); }
    addClass() {}
    addEventListener(type, callback) { this[type] = callback; }
    setText(text) { this.textContent = text; }
    setAttribute() {}
  }
  class Modal {
    constructor() {
      this.containerEl = new Element(); this.modalEl = new Element();
      this.titleEl = new Element(); this.contentEl = new Element();
    }
    open() { modal = this; this.onOpen(); }
    close() { this.onClose(); }
  }
  const vm = { module: { exports: {} }, require(id) {
    if (id === 'obsidian') return { Modal };
    if (id === './review-view.cjs') return {
      button(_, text, callback) { const el = new Element(text); el.click = callback; return el; },
      iconLabel(el, _, text) { el.setText(text); }
    };
    return require('../src/review-gamepad.cjs');
  } };
  runInNewContext(readFileSync(require.resolve('../src/review-gamepad-settings.cjs'), 'utf8'), vm);
  const { openGamepadBindings } = vm.module.exports;
  const writes = [];
  const plugin = { settings: {}, async updateSettings(value) { writes.push(value); Object.assign(this.settings, value); } };
  const assign = (action, value) => {
    const { input } = modal.rows.get(action);
    input.value = String(value);
    input.change();
  };
  openGamepadBindings(plugin);
  assign('share', 5);
  assert.equal(modal.draft.source, 8);
  assert.match(modal.status.textContent, /交换了按键/);
  modal.cancelButton.click();
  assert.equal(writes.length, 0);
  openGamepadBindings(plugin);
  assert.equal(modal.draft.share, 8);
  assign('share', 5);
  await modal.saveButton.click();
  assert.equal(writes[0].reviewGamepadBindings.share, 5);
  openGamepadBindings(plugin);
  modal.defaultsButton.click();
  assert.equal(writes.length, 1);
  assert.equal(modal.draft.share, 8);
  await modal.saveButton.click();
  assert.equal(writes[1].reviewGamepadBindings.share, 8);
});
