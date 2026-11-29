// SPDX-License-Identifier: MPL-2.0
const { Modal, Notice, MarkdownView, TFile, setIcon } = require('obsidian');
const { randomUUID } = require('crypto');
const { button, clean, iconLabel } = require('./review-view.cjs');
const { markdownLines, sourceLabels, sourcesInNote, sourceMaterial, studyHint, recallFrame } = require('./research-record.cjs');
const { clipboardSource } = require('./research-sources.cjs');
const { parseCards } = require('./review-engine.cjs');
const { clozeCard, combinedCloze, clozeLine, clozeHint, markCloze, shiftClozes, poolSource, webOrigin, webDocument } = require('./review-pool.cjs');
const { studyRows } = require('./review-round.cjs');
const { recallAuthorFields } = require('./review-assist-view.cjs');
const { PoolBatch } = require('./review-batch.cjs');

const mac = process.platform === 'darwin';
const markShortcut = mac ? '⇧⌘K' : 'Ctrl+Shift+K';
const saveShortcut = mac ? '⌘↵' : 'Ctrl+Enter';
const mod = event => mac ? event.metaKey : event.ctrlKey;

function quoteOffsets(selection, container) {
  if (selection && !selection.isCollapsed && container?.contains(selection.anchorNode) && container.contains(selection.focusNode)) {
    const range = selection.getRangeAt(0);
    const before = range.cloneRange();
    before.selectNodeContents(container);
    before.setEnd(range.startContainer, range.startOffset);
    return [before.toString().length, before.toString().length + range.toString().length];
  }
  return null;
}

function initialExcerpt(text, selection, container) {
  const offsets = quoteOffsets(selection, container);
  if (offsets) {
    const [start, end] = offsets;
    for (const match of text.matchAll(/\S[\s\S]*?(?=\n\s*\n|$)/g)) {
      if (start < match.index || end > match.index + match[0].length) continue;
      const sentence = match[0].trimEnd();
      if (sentence.length <= 1600 && sentence !== text.slice(start, end).trim()) {
        return { sentence, range: [start - match.index, Math.min(end - match.index, sentence.length)] };
      }
      break;
    }
    const picked = text.slice(start, end).trim();
    if (picked) return { sentence: picked.slice(0, 1600) };
  }
  return { sentence: (text.trim().split(/\n\s*\n/, 1)[0] || '').slice(0, 1600) };
}

