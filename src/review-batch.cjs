// SPDX-License-Identifier: MPL-2.0
const { Notice } = require('obsidian');
const { button } = require('./review-view.cjs');

class PoolBatch {
  constructor(ui, rows) {
    this.ui = ui;
    this.ids = rows.map(row => row.entry.id);
    this.index = 0;
    this.saved = 0;
    this.skipped = 0;
  }
  get entry() { return this.ui.engine.data.pool[this.ids[this.index]]; }
  open() {
    if (!this.author.closed && this.opened) return;
    this.opened = true;
    this.author.open();
  }
  save(cards) { return this.ui.engine.saveBatchCards(this.ids[this.index], cards); }
  nextIndex() {
    const made = new Set(this.ui.engine.poolCards.map(card => card.poolId));
    return this.ids.findIndex((id, index) => {
      if (index <= this.index || made.has(id)) return false;
      const entry = this.ui.engine.data.pool?.[id];
      return entry?.text && !entry.parked && !entry.trashedAt && !entry.discarded;
    });
  }
  advance(saved) {
    const next = this.nextIndex();
    this.saved += Number(saved);
    this.skipped += Number(!saved) + (next === -1 ? this.ids.length : next) - this.index - 1;
    if (next === -1) return this.finish(true);
    this.index = next;
    this.author.changeBatchEntry(this.entry);
    this.ui.refreshDesk();
  }
  finish(complete = false) {
    if (this.ui.poolBatch !== this) return;
    this.ui.poolBatch = null;
    if (!this.author.closed) this.author.close();
    this.ui.refreshDesk();
    new Notice((complete ? '本批完成' : '本批已结束') + ' · 已加工 ' + this.saved + ' 条'
      + (this.skipped ? ' · 跳过 ' + this.skipped + ' 条' : ''));
  }
  progress(parent) {
    const row = parent.createDiv({ cls: 'pfr-author-progress' });
    row.createSpan({
      text: '第 ' + (this.index + 1) + ' / ' + this.ids.length + ' 条',
      attr: { role: 'status' }
    });
    row.createEl('progress', { attr: {
      value: String(this.index + 1), max: String(this.ids.length), 'aria-label': '批量加工进度'
    } });
  }
  controls(parent, submit) {
    parent.addClass('pfr-batch-footer-actions');
    const end = button(parent, '结束本批', () => { if (!this.author.saving) this.finish(); });
    const skip = button(parent, '跳过这条', () => { if (!this.author.saving) this.advance(false); }, false, 'skip-forward');
    const save = button(parent, this.nextIndex() < 0 ? '保存并完成' : '保存并下一条', submit, true, 'arrow-right');
    return { save, setBusy: busy => { end.disabled = skip.disabled = busy; } };
  }
}

module.exports = { PoolBatch };
