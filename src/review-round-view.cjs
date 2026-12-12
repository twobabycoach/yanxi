// SPDX-License-Identifier: MPL-2.0
const { Modal, setIcon } = require('obsidian');
const { isMobile, randomUUID } = require('./runtime.cjs');
const { button, iconLabel } = require('./review-view.cjs');
const { studyRows, dueTime, reviewTopics } = require('./review-round.cjs');
const { sourceLabels, researchOptions, reviewLengths } = require('./research-record.cjs');

const modes = { source: '按来源', topics: '专题', pick: '自选' };
const name = row => row.card.claim || row.card.question;

class ReviewScopePicker extends Modal {
  constructor(ui) {
    super(ui.plugin.app);
    this.ui = ui;
    this.selected = new Set();
    this.mode = 'source';
    this.query = '';
  }
  async onOpen() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-scope-modal');
    iconLabel(this.titleEl, 'layers', '选择复习范围');
    const body = this.contentEl.createDiv({ cls: 'pfr-scope-body' });
    const tabs = body.createDiv({ cls: 'pfr-scope-tabs', attr: { role: 'group', 'aria-label': '复习范围类型' } });
    this.tabs = Object.entries(modes).map(([key, label]) => [key, button(tabs, label, () => this.choose(key))]);
    const tools = body.createDiv({ cls: 'pfr-scope-tools' });
    this.search = tools.createEl('input', { cls: 'pfr-scope-search', attr: { type: 'search', 'aria-label': '筛选复习范围' } });
    this.length = tools.createEl('select', { cls: 'dropdown', attr: { 'aria-label': '本轮长度' } });
    const plan = reviewLengths[researchOptions(this.ui.plugin.settings.research).length];
    this.length.createEl('option', { text: plan.label, attr: { value: 'default' } });
    this.length.createEl('option', { text: '练完整个范围', attr: { value: 'whole' } });
    const search = () => {
      const query = this.search.value.trim().toLocaleLowerCase();
      if (query === this.query) return;
      this.query = query;
      this.paintResults();
    };
    this.search.addEventListener('input', event => { if (!event.isComposing) search(); });
    this.search.addEventListener('compositionend', search);
    if (isMobile) this.search.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) this.search.blur();
    });
    this.results = body.createDiv({ cls: 'pfr-scope-results' });
    this.footer = body.createDiv({ cls: 'pfr-scope-footer' });
    this.search.disabled = true;
    this.results.createEl('p', { cls: 'pfr-context', text: '正在查找练习…' });
    try {
      const bank = await this.ui.reviewCatalog();
      if (this.closed) return;
      this.rows = studyRows(bank.cards, this.ui.engine.pool);
      this.unread = bank.unread;
      this.search.disabled = false;
      this.choose('source');
      if (!isMobile) this.search.focus();
    } catch (error) { this.results.textContent = error.message; }
  }
  onClose() {
    this.closed = true;
    if (this.ui.scopePicker === this) this.ui.scopePicker = null;
  }
  get topics() { return reviewTopics(this.ui.plugin.settings.reviewTopics); }
  get state() { return this.ui.engine.data.cards; }
  count(rows) {
    const now = new Date();
    return rows.filter(row => dueTime(row.card, this.state, now) <= +now).length;
  }
  choose(mode) {
    if (!this.rows) return;
    this.mode = mode;
    this.query = this.search.value = '';
    this.search.placeholder = { source: '搜索文献或来源', topics: '搜索专题', pick: '搜索练习、文献或来源' }[mode];
    for (const [key, tab] of this.tabs) tab.setAttribute('aria-pressed', String(key === mode));
    this.paintResults();
    this.paintFooter();
  }
  matches(...texts) { return !this.query || texts.some(text => text.toLocaleLowerCase().includes(this.query)); }
  paintResults() {
    this.results.empty();
    this.results.scrollTop = 0;
    if (!this.rows) return;
    if (this.mode === 'source') this.showSources();
    else if (this.mode === 'topics') this.showTopics();
    else this.showChoices();
    if (!this.results.childNodes.length) {
      const text = this.query ? '没有找到匹配项。'
        : this.mode === 'topics' ? '选几条常用的练习，就能存成一个专题。' : '这里还没有可选的练习。';
      this.results.createEl('p', { cls: 'pfr-context pfr-scope-empty', text });
    }
  }
  showSources() {
    for (const provider of Object.values(sourceLabels)) {
      const label = provider + '的全部练习';
      if (!this.matches(label)) continue;
      const rows = this.rows.filter(row => row.provider === provider);
      if (rows.length) this.scopeRow(label, '', this.count(rows), rows.length, () => this.begin({ label, provider }));
    }
    const groups = new Map();
    for (const row of this.rows) {
      if (!groups.has(row.documentKey)) groups.set(row.documentKey, []);
      groups.get(row.documentKey).push(row);
    }
    const list = [...groups.entries()].map(([documentKey, rows]) => {
      const provider = [...new Set(rows.map(row => row.provider))].join('、');
      return { documentKey, rows, provider, title: rows[0].documentTitle, due: this.count(rows) };
    }).filter(group => this.matches(group.title, group.provider));
    list.sort((a, b) => b.due - a.due || a.title.localeCompare(b.title, 'zh'));
    for (const { documentKey, rows, title, provider, due } of list) {
      this.scopeRow(title, provider, due, rows.length, () => this.begin({ label: title, documentKey }));
    }
  }
  showTopics() {
    for (const topic of this.topics.filter(topic => this.matches(topic.name))) {
      const rows = this.rows.filter(row => topic.ids.includes(row.card.id));
      this.scopeRow(topic.name, '', this.count(rows), rows.length,
        () => this.begin({ label: topic.name, ids: topic.ids }), () => this.edit(topic));
    }
  }
  scopeRow(title, detail, due, total, start, edit) {
    const row = this.results.createDiv({ cls: 'pfr-scope-row' });
    const control = button(row, '', start);
    control.addClass('pfr-scope-open');
    const content = control.createSpan({ cls: 'pfr-scope-row-info' });
    content.createSpan({ cls: 'pfr-scope-name', text: title });
    content.createSpan({ cls: 'pfr-context', text: [detail, total + ' 条练习'].filter(Boolean).join(' · ') });
    control.createSpan({ cls: 'pfr-scope-due', text: due ? due + ' 条到期' : '暂无到期' });
    setIcon(control.createSpan({ cls: 'pfr-ui-icon', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
    control.setAttribute('aria-label', title + '，' + due + ' 条到期');
    control.disabled = !due;
    if (edit) button(row, '编辑', edit, false, 'pencil');
  }
  get choices() { return this.rows.filter(row => this.matches(name(row), row.documentTitle, row.provider)); }
  showChoices() {
    const now = new Date();
    for (const row of this.choices) {
      const line = this.results.createEl('label', { cls: 'pfr-scope-choice' });
      const check = line.createEl('input', { attr: { type: 'checkbox' } });
      check.checked = this.selected.has(row.card.id);
      const desc = line.createSpan();
      desc.createSpan({ cls: 'pfr-scope-name', text: name(row).replace(/\s+/g, ' ').slice(0, 120) });
      desc.createSpan({ cls: 'pfr-context', text: row.documentTitle + (dueTime(row.card, this.state, now) <= +now ? ' · 到期' : '') });
      check.addEventListener('change', () => {
        if (check.checked) this.selected.add(row.card.id);
        else this.selected.delete(row.card.id);
        this.updateSelection();
      });
    }
  }
  edit(topic) {
    this.topic = topic;
    this.topicName = topic?.name || '';
    this.naming = Boolean(topic);
    this.selected = new Set(topic?.ids || []);
    this.choose('pick');
  }
  paintFooter() {
    this.footer.empty();
    if (this.unread) this.footer.createEl('p', { cls: 'pfr-context', text: this.unread + ' 篇笔记暂不可读。' });
    const actions = this.footer.createDiv({ cls: 'pfr-research-actions' });
    if (this.mode === 'topics') {
      button(actions, '新建专题', () => this.edit(null), true, 'plus');
      return;
    }
    if (this.mode !== 'pick') return;
    if (this.naming) {
      const field = actions.createEl('input', { attr: { type: 'text', maxlength: '80', placeholder: '专题名称', 'aria-label': '专题名称' } });
      field.value = this.topicName;
      field.addEventListener('input', () => { this.topicName = field.value; this.updateSelection(); });
      if (this.topic) button(actions, '移除专题', () => this.removeTopic());
    }
    this.selectionLabel = this.footer.createDiv({ cls: 'pfr-context', attr: { 'aria-live': 'polite' } });
    button(actions, '选中搜索结果', () => {
      for (const row of this.choices) this.selected.add(row.card.id);
      this.paintResults();
      this.updateSelection();
    });
    this.saveTopic = button(actions, this.naming ? '保存专题' : '保存为专题', () => {
      if (this.naming) return this.save();
      this.naming = true;
      this.paintFooter();
      this.footer.querySelector('input')?.focus();
    });
    this.start = button(actions, '开始复习', () => this.begin({ label: this.topic?.name || '自选范围', ids: [...this.selected] }), true, 'arrow-right');
    this.updateSelection();
  }
  updateSelection() {
    const rows = this.rows.filter(row => this.selected.has(row.card.id));
    const count = this.count(rows);
    this.selectionLabel.textContent = '已选 ' + rows.length + ' 条 · ' + count + ' 条到期';
    this.start.disabled = !count;
    this.saveTopic.disabled = !rows.length || (this.naming && !this.topicName.trim());
  }
  async save() {
    if (this.saving || !this.selected.size || !this.topicName.trim()) return;
    const name = this.topicName.trim();
    if (this.topics.some(topic => topic.id !== this.topic?.id && topic.name === name)) throw Error('已有同名专题。');
    const value = { id: this.topic?.id || randomUUID(), name, ids: [...this.selected] };
    this.saving = true;
    try {
      await this.ui.plugin.updateSettings({ reviewTopics: [...this.topics.filter(topic => topic.id !== value.id), value] });
      if (!this.closed) this.choose('topics');
    } finally { this.saving = false; }
  }
  async removeTopic() {
    if (!this.topic || this.saving) return;
    this.saving = true;
    try {
      await this.ui.plugin.updateSettings({ reviewTopics: this.topics.filter(topic => topic.id !== this.topic.id) });
      if (!this.closed) this.choose('topics');
    } finally { this.saving = false; }
  }
  begin(scope) {
    this.close();
    this.ui.startRound({ ...scope, whole: this.length.value === 'whole' });
  }
}

module.exports = { ReviewScopePicker };