class ClozeAuthor extends Modal {
  constructor(ui, { entry, file, sentence, range, selections = range ? [range] : [], origin, batch }) {
    super(ui.plugin.app);
    Object.assign(this, { ui, entry, file, sentence, selections, origin, batch, groupId: randomUUID() });
  }
  onOpen() {
    this.closed = false;
    if (this.batch && this.entryField) { this.entryField.focus(); return; }
    this.build();
  }
  onClose() { this.closed = true; }
  changeBatchEntry(entry) {
    Object.assign(this, { entry, ...initialExcerpt(entry.text), selections: [], groupId: randomUUID(), entryField: null });
    this.contentEl.empty();
    if (!this.closed) this.build();
  }
  build() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-cloze-modal');
    this.contentEl.addClass('pfr-research');
    if (this.batch) {
      this.modalEl?.addClass('pfr-batch-author');
      this.contentEl.addClass('pfr-author', 'pfr-compact-author');
    }
    iconLabel(this.titleEl, 'scissors', '制作挖空卡');
    const body = this.contentEl.createDiv({ cls: 'pfr-cloze-editor' + (this.batch ? ' pfr-author-body' : '') });
    if (this.batch) {
      this.batch.progress(body);
      body.createEl('p', { cls: 'pfr-author-context pfr-context', text: [this.entry.title, this.entry.locator].filter(Boolean).join(' · ') });
    }
    const label = body.createEl('label', { cls: 'pfr-field' });
    label.createSpan({ text: '要记住的段落' });
    const input = this.entryField = label.createEl('textarea', { attr: { rows: '4', maxlength: '1600' } });
    input.value = this.sentence;
    const tools = body.createDiv({ cls: 'pfr-source-actions' });
    let ranges = [], active, together = Boolean(this.batch?.together), lastText = input.value;
    const blank = button(tools, '挖空选中文字', () => mark(), false, 'scissors');
    blank.setAttribute('aria-keyshortcuts', mac ? 'Meta+Shift+K' : 'Control+Shift+K');
    blank.addEventListener('mousedown', event => event.preventDefault());
    tools.createEl('kbd', { text: markShortcut });
    const marked = body.createDiv({ cls: 'pfr-cloze-marks', attr: { 'aria-label': '已标记的空' } });
    const mode = body.createDiv({ cls: 'pfr-cloze-mode', attr: { role: 'group', 'aria-label': '多空的复习方式' } });
    const choose = value => {
      together = value;
      if (this.batch) this.batch.together = value;
      status.textContent = '';
      paint();
    };
    const separate = button(mode, '逐个回忆', () => choose(false));
    const combined = button(mode, '一起回忆', () => choose(true));
    const hintField = body.createEl('details');
    hintField.createEl('summary', { text: '加个提示' });
    const hint = hintField.createEl('input', { attr: { type: 'text', maxlength: '100', 'aria-label': '挖空提示', placeholder: '例如：研究方法' } });
    const preview = body.createEl('blockquote', { cls: 'pfr-cloze-line' });
    const footer = this.batch ? this.contentEl.createDiv({ cls: 'pfr-author-footer' }) : body;
    const status = footer.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
    const actions = footer.createDiv({ cls: 'pfr-research-actions' });
    const commit = async start => {
      if (this.saving || !ranges.length) return;
      this.saving = true;
      input.disabled = true;
      updateActions();
      let cards;
      try {
        const markedCards = together && ranges.length > 1 ? [combinedCloze(input.value, ranges, this.groupId)]
          : ranges.map(range => clozeCard(input.value, range.start, range.end, range.hint, range.id));
        cards = markedCards.map(card => ({ ...card, groupId: this.groupId, ...(this.origin ? { origin: this.origin } : {}) }));
        if (this.batch) await this.batch.save(cards);
        else if (this.entry) await this.ui.engine.savePoolCards(this.entry.id, cards);
        else await this.writeNote(cards);
      } catch (error) { status.textContent = error.message; return; }
      finally { this.saving = false; input.disabled = false; paint(); }
      if (this.batch) { this.batch.advance(true); return; }
      if (!this.closed) this.close();
      this.ui.refreshDesk();
      if (start) this.ui.startRound({ label: '这组挖空', ids: cards.map(card => card.id) });
      else new Notice('已保存 ' + cards.length + ' 张挖空卡。');
    };
    const batchControls = this.batch?.controls(actions, () => commit(false));
    const practice = this.batch ? null : button(actions, '保存并试做', () => commit(true));
    const save = batchControls?.save || button(actions, '保存练习', () => commit(false), true);
    save.setAttribute('title', saveShortcut);
    const updateActions = () => {
      save.disabled = !ranges.length || this.saving;
      if (practice) practice.disabled = save.disabled;
      batchControls?.setBusy(this.saving);
    };
    const remove = button(tools, '移除当前空', () => {
      ranges = ranges.filter(range => range.id !== active);
      active = ranges[0]?.id;
      status.textContent = '';
      paint();
    }, false, 'x');
    const showSelection = () => { blank.disabled = input.selectionStart === input.selectionEnd || this.saving; };
    const paintPreview = () => {
      const range = ranges.find(range => range.id === active);
      preview.empty();
      hintField.hidden = !range;
      if (range) {
        try {
          const card = together && ranges.length > 1 ? combinedCloze(input.value, ranges, this.groupId)
            : clozeCard(input.value, range.start, range.end, range.hint, range.id);
          clozeLine(preview, card.cloze);
          const cue = clozeHint(card.cloze);
          if (cue) preview.createSpan({ cls: 'pfr-context', text: '（' + cue + '）' });
        } catch (error) { status.textContent = error.message; }
      } else preview.createEl('span', { cls: 'pfr-context', text: '选中词或短语后加一个空。可以在同一段继续选。' });
    };
    const paint = () => {
      const current = ranges.find(range => range.id === active);
      hint.value = current?.hint || '';
      remove.hidden = !current;
      marked.empty();
      marked.hidden = !ranges.length;
      if (ranges.length) marked.createSpan({ cls: 'pfr-context', text: ranges.length + ' 个空' });
      for (const [index, range] of ranges.entries()) {
        const control = button(marked, String(index + 1) + ' · ' + input.value.slice(range.start, range.end), () => {
          active = range.id;
          input.setSelectionRange(range.start, range.end);
          input.focus();
          status.textContent = '';
          paint();
        });
        control.setAttribute('aria-pressed', String(range.id === active));
      }
      mode.hidden = ranges.length < 2;
      separate.setAttribute('aria-pressed', String(!together));
      combined.setAttribute('aria-pressed', String(together));
      showSelection();
      paintPreview();
      updateActions();
    };
    const mark = () => {
      if (this.saving) return;
      try {
        const next = markCloze(input.value, ranges, input.selectionStart, input.selectionEnd);
        if (!ranges.includes(next)) ranges = [...ranges, next].sort((a, b) => a.start - b.start);
        active = next.id;
        status.textContent = '';
        paint();
        input.focus();
      } catch (error) { status.textContent = error.message; }
    };
    input.addEventListener('input', () => {
      const revised = shiftClozes(lastText, input.value, ranges);
      status.textContent = revised.length === ranges.length ? '' : '改到的空已移除，可以重新选中。';
      ranges = revised;
      if (!ranges.some(range => range.id === active)) active = ranges[0]?.id;
      lastText = input.value;
      paint();
    });
    input.addEventListener('select', showSelection);
    hint.addEventListener('input', () => {
      const current = ranges.find(range => range.id === active);
      if (current) current.hint = hint.value;
      paintPreview();
    });
    (this.batch ? this.contentEl : body).onkeydown = event => {
      if (!mod(event) || event.isComposing || event.repeat || event.altKey) return;
      const markKey = event.shiftKey && event.key.toLowerCase() === 'k';
      if (!markKey && !(event.key === 'Enter' && !event.shiftKey)) return;
      event.preventDefault(); event.stopPropagation();
      if (markKey) mark();
      else commit(false);
    };
    input.focus();
    for (const selection of this.selections) {
      input.setSelectionRange(...selection);
      mark();
    }
    if (!this.selections.length) input.setSelectionRange(0, 0);
    paint();
  }
  async writeNote(cards) {
    const { vault } = this.app;
    const ids = new Set(cards.map(card => card.id));
    await vault.process(this.file, text => {
      clean(this.ui.plugin, this.file, text);
      if (!markdownLines(text).writable) throw Error('笔记末尾还有未闭合的正文区域，请先核对笔记。');
      const existing = parseCards(text, this.file.path).filter(card => ids.has(card.id));
      if (existing.length) {
        if (existing.length === cards.length && cards.every(card => existing.some(saved => saved.id === card.id && saved.question === card.question && saved.answer === card.answer))) return text;
        throw Error('这组练习的编号已经存在，请重新打开。');
      }
      const blocks = cards.map(card => '```pfr-card\n' + JSON.stringify(card, null, 2) + '\n```');
      return text + '\n\n' + blocks.join('\n\n') + '\n';
    });
    const stored = parseCards(await vault.read(this.file), this.file.path).filter(card => ids.has(card.id));
    if (stored.length !== cards.length) throw Error('暂时无法确认整组卡片已写入笔记。');
  }
}

