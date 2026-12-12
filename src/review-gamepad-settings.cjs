// SPDX-License-Identifier: MPL-2.0
const { Modal } = require('obsidian');
const { button, iconLabel } = require('./review-view.cjs');
const { gamepadDefaults, gamepadBindings, gamepadActionNames, gamepadButtonName,
  remapGamepadButton, captureGamepadButton } = require('./review-gamepad.cjs');

const editors = new WeakMap();
const actions = ['confirm', 'hint', 'clear', 'skip', 'pause', 'source', 'share'];
const directions = ['up', 'down', 'left', 'right'];

class GamepadBindingsModal extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
    this.rows = new Map();
    this.saving = false;
  }

  onOpen() {
    this.original = gamepadBindings(this.plugin.settings?.reviewGamepadBindings);
    this.draft = { ...this.original };
    this.modalEl.addClass('pfr-research-modal', 'pfr-pad-settings-modal');
    iconLabel(this.titleEl, 'gamepad-2', '手柄按键映射');
    this.contentEl.addClass('pfr-pad-settings');
    this.contentEl.createEl('p', { cls: 'pfr-pad-intro', text: '选一个动作识别实体键，也可以从下拉框选键。左摇杆始终可以选档。' });
    const list = this.contentEl.createDiv({ cls: 'pfr-pad-binding-list' });
    for (const action of actions) this.addRow(list, action);
    const nav = list.createEl('details', { cls: 'pfr-pad-directions' });
    nav.createEl('summary', { text: '选档方向' });
    for (const action of directions) this.addRow(nav, action);
    const footer = this.contentEl.createDiv({ cls: 'pfr-pad-binding-footer' });
    this.status = footer.createEl('p', { cls: 'pfr-pad-binding-status', attr: { role: 'status' } });
    const controls = footer.createDiv({ cls: 'pfr-pad-binding-actions pfr-research-actions' });
    this.defaultsButton = button(controls, '恢复默认', () => {
      this.endCapture();
      this.draft = { ...gamepadDefaults };
      this.repaint('已预览默认映射。');
    });
    this.cancelButton = button(controls, '取消', () => this.close());
    this.saveButton = button(controls, '确认映射', () => this.apply(), true);
    this.repaint();
  }

  addRow(parent, action) {
    const label = gamepadActionNames[action];
    const row = parent.createDiv({ cls: 'pfr-pad-binding-row' });
    row.createEl('label', { text: label, attr: { for: `pfr-pad-${action}` } });
    const input = row.createEl('select', { cls: 'dropdown', attr: { id: `pfr-pad-${action}` } });
    for (let index = 0; gamepadButtonName(index); index++) {
      input.createEl('option', { text: gamepadButtonName(index), attr: { value: String(index) } });
    }
    input.addEventListener('change', () => this.assign(action, Number(input.value)));
    const listen = button(row, '识别实体键', () => this.listen(action));
    this.rows.set(action, { row, input, listen });
  }

  repaint(message = '') {
    const changed = Object.keys(this.original).some(action => this.original[action] !== this.draft[action]);
    this.status.setText(message || (changed ? '按「确认映射」应用这次调整。' : ''));
    for (const [key, { row, input, listen }] of this.rows) {
      const active = this.listening === key;
      row.dataset.listening = String(active);
      input.value = String(this.draft[key]);
      input.disabled = this.saving;
      listen.disabled = this.saving;
      listen.setText(active ? '取消识别' : '识别实体键');
      listen.setAttribute('aria-label', `${gamepadActionNames[key]} · ${listen.textContent}`);
    }
    this.defaultsButton.disabled = this.saving || Object.keys(gamepadDefaults).every(key => this.draft[key] === gamepadDefaults[key]);
    this.cancelButton.disabled = this.saving;
    this.saveButton.disabled = this.saving || !changed || Boolean(this.listening);
  }

  listen(action) {
    const cancel = this.listening === action;
    this.endCapture();
    if (cancel) { this.repaint(); return; }
    this.listening = action;
    this.repaint();
    this.stopCapture = captureGamepadButton(this, {
      onButton: index => this.assign(action, index),
      onStatus: state => this.status.setText({
        ready: `先松开手柄，再按一下要绑定给「${gamepadActionNames[action]}」的键。`,
        waiting: '等候手柄。配对后按任意手柄键唤醒。',
        unsupported: '当前窗口未识别到标准手柄，可以用下拉框选键。'
      }[state])
    });
  }

  endCapture() {
    this.stopCapture?.();
    this.stopCapture = null;
    this.listening = null;
  }

  assign(action, index) {
    this.endCapture();
    const change = remapGamepadButton(this.draft, action, index);
    if (change) this.draft = change.values;
    const swap = change?.displaced;
    this.repaint(swap ? `「${gamepadActionNames[action]}」和「${gamepadActionNames[swap]}」交换了按键，确认后生效。` : '');
  }

  async apply() {
    if (this.saveButton.disabled) return;
    this.saving = true;
    this.repaint('正在保存映射…');
    try {
      await this.plugin.updateSettings({ reviewGamepadBindings: this.draft });
      this.close();
    } catch (error) {
      this.saving = false;
      this.repaint(error.message || '暂时无法保存映射。');
    }
  }

  onClose() {
    this.endCapture();
    if (editors.get(this.plugin) === this) editors.delete(this.plugin);
  }
}

function openGamepadBindings(plugin) {
  if (editors.has(plugin)) return;
  const editor = new GamepadBindingsModal(plugin);
  editors.set(plugin, editor);
  editor.open();
}

function closeGamepadBindings(plugin) { editors.get(plugin)?.close(); }

module.exports = { openGamepadBindings, closeGamepadBindings };
