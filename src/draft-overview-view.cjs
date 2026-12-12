// SPDX-License-Identifier: MPL-2.0
const { Modal, Notice } = require('obsidian');
const { isMacDesktop, isMobile } = require('./runtime.cjs');
const { draftUsages, readDraftEvidence } = require('./draft-evidence.cjs');
const { draftOverview, draftPriority, pendingPosition, appliedFollowUps, followUpOutstanding } = require('./draft-overview.cjs');
const { sourceLabels, sourceMaterial } = require('./research-record.cjs');
const { displayName, openClipboardExcerpt, openWander, sourceKey, clipboardSource } = require('./research-sources.cjs');
const { followUpTitle, openNoteAt, openSource, pendingItems } = require('./research-ui.cjs');
const { parseCards } = require('./review-engine.cjs');
const { poolPath, poolSource, webOrigin } = require('./review-pool.cjs');
const { button, iconLabel, noteText } = require('./review-view.cjs');

async function scheduledRevisits(groups) {
  if (!isMacDesktop || !groups.some(group =>
    group.used.some(use => use.item) || group.start != null && group.pending.some(entry => entry.material?.source?.item))) return [];
  try {
    const { readFile } = require('fs/promises');
    const { homedir } = require('os');
    const index = JSON.parse(await readFile(homedir() + '/Library/Application Support/WanderRead/excerpt-revisits.json', 'utf8'));
    return index.version === 1 && Array.isArray(index.entries) ? index.entries : [];
  } catch (_) { return []; }
}

async function overviewData(ui, file, leaf) {
  const text = await noteText(ui.plugin, file, leaf);
  const entries = pendingItems(ui.engine, parseCards(text, file.path)).map(({ entry }) => entry);
  const evidence = readDraftEvidence(text, { details: true });
  const { uses, rechecks } = evidence;
  const completed = appliedFollowUps(uses);
  const groups = draftOverview(text, file.path, entries, evidence);
  return {
    text,
    groups,
    priority: draftPriority(groups, await scheduledRevisits(groups)),
    dismissed: entries.filter(entry => entry.file === file.path && entry.dismissed && followUpOutstanding(completed, rechecks, entry))
  };
}

async function openDraftOverview(ui, file, view) {
  const leaf = view?.leaf;
  new DraftOverviewModal(ui, file, leaf, await overviewData(ui, file, leaf)).open();
}