function createClozeFromNote(ui, context) {
  const workspace = ui.plugin.app.workspace;
  const file = context?.file || workspace.getActiveFile();
  const editor = context?.editor || workspace.getActiveViewOfType(MarkdownView)?.editor;
  if (!(file instanceof TFile) || file.extension !== 'md' || !editor) throw Error('先在一篇笔记的编辑视图里打开要制卡的句子。');
  const text = editor.getValue();
  const selection = editor.listSelections?.() || [{ anchor: editor.getCursor('from'), head: editor.getCursor('to') }];
  const offsets = selection.map(({ anchor, head }) => [editor.posToOffset(anchor), editor.posToOffset(head)].sort((a, b) => a - b))
    .sort((a, b) => a[0] - b[0]);
  const start = offsets[0][0], end = Math.max(...offsets.map(range => range[1]));
  const paragraph = [...text.matchAll(/\S[\s\S]*?(?=\n\s*\n|$)/g)]
    .find(match => match.index <= start && match.index + match[0].length >= end);
  if (offsets.length > 1 && !paragraph) throw Error('请在同一句或同一段里选择多个空。');
  const sentence = paragraph ? paragraph[0] : text.slice(start, end) || editor.getLine(editor.getCursor().line);
  if (sentence.length > 1600) {
    const smaller = offsets.length === 1 && text.slice(start, end).trim();
    if (!smaller || smaller.length > 1600) throw Error('请先选出不超过 1600 字、带有上下文的一段。');
    new ClozeAuthor(ui, { file, sentence: smaller }).open();
    return;
  }
  const selections = paragraph ? offsets.filter(([a, b]) => a < b && text.slice(a, b).trim() !== sentence.trim())
    .map(([a, b]) => [a - paragraph.index, b - paragraph.index]) : [];
  const source = sourcesInNote(text).find(entry => entry.start <= start && entry.end >= end);
  new ClozeAuthor(ui, { file, sentence, selections, origin: source ? sourceMaterial(source, file).source : undefined }).open();
}

class ShortAnswerAuthor extends Modal {
  constructor(ui, entry, batch) {
    super(ui.plugin.app);
    Object.assign(this, { ui, entry, batch, id: randomUUID() });
  }
  onOpen() {
    this.closed = false;
    if (this.batch && this.entryField) { this.entryField.focus(); return; }
    this.build();
  }
  onClose() { this.closed = true; this.cancelAssist?.(); }
  changeBatchEntry(entry) {
    this.cancelAssist?.();
    Object.assign(this, { entry, id: randomUUID(), entryField: null });
    this.contentEl.empty();
    if (!this.closed) this.build();
  }
  build() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-compact-modal', 'pfr-short-modal');
    if (this.batch) this.modalEl?.addClass('pfr-batch-author');
    this.contentEl.addClass('pfr-research', 'pfr-author', 'pfr-compact-author');
    iconLabel(this.titleEl, 'message-circle', '制作短问答');
    const body = this.contentEl.createDiv({ cls: 'pfr-author-body' });
    this.batch?.progress(body);
    const source = body.createEl('details', { cls: 'pfr-author-source' });
    const summary = source.createEl('summary');
    const context = [sourceLabels[this.entry.kind], this.entry.locator, this.entry.title].filter(Boolean).join(' · ');
    iconLabel(summary.createDiv({ cls: 'pfr-author-source-label', attr: { title: context } }), 'quote', context);
    summary.createSpan({ cls: 'pfr-author-quote-preview', text: this.entry.text.slice(0, 240) });
    source.createEl('blockquote', { cls: 'pfr-author-quote', text: this.entry.text });
    const { question, answer, hint, frame, cancel } = recallAuthorFields(body, this.ui, {
      text: this.entry.text, comment: this.entry.comment, onChange: () => update() });
    this.entryField = question;
    this.cancelAssist = cancel;
    const footer = this.contentEl.createDiv({ cls: 'pfr-author-footer' });
    const status = footer.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
    const actions = footer.createDiv({ cls: 'pfr-research-actions' });
    const commit = async start => {
      if (this.saving || !question.value.trim() || !answer.value.trim()) return;
      const cue = studyHint(hint.value);
      const card = { version: 1, kind: 'short-qa', id: this.id, question: question.value.trim(),
        answer: answer.value.trim(), created: new Date().toISOString(), ...(cue && { hint: cue }), ...(frame() && { frame: frame() }) };
      this.saving = true;
      status.textContent = '';
      question.disabled = answer.disabled = hint.disabled = true;
      this.cancelAssist?.();
      update();
      try {
        if (this.batch) await this.batch.save([card]);
        else await this.ui.engine.savePoolCard(this.entry.id, card);
      } catch (error) { status.textContent = error.message; return; }
      finally {
        this.saving = false;
        question.disabled = answer.disabled = hint.disabled = false;
        update();
      }
      this.cancelAssist?.();
      if (this.batch) { this.batch.advance(true); return; }
      if (!this.closed) this.close();
      this.ui.refreshDesk();
      if (start) this.ui.openFacts(card.id);
      else new Notice('已保存短问答。');
    };
    const batchControls = this.batch?.controls(actions, () => commit(false));
    const practice = this.batch ? null : button(actions, '保存并试做', () => commit(true));
    const save = batchControls?.save || button(actions, '保存练习', () => commit(false), true);
    save.setAttribute('title', saveShortcut);
    const update = () => {
      save.disabled = Boolean(this.saving) || !question.value.trim() || !answer.value.trim();
      if (practice) practice.disabled = save.disabled;
      batchControls?.setBusy(this.saving);
    };
    body.addEventListener('input', update);
    this.contentEl.onkeydown = event => {
      if (event.key !== 'Enter' || !mod(event) || event.isComposing || event.repeat || event.shiftKey || event.altKey) return;
      event.preventDefault(); event.stopPropagation();
      commit(false);
    };
    update();
    question.focus();
  }
}

function openOriginal(entry) {
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/open', [entry.pdfPath], { timeout: 8000 }, error =>
      error ? reject(Error('暂时打不开原 PDF。可继续读这里保存的摘录。')) : resolve());
  });
}

const stages = { all: '全部', waiting: '待处理', made: '已制卡', later: '稍后看', trash: '废纸篓' };
const sources = { all: '全部来源', ...sourceLabels };
const sourceIcons = { wanderread: 'book-open', pfr: 'clipboard', mobile: 'smartphone' };
const cardType = card => card.version === 2 ? '科研判断' : recallFrame(card.frame)?.label || ({ cloze: '挖空', 'short-qa': '短问答' }[card.kind] || '问答');
const stageOf = row => row.entry.trashedAt ? 'trash' : row.entry.parked ? 'later' : row.cards.length ? 'made' : 'waiting';
const matches = (filter, value) => filter === 'all' || filter === value;
const matchesStage = (filter, row) => filter === 'all' ? stageOf(row) !== 'trash' : filter === stageOf(row);
const canProcess = row => stageOf(row) === 'waiting' && Boolean(row.entry.text);
const batchModes = [
  ['cloze', '挖空卡', 'scissors'], ['short', '短问答', 'message-circle'], ['research', '科研判断', 'file-pen-line']
];
const changeLabels = { park: '已移到稍后看', unpark: '已移回加工池', trash: '已移到废纸篓',
  restore: '已恢复', purge: '已彻底删除' };

function sourceBadge(parent, kind) {
  const badge = parent.createSpan({ cls: 'pfr-pool-source', attr: { 'data-source': kind } });
  iconLabel(badge, sourceIcons[kind], sourceLabels[kind]);
}

function facets(parent, labels, choose) {
  return Object.entries(labels).map(([key, label]) => {
    const control = button(parent, label, () => choose(key));
    const count = control.createSpan({ cls: 'pfr-pool-count' });
    return { key, label, control, count };
  });
}

function updateFacets(facets, current, countFor) {
  for (const { key, label, control, count } of facets) {
    const value = String(countFor(key));
    if (count.textContent !== value) count.setText(value);
    control.setAttribute('aria-label', label + ' ' + value);
    control.setAttribute('aria-pressed', String(key === current));
  }
}

class PoolPane {
  constructor(desk, parent) {
    this.desk = desk;
    this.ui = desk.ui;
    this.stage = 'waiting';
    this.source = 'all';
    this.query = '';
    this.checked = new Set();
    this.checkboxes = new Map();
    this.visible = [];
    this.narrowList = false;
    this.root = parent.createDiv({ cls: 'pfr-desk-body pfr-pool-body' });
    const top = this.root.createEl('header', { cls: 'pfr-desk-header pfr-pool-header' });
    iconLabel(top.createEl('h1', { cls: 'pfr-pool-title' }), 'inbox', '加工池');
    const navigation = top.createDiv({ cls: 'pfr-pool-navigation' });
    this.resumeButton = button(navigation, '继续刚才的复习', () => {
      const session = this.ui.researchSession;
      if (session?.pausedAt != null) session.open();
    }, true, 'corner-up-left');
    button(navigation, '返回复习台', () => this.desk.showDesk(), false, 'arrow-left');
    const shell = this.root.createDiv({ cls: 'pfr-pool-shell' });
    const toolbar = shell.createDiv({ cls: 'pfr-pool-toolbar' });
    const stageGroup = toolbar.createDiv({ cls: 'pfr-pool-stages', attr: { role: 'group', 'aria-label': '处理状态' } });
    this.stageFacets = facets(stageGroup, stages, stage => { this.stage = stage; this.refresh(null, true); });
    const tools = toolbar.createDiv({ cls: 'pfr-pool-tools' });
    const search = tools.createEl('label', { cls: 'pfr-pool-search' });
    setIcon(search.createSpan({ cls: 'pfr-ui-icon', attr: { 'aria-hidden': 'true' } }), 'search');
    this.search = search.createEl('input', { attr: {
      type: 'search', placeholder: '搜索摘录、标题或引文键', 'aria-label': '搜索加工池'
    } });
    const searchChange = () => {
      const query = this.search.value.trim().toLocaleLowerCase();
      if (query === this.query) return;
      this.query = query;
      this.refresh(null, true);
    };
    this.search.addEventListener('input', event => { if (!event.isComposing) searchChange(); });
    this.search.addEventListener('compositionend', searchChange);
    this.listToggle = button(tools, '摘录列表', () => this.showList(!this.narrowList, true), false, 'panel-left');
    this.listToggle.addClass('pfr-pool-list-toggle');
    this.listToggle.setAttribute('aria-expanded', 'false');
    this.batchStart = button(tools, '批量加工', () => {
      if (this.ui.poolBatch) { this.ui.poolBatch.open(); return; }
      this.choosingBatch = !this.choosingBatch;
      this.updateBatchControls();
      if (this.choosingBatch) this.modeButtons[0].focus();
    });
    this.batchStartLabel = iconLabel(this.batchStart, 'layers', '批量加工');
    this.batchStart.addClass('pfr-pool-start');
    this.batchToggle = button(tools, '多选', () => this.toggleBatch(), false, 'list-checks');
    this.buildBatchControls(shell);
    const body = this.layout = shell.createDiv({ cls: 'pfr-pool-layout', attr: { 'data-view': 'excerpt' } });
    const sidebar = body.createEl('aside', { cls: 'pfr-pool-sidebar', attr: { 'aria-label': '摘录列表' } });
    const sourceGroup = sidebar.createDiv({ cls: 'pfr-pool-sources', attr: { role: 'group', 'aria-label': '摘录来源' } });
    this.sourceFacets = facets(sourceGroup, sources, source => { this.source = source; this.refresh(null, true); });
    this.list = sidebar.createEl('ul', { cls: 'pfr-pool-list' });
    this.detail = body.createEl('article', { cls: 'pfr-pool-detail', attr: { 'aria-label': '当前摘录' } });
    this.root.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || this.changing
        || (event.target === this.search && this.search.value) || (!this.selecting && !this.choosingBatch)) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.choosingBatch) {
        this.choosingBatch = false;
        this.updateBatchControls();
        this.batchStart.focus();
      } else this.endSelection();
    });
  }
  showList(value, focus = false) {
    this.narrowList = value;
    const shown = value || Boolean(this.selecting);
    const listVisible = this.list.getClientRects().length > 0;
    if (listVisible) this.savedListScroll = this.list.scrollTop;
    this.layout.dataset.view = shown ? 'list' : 'excerpt';
    this.listToggle.setAttribute('aria-expanded', String(shown));
    if (!listVisible && this.list.getClientRects().length) this.list.scrollTop = this.savedListScroll || 0;
    if (focus && this.listToggle.getClientRects().length) {
      if (shown) (this.list.querySelector('button[aria-pressed="true"]') || this.search).focus();
      else this.detail.focus({ preventScroll: true });
    }
  }
  position() {
    return { stage: this.stage, source: this.source, search: this.search.value, selected: this.selected,
      selecting: this.selecting, checked: [...this.checked],
      listShown: this.narrowList, listScroll: this.list.getClientRects().length ? this.list.scrollTop : this.savedListScroll || 0,
      quoteScroll: this.quote?.scrollTop || 0 };
  }
  restore(state) {
    this.stage = state.stage;
    this.source = state.source;
    this.search.value = state.search;
    this.query = state.search.trim().toLocaleLowerCase();
    this.selected = state.selected;
    this.selecting = state.selecting;
    this.checked = new Set(state.checked);
    this.showList(state.listShown);
    this.refresh();
    this.savedListScroll = state.listScroll;
    this.list.scrollTop = state.listScroll;
    if (this.selected === state.selected && this.quote) this.quote.scrollTop = state.quoteScroll;
    (this.originalButton || this.detail).focus({ preventScroll: true });
  }
  inspect(entry) {
    const state = this.position();
    return this.ui.openReturnableSource(poolSource(entry), 'pool', () => this.ui.openPool(null, state));
  }
  buildBatchControls(shell) {
    this.batchBar = shell.createDiv({ cls: 'pfr-pool-batch', attr: { role: 'group', 'aria-label': '批量处理摘录' } });
    const summary = this.batchBar.createDiv({ cls: 'pfr-pool-batch-summary' });
    const all = summary.createEl('label', { cls: 'pfr-pool-check-all' });
    this.selectAll = all.createEl('input', { attr: { type: 'checkbox' } });
    all.createSpan({ text: '全选当前结果' });
    this.selectAll.addEventListener('change', () => {
      this.checked = new Set(this.selectAll.checked ? this.visible.map(row => row.entry.id) : []);
      this.updateBatchControls();
    });
    this.batchCount = summary.createSpan({ cls: 'pfr-pool-batch-count', attr: { 'aria-live': 'polite' } });
    const actions = this.batchBar.createDiv({ cls: 'pfr-pool-batch-actions' });
    const selectedIds = () => this.selectedRows().map(row => row.entry.id);
    this.batchButtons = {
      park: button(actions, '稍后看', () => this.applyBatch(selectedIds(), 'park'), false, 'bookmark'),
      unpark: button(actions, '移回加工池', () => this.applyBatch(selectedIds(), 'unpark'), false, 'undo-2'),
      trash: button(actions, '删除', () => this.applyBatch(selectedIds(), 'trash'), false, 'trash-2'),
      restore: button(actions, '恢复', () => this.applyBatch(selectedIds(), 'restore'), false, 'undo-2'),
      purge: button(actions, '彻底删除', () => this.confirmPurge(selectedIds()), false, 'trash-2')
    };
    this.batchButtons.trash.addClass('pfr-pool-delete');
    this.batchButtons.purge.addClass('pfr-pool-delete');
    this.batchDone = button(actions, '完成', () => this.endSelection());
    this.modeBar = shell.createDiv({ cls: 'pfr-pool-batch pfr-pool-batch-modes', attr: { role: 'group', 'aria-label': '选择批量加工题型' } });
    this.modeSummary = this.modeBar.createSpan({ cls: 'pfr-pool-batch-count', attr: { 'aria-live': 'polite' } });
    const modes = this.modeBar.createDiv({ cls: 'pfr-pool-batch-actions' });
    this.modeButtons = batchModes.map(([mode, label, icon]) => button(modes, label, () => this.startBatch(mode), false, icon));
  }
  selectedRows() { return this.visible.filter(row => this.checked.has(row.entry.id)); }
  batchRows() {
    return (this.orderedRows || this.visible).filter(row => canProcess(row) && (!this.selecting || this.checked.has(row.entry.id)));
  }
  toggleBatch() {
    if (this.changing) return;
    if (this.selecting) { this.endSelection(); return; }
    this.choosingBatch = false;
    this.selecting = true;
    this.refresh();
    this.selectAll.focus();
  }
  endSelection() {
    if (this.changing) return;
    this.selecting = false;
    this.checked.clear();
    this.choosingBatch = false;
    this.refresh();
    if (this.batchToggle.disabled) this.search.focus();
    else this.batchToggle.focus();
  }
  startBatch(mode) {
    const rows = this.batchRows();
    if (this.changing || this.ui.poolBatch || !rows.length) return;
    const batch = new PoolBatch(this.ui, rows);
    const entry = rows[0].entry;
    if (mode === 'cloze') batch.author = new ClozeAuthor(this.ui, { entry, batch, ...initialExcerpt(entry.text) });
    else if (mode === 'short') batch.author = new ShortAnswerAuthor(this.ui, entry, batch);
    else batch.author = this.ui.authorPool(entry, batch);
    this.ui.poolBatch = batch;
    this.selecting = false;
    this.choosingBatch = false;
    this.checked.clear();
    this.refresh();
    batch.open();
  }
  updateBatchControls() {
    const rows = this.selectedRows();
    const count = rows.length;
    const trash = this.stage === 'trash';
    const parked = count ? rows.every(row => row.entry.parked) : this.stage === 'later';
    const hasCards = rows.some(row => row.cards.length > 0);
    const batch = this.ui.poolBatch;
    const eligible = this.batchRows().length;
    this.batchStart.hidden = !batch && this.stage !== 'waiting' && this.stage !== 'all';
    this.batchStart.disabled = Boolean(this.changing) || (!batch && !eligible);
    this.batchStartLabel.setText(batch ? '继续加工' : '批量加工');
    this.modeBar.hidden = !this.choosingBatch || Boolean(batch) || !eligible;
    this.batchStart.setAttribute('aria-expanded', String(!this.modeBar.hidden));
    this.modeSummary.setText((this.selecting ? '已选' : '当前筛选') + ' · ' + eligible + ' 条待处理');
    this.batchToggle.disabled = Boolean(this.changing) || (!this.selecting && !this.visible.length);
    this.batchToggle.setAttribute('aria-pressed', String(Boolean(this.selecting)));
    this.batchBar.hidden = !this.selecting;
    this.batchDone.disabled = Boolean(this.changing);
    this.selectAll.checked = count > 0 && count === this.visible.length;
    this.selectAll.indeterminate = count > 0 && count < this.visible.length;
    this.selectAll.disabled = Boolean(this.changing) || !this.visible.length;
    this.batchCount.textContent = '已选 ' + count + ' 条' + (hasCards ? ' · 含已制卡摘录' : '');
    for (const [action, control] of Object.entries(this.batchButtons)) {
      control.disabled = Boolean(this.changing) || !count || (action === 'trash' && hasCards);
      if (action === 'park') control.hidden = trash || parked;
      else if (action === 'unpark') control.hidden = trash || !parked;
      else if (action === 'trash') control.hidden = trash;
      else control.hidden = !trash;
    }
    for (const [id, checkbox] of this.checkboxes) {
      checkbox.checked = this.checked.has(id);
      checkbox.disabled = Boolean(this.changing);
    }
  }
  async applyBatch(ids, action) {
    if (this.changing || !ids.length) return false;
    this.changing = true;
    this.updateBatchControls();
    try {
      await this.ui.engine.managePool(ids, action);
      const affected = new Set(ids);
      if (affected.has(this.selected)) {
        const from = this.visible.findIndex(row => row.entry.id === this.selected);
        const neighbors = [...this.visible.slice(from + 1), ...this.visible.slice(0, from)];
        this.selected = neighbors.find(row => !affected.has(row.entry.id))?.entry.id;
      }
      for (const id of ids) this.checked.delete(id);
      this.ui.refreshDesk();
      new Notice(changeLabels[action] + ' ' + ids.length + ' 条摘录' + (action === 'trash' ? '，可恢复。' : '。'));
      return true;
    } finally {
      this.changing = false;
      this.updateBatchControls();
    }
  }
  confirmPurge(ids) {
    if (!ids.length || this.changing) return;
    const modal = new Modal(this.ui.plugin.app);
    modal.onOpen = () => {
      iconLabel(modal.titleEl, 'trash-2', '彻底删除 ' + ids.length + ' 条摘录？');
      modal.contentEl.createEl('p', { text: '这些摘录将从研习废纸篓移除，无法在研习中恢复。' });
      const actions = modal.contentEl.createDiv({ cls: 'pfr-research-actions' });
      const cancel = button(actions, '取消', () => modal.close());
      const confirm = button(actions, '彻底删除', async () => {
        confirm.disabled = cancel.disabled = true;
        try { if (await this.applyBatch(ids, 'purge')) modal.close(); }
        finally { confirm.disabled = cancel.disabled = false; }
      });
      confirm.addClass('mod-warning');
      cancel.focus();
    };
    modal.open();
  }
  openCloze() {
    const entry = this.currentEntry;
    if (!entry?.text || entry.trashedAt) return false;
    const selection = this.quote?.ownerDocument.getSelection();
    new ClozeAuthor(this.ui, { entry, ...initialExcerpt(entry.text, selection, this.quote) }).open();
    return true;
  }
  narrowExcerpt(entry) {
    const selection = this.quote?.ownerDocument.getSelection();
    const offsets = quoteOffsets(selection, this.quote);
    const modal = new Modal(this.ui.plugin.app);
    modal.modalEl.addClass('pfr-research-modal', 'pfr-narrow-modal');
    iconLabel(modal.titleEl, 'scissors', '再摘一段');
    const body = modal.contentEl.createDiv({ cls: 'pfr-research pfr-cloze-editor pfr-narrow-editor' });
    body.createEl('p', { cls: 'pfr-context', text: [entry.title || '研贴摘录', entry.locator].filter(Boolean).join(' · ') });
    const label = body.createEl('label', { cls: 'pfr-narrow-label', text: '圈出值得单独留下的文字' });
    const quote = label.createEl('textarea', { attr: { rows: '7', readonly: 'readonly', spellcheck: 'false' } });
    quote.value = entry.text;
    const state = body.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
    const actions = body.createDiv({ cls: 'pfr-research-actions' });
    button(actions, '取消', () => modal.close());
    const save = button(actions, '保存到加工池', async () => {
      save.disabled = true;
      state.textContent = '';
      try {
        const id = await this.ui.engine.narrowClipboardExcerpt(entry.id, entry.text, quote.selectionStart, quote.selectionEnd);
        modal.close();
        this.refresh(id);
        new Notice('已存为一条独立摘录。');
      } catch (error) {
        state.textContent = error.message;
        update();
      }
    }, true, 'tray');
    const update = () => {
      const selected = quote.value.slice(quote.selectionStart, quote.selectionEnd).trim();
      save.disabled = !selected || selected === quote.value.trim();
    };
    for (const event of ['select', 'keyup', 'pointerup']) quote.addEventListener(event, update);
    modal.open();
    quote.focus();
    if (offsets) {
      const offset = n => entry.text.slice(0, n).replace(/\r\n?/g, '\n').length;
      quote.setSelectionRange(...offsets.map(offset));
    } else quote.setSelectionRange(0, 0);
    update();
  }
  refresh(id, resetScroll = false) {
    this.resumeButton.hidden = this.ui.researchSession?.pausedAt == null;
    if (id || resetScroll) {
      this.checked.clear();
      this.choosingBatch = false;
      if (id) this.selecting = false;
    }
    const cards = this.ui.engine.poolCards;
    const bySource = new Map();
    for (const card of cards) {
      if (!bySource.has(card.poolId)) bySource.set(card.poolId, []);
      bySource.get(card.poolId).push(card);
    }
    const active = this.ui.engine.pool;
    const deleted = this.ui.engine.poolTrash;
    const records = [...active, ...deleted].map(entry => ({ entry, cards: bySource.get(entry.id) || [] }));
    const requested = id && records.find(row => row.entry.id === id);
    if (requested) {
      this.stage = stageOf(requested);
      if (!matches(this.source, requested.entry.kind)) this.source = requested.entry.kind;
      this.selected = id;
      this.query = this.search.value = '';
    }
    const found = records.filter(({ entry }) => !this.query ||
      [entry.title, entry.text, entry.citekey, entry.locator, entry.clipboardApp, entry.originURL, sourceLabels[entry.kind]]
        .some(value => value?.toLocaleLowerCase().includes(this.query)));
    const fromSource = found.filter(row => matches(this.source, row.entry.kind));
    const inStage = found.filter(row => matchesStage(this.stage, row));
    updateFacets(this.stageFacets, this.stage, key => fromSource.filter(row => matchesStage(key, row)).length);
    updateFacets(this.sourceFacets, this.source, key => inStage.filter(row => matches(key, row.entry.kind)).length);
    const visible = inStage.filter(row => matches(this.source, row.entry.kind))
      .sort((a, b) => (b.entry.trashedAt || b.entry.receivedAt).localeCompare(a.entry.trashedAt || a.entry.receivedAt));
    this.visible = visible;
    const visibility = new Set(this.visible.map(row => row.entry.id));
    this.checked = new Set([...this.checked].filter(id => visibility.has(id)));
    const selected = this.visible.find(row => row.entry.id === this.selected) || this.visible[0];
    this.selected = selected?.entry.id;
    this.renderList(this.visible, resetScroll, requested);
    this.updateBatchControls();
    this.layout.dataset.hasEntry = String(Boolean(selected));
    if (requested) this.narrowList = false;
    this.showList(this.narrowList);
    this.show(selected, { total: active.length, trashTotal: deleted.length, inStage: inStage.length,
      fromSource: fromSource.filter(row => matchesStage(this.stage, row)).length });
  }
  renderList(rows, resetScroll, requested) {
    const documents = new Map();
    for (const row of rows) {
      const { entry } = row;
      const work = entry.item || entry.citekey || entry.pdfPath || webDocument(entry.originURL) || entry.id;
      const key = entry.kind + '/' + work;
      if (!documents.has(key)) documents.set(key, []);
      documents.get(key).push(row);
    }
    this.orderedRows = [...documents.values()].flat();
    const previous = this.list.ownerDocument.activeElement?.dataset;
    const previousScroll = this.list.scrollTop;
    if (resetScroll) this.savedListScroll = 0;
    let focus, target;
    this.list.empty();
    this.checkboxes.clear();
    this.list.hidden = !rows.length;
    for (const excerpts of documents.values()) {
      const { kind, title } = excerpts[0].entry;
      const doc = this.list.createEl('li', { cls: 'pfr-pool-document' });
      const heading = doc.createDiv({ cls: 'pfr-pool-document-head' });
      sourceBadge(heading, kind);
      heading.createSpan({ cls: 'pfr-pool-document-title', text: title || '未命名摘录', attr: { title: title || '未命名摘录' } });
      const members = doc.createEl('ul', { cls: 'pfr-pool-entries' });
      for (const row of excerpts) {
        const { entry } = row;
        const item = members.createEl('li');
        if (this.selecting) {
          item.addClass('pfr-pool-check-row');
          const check = item.createEl('input', { cls: 'pfr-pool-check', attr: {
            type: 'checkbox', 'aria-label': '选择摘录 ' + (entry.text.trim().slice(0, 45) || entry.title || '图摘')
          } });
          check.dataset.poolCheck = entry.id;
          check.addEventListener('change', () => {
            if (check.checked) this.checked.add(entry.id);
            else this.checked.delete(entry.id);
            this.updateBatchControls();
          });
          this.checkboxes.set(entry.id, check);
          if (entry.id === previous?.poolCheck) focus = check;
        }
        const control = button(item, '', () => {
          this.selected = entry.id;
          for (const node of this.list.querySelectorAll('button')) node.setAttribute('aria-pressed', String(node === control));
          this.show(row);
          if (this.narrowList) this.showList(false, true);
        });
        control.addClass('pfr-pool-row');
        control.setAttribute('data-pool-id', entry.id);
        control.setAttribute('aria-pressed', String(entry.id === this.selected));
        const meta = [entry.locator, this.stage === 'all' ? stages[stageOf(row)] : ''].filter(Boolean).join(' · ');
        if (meta) control.createEl('small', { text: meta });
        control.createSpan({ text: entry.text.replace(/\s+/g, ' ').slice(0, 140) || '图摘' });
        if (entry.id === previous?.poolId) focus = control;
        if (entry.id === requested?.entry.id) target = control;
      }
    }
    this.list.scrollTop = resetScroll ? 0 : previousScroll;
    if (focus) focus.focus({ preventScroll: true });
    if (target) target.scrollIntoView({ block: 'nearest' });
  }
  emptyState({ total, trashTotal, inStage, fromSource }) {
    const panel = this.detail.createDiv({ cls: 'pfr-pool-empty' });
    const title = panel.createEl('h2', { attr: { role: 'status' } });
    let action;
    if (this.query) {
      iconLabel(title, 'search', '没有匹配的摘录');
      action = ['清除搜索', () => { this.query = this.search.value = ''; this.refresh(null, true); this.search.focus(); }];
    } else if (this.stage === 'trash' && !trashTotal) {
      iconLabel(title, 'trash-2', '废纸篓是空的');
      action = ['回待处理', () => { this.stage = 'waiting'; this.refresh(null, true); }];
    } else if (this.stage !== 'trash' && !total) {
      iconLabel(title, 'inbox', '加工池还是空的');
      if (trashTotal) action = ['查看废纸篓', () => { this.stage = 'trash'; this.refresh(null, true); }];
      else panel.createEl('p', { text: '在漫读点亮「送研习」，或在研贴开启「复制时送研习」，摘录就会出现在这里。' });
    } else if (this.source !== 'all' && (inStage || !fromSource)) {
      iconLabel(title, 'inbox', '当前没有' + sources[this.source] + '摘录');
      action = ['查看全部来源', () => { this.source = 'all'; this.refresh(null, true); }];
    } else {
      iconLabel(title, 'inbox', this.stage === 'waiting' ? '待处理已清空' : '这里还没有摘录');
      action = ['查看全部摘录', () => { this.stage = 'all'; this.refresh(null, true); }];
    }
    if (this.ui.plugin.poolError) panel.createEl('p', { cls: 'pfr-inline-status', text: '暂时还没收完摘录。可稍后重试。' });
    if (action) button(panel, ...action);
  }
  show(row, counts) {
    const key = row ? JSON.stringify([row.entry, row.cards.map(card => [card.id, this.ui.engine.data.cards[card.id]?.revision])])
      : JSON.stringify([this.stage, this.source, this.query, counts, this.ui.plugin.poolError]);
    if (key === this.detailKey) return;
    this.detailKey = key;
    this.detail.empty();
    this.currentEntry = row?.entry;
    this.quote = null;
    this.originalButton = null;
    this.detail.setAttribute('tabindex', '-1');
    this.detail.setAttribute('data-empty', String(!row));
    if (!row) {
      this.emptyState(counts);
      return;
    }
    const { entry, cards } = row;
    const reading = this.detail.createDiv({ cls: 'pfr-pool-reading' });
    const meta = reading.createDiv({ cls: 'pfr-pool-provenance' });
    sourceBadge(meta, entry.kind);
    if (entry.clipboardApp && entry.clipboardApp !== entry.title) meta.createSpan({ text: entry.clipboardApp });
    if (entry.locator) meta.createSpan({ text: entry.locator });
    if (entry.citekey) meta.createSpan({ cls: 'pfr-pool-citekey', text: '@' + entry.citekey });
    if (entry.parentId) meta.createSpan({ cls: 'pfr-narrow-tag', text: '二次摘录' });
    if (entry.locationUnverified) meta.createSpan({ text: '出处待核' });
    if (entry.trashedAt) meta.createSpan({ text: '废纸篓' });
    if (!entry.trashedAt && process.platform === 'darwin' &&
        (entry.kind === 'wanderread' || clipboardSource(poolSource(entry)) || entry.pdfPath)) {
      this.originalButton = button(meta, entry.pdfPath ? '打开原 PDF' : '核对出处',
        () => entry.pdfPath && !entry.clipboardApp ? openOriginal(entry) : this.inspect(entry),
        false, 'arrow-up-right');
      this.originalButton.addClass('pfr-pool-origin');
    }
    reading.createEl('h2', { text: entry.title || '未命名摘录' });
    this.quote = reading.createEl('blockquote', { cls: 'pfr-pool-quote', text: entry.text || '这是一条图摘。回到漫读可看原图。' });
    if (entry.referenceTranslation?.text) {
      const translation = reading.createDiv({ cls: 'pfr-pool-reference' });
      translation.createEl('h3', { text: entry.referenceTranslation.checkReferences
        ? '参考译文 · 请核对数字和引文' : '参考译文' });
      translation.createEl('blockquote', { cls: 'pfr-pool-quote', text: entry.referenceTranslation.text });
    }
    if (entry.comment) reading.createEl('p', { cls: 'pfr-pool-comment', text: entry.comment });
    const footer = this.detail.createDiv({ cls: 'pfr-pool-footer' });
    if (entry.trashedAt) {
      const actions = footer.createDiv({ cls: 'pfr-pool-links' });
      button(actions, '恢复摘录', () => this.applyBatch([entry.id], 'restore'), false, 'undo-2');
      button(actions, '彻底删除', () => this.confirmPurge([entry.id]), false, 'trash-2').addClass('pfr-pool-delete');
      return;
    }
    if (entry.text) {
      footer.createEl('h3', { text: '制作练习' });
      const actions = footer.createDiv({ cls: 'pfr-pool-actions', attr: { role: 'group', 'aria-label': '制作练习' } });
      const cloze = button(actions, '挖空卡', () => this.openCloze(), false, 'scissors');
      cloze.setAttribute('title', markShortcut);
      cloze.setAttribute('aria-keyshortcuts', mac ? 'Meta+Shift+K' : 'Control+Shift+K');
      cloze.addEventListener('mousedown', event => event.preventDefault());
      button(actions, '短问答', () => new ShortAnswerAuthor(this.ui, entry).open(), false, 'message-circle');
      button(actions, '科研判断', () => this.ui.authorPool(entry), false, 'file-pen-line');
    }
    const links = footer.createDiv({ cls: 'pfr-pool-links' });
    if (entry.kind !== 'mobile') {
      const note = button(links, '打开关联笔记', async () => {
        note.disabled = true;
        try { await this.ui.openArchivedSource(entry); }
        finally { note.disabled = false; }
      }, false, 'file-text');
    }
    if (entry.kind === 'pfr' && entry.text?.trim().length > 1) {
      const narrow = button(links, '再摘一段…', () => this.narrowExcerpt(entry), false, 'scissors');
      narrow.addEventListener('mousedown', event => event.preventDefault());
    }
    const parent = this.ui.engine.data.pool?.[entry.parentId];
    if (parent && parent.kind === entry.kind && parent.item === entry.item && !parent.trashedAt && !parent.discarded)
      button(links, '回到长摘录', () => this.refresh(parent.id), false, 'corner-up-left');
    const web = webOrigin(entry.originURL);
    if (web) {
      const link = links.createEl('a', { cls:'external-link', text:'打开来源网页', href:web });
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
    button(links, entry.parked ? '移回加工池' : '稍后看',
      () => this.applyBatch([entry.id], entry.parked ? 'unpark' : 'park'), false, entry.parked ? 'undo-2' : 'bookmark');
    if (!cards.length) button(links, '删除摘录', () => this.applyBatch([entry.id], 'trash'), false, 'trash-2').addClass('pfr-pool-delete');
    if (cards.length) {
      const saved = this.detail.createDiv({ cls: 'pfr-pool-made' });
      const header = saved.createEl('header');
      header.createEl('h3', { text: '这段做过的卡' });
      const document = studyRows(cards, this.ui.engine.pool)[0];
      button(header, '复习同一来源', () => this.ui.startRound({ label: document.documentTitle, documentKey: document.documentKey }), false, 'book-open');
      for (const card of cards) {
        const line = saved.createDiv();
        line.createEl('small', { text: cardType(card) });
        line.createEl('span', { text: card.claim || card.question });
        const status = this.ui.engine.status(card);
        if (status.suspended) {
          button(line, '恢复复习', async () => {
            const { current } = await this.ui.cardForRating(card.id, card.hash, card.version);
            await this.ui.engine.suspend(current, false);
            this.refresh();
          });
        } else if (status.dueAt <= new Date()) {
          button(line, '练这一条', () => card.version === 2 ? this.ui.openResearch(null, null, card.id) : this.ui.openFacts(card.id));
        }
      }
    }
  }
}

module.exports = { PoolPane, createClozeFromNote, cardType };