class DraftOverviewModal extends Modal {
  constructor(ui, file, leaf, data) {
    super(ui.plugin.app);
    Object.assign(this, { ui, file, leaf, ...data, status: 'all' });
    this.pool = new Map(ui.engine.pool.map(row => [sourceKey(row), row]));
    this.checked = new Set();
  }
  onOpen() {
    this.modalEl.addClass('pfr-research-modal', 'pfr-overview-modal');
    iconLabel(this.titleEl, 'list-tree', '证据总览');
    this.contentEl.addClass('pfr-overview');
    const header = this.contentEl.createEl('header', { cls: 'pfr-overview-header' });
    iconLabel(header.createEl('p', { cls: 'pfr-overview-file' }), 'file-text', displayName(this.file));
    const filters = header.createDiv({ cls: 'pfr-overview-filters', attr: { role: 'group', 'aria-label': '证据状态' } });
    this.filters = new Map();
    for (const [status, title] of [['all', '全部'], ['used', '已用'], ['pending', '待核']]) {
      const control = button(filters, title, () => { this.status = status; this.render(true); });
      const count = control.createEl('span', { cls: 'pfr-overview-count' });
      this.filters.set(status, { control, count });
    }
    this.results = this.contentEl.createDiv({ cls: 'pfr-overview-results' });
    this.render();
  }
  onClose() { this.closed = true; }
  render(reset = false) {
    const usedCount = this.groups.reduce((total, group) => total + group.used.length, 0);
    const pendingCount = this.groups.reduce((total, group) => total + group.pending.length, 0);
    const counts = { all: usedCount + pendingCount, used: usedCount, pending: pendingCount };
    for (const [status, { control, count }] of this.filters) {
      control.setAttribute('aria-pressed', String(status === this.status));
      count.setText(String(counts[status]));
    }
    const previousScroll = this.results.scrollTop;
    this.results.empty();
    const showPriority = this.status === 'all' && !this.priorityHidden
      && (this.priority.pending.length || this.priority.reading.length);
    const promoted = showPriority ? this.priorities() : new Set();
    let shown = showPriority ? 1 : 0;
    for (const group of this.groups) {
      const used = this.status === 'pending' ? [] : group.used;
      const pending = this.status === 'used' ? [] : group.pending.filter(entry => !promoted.has(entry.id));
      if (!used.length && !pending.length) continue;
      shown++;
      const section = this.results.createEl('section', { cls: 'pfr-overview-group' });
      const header = section.createEl('header', { cls: 'pfr-overview-paragraph' });
      const title = header.createDiv();
      if (group.section) title.createEl('small', { text: group.section });
      title.createEl('h3', { text: group.paragraph || '待定位到原段' });
      if (group.start != null) {
        const use = used[0];
        this.backToParagraph(header, use ? text => draftUsages(text).find(row =>
          row.id === use.id && row.note === use.note && row.item === use.item) : text => pendingPosition(text, pending[0]));
      }
      for (const use of used) this.used(section, use);
      for (const entry of pending) this.pending(section, entry, group.start != null);
    }
    if (!shown) {
      const message = { all: '这篇稿件还没有已用或待核的证据。', used: '这篇稿件还没有带回的证据。', pending: '这篇稿件没有待核证据。' };
      const empty = this.results.createDiv({ cls: 'pfr-overview-empty' });
      iconLabel(empty.createEl('h3'), 'bookmark', message[this.status]);
      if (this.status === 'all' && !this.dismissed.length) empty.createEl('p', {
        text: isMobile ? '选中稿句，在命令面板里点「从稿件找回证据」。' : '选中稿句，右键点「从稿件找回证据」。'
      });
    }
    if (this.status !== 'used' && this.dismissed.length) this.archive();
    this.results.scrollTop = reset ? 0 : previousScroll;
  }
  backToParagraph(parent, locate) {
    return button(parent, '回到原段', () => {
      this.close();
      return openNoteAt(this.ui.plugin, this.file, locate, { preferredLeaf: this.leaf, select: true });
    }, false, 'corner-up-left');
  }
  priorities() {
    const panel = this.results.createEl('section', { cls: 'pfr-overview-priority' });
    const header = panel.createEl('header');
    iconLabel(header.createEl('h3'), 'clock-arrow-up', '为这篇优先回看');
    button(header, '这次略过', () => {
      this.priorityHidden = true;
      this.render();
      this.filters.get('all').control.focus();
    });
    const promoted = new Set();
    for (const entry of this.priority.pending) {
      const group = this.groups.find(group => group.pending.includes(entry));
      if (!group) continue;
      this.pending(panel, entry, true, group.paragraph);
      promoted.add(entry.id);
    }
    for (const entry of this.priority.reading) {
      const row = this.row(panel, 'reading', 'wanderread', [entry.title, entry.location].filter(Boolean).join(' · '),
        '', entry.question || '重读这段摘录');
      button(row.createDiv({ cls: 'pfr-overview-actions' }), '去漫读回看', async () => {
        await this.ui.draftEvidence.openRevisit(entry, this.file, this.leaf, () => !this.closed);
        this.close();
      }, false, 'arrow-up-right');
    }
    return promoted;
  }
  row(parent, status, kind, reference, quote, question) {
    const row = parent.createDiv({ cls: 'pfr-overview-row', attr: { 'data-status': status } });
    const body = row.createDiv({ cls: 'pfr-overview-entry' });
    const meta = body.createDiv({ cls: 'pfr-overview-meta' });
    if (status !== 'dismissed') {
      const [icon, label] = status === 'reading' ? ['book-open', '到期摘录'] : status === 'used' ? ['check', '已用'] : ['bookmark', '待核'];
      iconLabel(meta.createSpan({ cls: 'pfr-overview-status' }), icon, label);
    }
    if (kind) meta.createSpan({ text: sourceLabels[kind], cls: 'pfr-overview-source' });
    if (reference) meta.createSpan({ text: reference, cls: 'pfr-overview-reference', attr: { title: reference } });
    if (question) body.createEl('p', { cls: 'pfr-overview-question', text: question });
    if (quote) body.createEl('blockquote', { text: quote });
    return row;
  }
  webLink(row, url) {
    const link = row.createEl('a', { cls: 'external-link', attr: { href: url, target: '_blank', rel: 'noopener noreferrer' } });
    iconLabel(link, 'arrow-up-right', '打开出处');
    return link;
  }
  sourceButton(row, open) {
    button(row, '打开出处', async () => {
      await open();
      this.close();
    }, false, 'arrow-up-right');
  }
  sourceForUse(use, kind) {
    const source = { kind, id: use.note, ...(use.item ? { item: use.item } : {}) };
    const pool = !use.archivedPath && this.pool.get(sourceKey(source));
    source.path = use.archivedPath || (pool ? poolPath : this.file.path);
    if (pool) source.poolId = pool.id;
    return source;
  }
  used(parent, use) {
    const kind = use.item ? 'wanderread' : 'pfr';
    const row = this.row(parent, 'used', kind, use.reference, use.excerpt);
    const actions = row.createDiv({ cls: 'pfr-overview-actions' });
    const source = this.sourceForUse(use, kind);
    const url = webOrigin(use.originURL || (!isMacDesktop && this.pool.get(sourceKey(source))?.originURL));
    if (url) this.webLink(actions, url);
    else if (use.archivedPath || !isMacDesktop)
      this.sourceButton(actions, () => openSource(this.ui, source, { archived: Boolean(use.archivedPath) }));
    else if (use.item) this.sourceButton(actions, () => openWander({ kind, item: use.item, id: use.note }));
    else this.sourceButton(actions, () => openClipboardExcerpt(use.note, this.ui.plugin.app.vault));
    const withdraw = button(actions, '撤下待核', () => this.withdraw(withdraw, use, kind), false, 'undo-2');
  }
  async withdraw(control, use, kind) {
    if (this.withdrawing) return;
    this.withdrawing = control.disabled = true;
    try {
      const source = this.sourceForUse(use, kind);
      const done = await this.ui.draftEvidence.withdrawFromDraft(this.file, this.leaf, use, source, this.text, () => !this.closed);
      if (!done) return;
      new Notice('引文已撤下，回到待核。');
      Object.assign(this, await overviewData(this.ui, this.file, this.leaf));
      if (!this.closed) {
        if (this.status === 'used') this.status = 'pending';
        this.render();
        this.filters.get(this.status).control.focus();
      }
    } finally { this.withdrawing = control.disabled = false; }
  }
  pending(parent, entry, anchored, paragraph) {
    const source = entry.material?.source;
    const pool = source && this.pool.get(sourceKey(source));
    const original = pool ? poolSource(pool) : source;
    const reference = [entry.recheck?.reference || [pool?.title, pool?.locator].filter(Boolean).join(' · '), entry.day]
      .filter(Boolean).join(' · ');
    const quote = entry.material?.text.replace(/^> ?/gm, '');
    const row = this.row(parent, 'pending', source?.kind, reference,
      paragraph && entry.question ? '' : quote, entry.question || (paragraph || !quote ? followUpTitle(entry) : ''));
    if (paragraph) row.firstElementChild.createEl('small', { cls: 'pfr-overview-anchor', text: paragraph });
    const actions = row.createDiv({ cls: 'pfr-overview-actions' });
    const url = webOrigin(entry.recheck?.originURL || pool?.originURL);
    const close = () => { if (!this.closed) this.close(); };
    if (url) {
      const link = this.webLink(actions, url);
      if (anchored && (entry.recheck?.originURL || clipboardSource(original))) {
        const carry = button(actions, '带回原段', () => this.carry(carry, entry, original, close), true, 'corner-down-left');
        carry.hidden = !this.checked.has(entry.id);
        link.addEventListener('click', () => {
          this.checked.add(entry.id);
          carry.hidden = false;
        });
      }
    } else if (source && anchored && isMacDesktop && (source.kind === 'wanderread' || clipboardSource(original))) {
      const open = button(actions, '打开出处', async () => {
        open.disabled = true;
        try {
          await this.ui.draftEvidence.inspectFollowUp(entry, this.file, this.leaf, original,
            { close, isOpen: () => !this.closed });
        }
        finally { open.disabled = false; }
      }, false, 'arrow-up-right');
    } else if (source?.kind === 'wanderread' && isMacDesktop) {
      this.sourceButton(actions, () => openWander(source));
    } else if (source?.kind === 'pfr' && isMacDesktop && clipboardSource(original)) {
      this.sourceButton(actions, () => openClipboardExcerpt(source.id, this.ui.plugin.app.vault));
    } else if (source?.kind === 'pfr' && anchored && !clipboardSource(original)) {
      button(actions, '打开出处', () => this.inspectArchive(entry), false, 'arrow-up-right');
    } else if (source) this.sourceButton(actions, () => openSource(this.ui, source));
    if (paragraph) this.backToParagraph(actions, text => pendingPosition(text, entry));
    const dismiss = button(actions, '收起', () => this.dismiss(dismiss, entry, true), false, 'archive');
  }
  async carry(control, entry, original, close, archivedFile) {
    control.disabled = true;
    try { await this.ui.draftEvidence.carryFollowUp(entry, this.file, this.leaf, original, close, archivedFile); }
    finally { control.disabled = false; }
  }
  async inspectArchive(entry) {
    const { entry: original, issue } = await this.ui.sources.resolve(entry.material.source, { archived: true });
    if (!original && !isMacDesktop && !this.closed && entry.material.source.poolId) {
      await openSource(this.ui, entry.material.source);
      this.close();
      return;
    }
    if (!original) throw Error(issue);
    if (this.closed) return;
    const text = sourceMaterial(original, original.file).text.replace(/^> ?/gm, '').trim();
    if (!text) throw Error('这条摘录没有可核对的文字。');
    const source = { ...original, text, title: displayName(original.file) };
    const preview = new Modal(this.ui.plugin.app);
    preview.onOpen = () => {
      preview.modalEl.addClass('pfr-research-modal');
      iconLabel(preview.titleEl, 'file-text', source.title);
      const body = preview.contentEl.createDiv({ cls: 'pfr-overview-archive-source' });
      body.createEl('blockquote', { text });
      const actions = body.createDiv({ cls: 'pfr-research-actions' });
      button(actions, '返回总览', () => preview.close());
      const carry = button(actions, '带回原段', () => this.carry(carry, entry, source, () => {
        preview.close();
        if (!this.closed) this.close();
      }, original.file), true, 'corner-down-left');
    };
    preview.open();
  }
  async dismiss(control, entry, dismissed) {
    control.disabled = true;
    try {
      await this.ui.engine.dismissFollowUp(entry, dismissed);
      this.checked.delete(entry.id);
      Object.assign(this, await overviewData(this.ui, this.file, this.leaf));
      this.ui.refreshDesk();
      if (!this.closed) {
        this.render();
        this.filters.get(this.status).control.focus();
      }
    } finally { control.disabled = false; }
  }
  archive() {
    const details = this.results.createEl('details', { cls: 'pfr-overview-archive' });
    details.open = Boolean(this.archiveOpen);
    details.addEventListener('toggle', () => { if (details.isConnected) this.archiveOpen = details.open; });
    const summary = details.createEl('summary', { text: '已收起' });
    summary.createSpan({ text: String(this.dismissed.length), cls: 'pfr-overview-count' });
    for (const entry of this.dismissed) {
      const row = this.row(details, 'dismissed', entry.material?.source.kind, '', '', followUpTitle(entry));
      const restore = button(row, '恢复待核', () => this.dismiss(restore, entry, false), false, 'undo-2');
    }
  }
}

module.exports = { openDraftOverview };
