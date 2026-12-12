// SPDX-License-Identifier: MPL-2.0
const { MarkdownView, Modal, Notice, TFile } = require('obsidian');
const { distinctCards } = require('./review-engine.cjs');
const { displayName, noteLimit, sourceKey } = require('./research-sources.cjs');
const { sourceLabels } = require('./research-record.cjs');
const { button, iconLabel } = require('./review-view.cjs');
const { cardType } = require('./review-pool-view.cjs');
const { dueTime } = require('./review-round.cjs');
const { openDraftOverview } = require('./draft-overview-view.cjs');

const markdown = file => file instanceof TFile && file.extension === 'md' && !(file.stat?.size > noteLimit);
const cardLabel = card => card.claim || card.question;

class NoteReviewGroups {
  constructor(ui) {
    this.ui = ui;
    this.plugin = ui.plugin;
    this.generation = 0;
  }
  start() {
    const { workspace, vault } = this.plugin.app;
    if (!this.plugin.registerEvent || !this.plugin.register || !workspace.on || !vault.on) return;
    for (const event of ['active-leaf-change', 'file-open']) {
      this.plugin.registerEvent(workspace.on(event, () => this.refresh()));
    }
    this.plugin.registerEvent(vault.on('modify', file => {
      this.ui.sources.cache.delete(file);
      if (file === workspace.getActiveFile()) this.refresh();
    }));
    this.plugin.register(() => {
      this.generation++;
      this.action?.remove();
      this.overviewAction?.remove();
    });
    this.refresh();
  }
  async groups(file) {
    if (!markdown(file)) return [];
    const [sources, local] = await Promise.all([this.ui.sources.fromFile(file), this.ui.readResearchCards(file)]);
    const keys = new Set(sources.map(sourceKey));
    const { engine } = this.ui;
    const pools = new Map(engine.pool.filter(row => keys.has(sourceKey(row)) || (row.note
      && (row.note.archivePath === file.path || this.ui.noteExcerptFile(row)?.path === file.path))).map(row => [row.id, row]));
    const cards = distinctCards([...local, ...engine.poolCards.filter(card => pools.has(card.poolId))]).cards;
    const groups = new Map();
    for (const card of cards) {
      const pool = pools.get(card.poolId);
      const id = pool ? 'pool/' + pool.id : 'note/' + (card.groupId || card.id);
      if (!groups.has(id)) groups.set(id, { pool, cards: [] });
      groups.get(id).cards.push(card);
    }
    return [...groups.values()];
  }
  async refresh() {
    const { workspace } = this.plugin.app;
    const view = workspace.getActiveViewOfType(MarkdownView);
    const generation = ++this.generation;
    if (view !== this.view || !markdown(view?.file)) {
      this.action?.remove();
      this.action = null;
      this.overviewAction?.remove();
      this.overviewAction = null;
      this.view = view;
    }
    if (!view?.addAction || !markdown(view.file)) return;
    if (!this.overviewAction?.isConnected) {
      this.overviewAction = view.addAction('list-tree', '证据总览', () => this.openOverview(view).catch(error => new Notice(error.message)));
      this.overviewAction.addClass('pfr-note-review-action', 'pfr-note-evidence-action');
      this.overviewAction.setAttribute('aria-label', '证据总览');
      iconLabel(this.overviewAction, 'list-tree', '证据总览');
    }
    const { file } = view;
    const groups = await this.groups(file).catch(() => []);
    if (generation !== this.generation || view.file !== file) return;
    const count = groups.reduce((sum, group) => sum + group.cards.length, 0);
    if (!count) {
      this.action?.remove();
      this.action = null;
      return;
    }
    const label = '复习组 · ' + count;
    if (!this.action?.isConnected) {
      this.action = view.addAction('layers', label, () => this.open(view.file).catch(error => new Notice(error.message)));
      this.action.addClass('pfr-note-review-action');
    }
    if (this.action.getAttribute('aria-label') !== label || this.action.textContent.trim() !== label) {
      this.action.setAttribute('aria-label', label);
      iconLabel(this.action, 'layers', label);
    }
  }
  async open(file = this.plugin.app.workspace.getActiveFile()) {
    if (!markdown(file)) throw Error('先打开一篇 Markdown 笔记。');
    const groups = await this.groups(file);
    new NoteReviewModal(this.ui, file, groups).open();
  }
  async openOverview(view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView)) {
    if (!markdown(view?.file)) throw Error('先打开一篇 Markdown 稿件。');
    return openDraftOverview(this.ui, view.file, view);
  }
}

class NoteReviewModal extends Modal {
  constructor(ui, file, groups) {
    super(ui.plugin.app);
    Object.assign(this, { ui, file, groups });
  }
  onOpen() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-note-review-modal');
    this.contentEl.addClass('pfr-research');
    iconLabel(this.titleEl, 'layers', '复习组');
    const body = this.contentEl.createDiv({ cls: 'pfr-note-review-content' });
    const noteTitle = displayName(this.file);
    const top = body.createDiv({ cls: 'pfr-note-review-top' });
    top.createEl('p', { cls: 'pfr-note-review-title', text: noteTitle });
    if (!this.groups.length) {
      body.createEl('p', { cls: 'pfr-context', text: '这篇笔记还没有关联的练习。' });
      return;
    }
    const now = new Date();
    const all = this.groups.flatMap(group => group.cards);
    const start = (cards, label) => {
      this.close();
      this.ui.startRound({ label, ids: cards.map(card => card.id) });
    };
    const isDue = card => dueTime(card, this.ui.engine.data.cards, now) <= +now;
    const begin = button(top, '复习这篇', () => start(all, noteTitle), true, 'arrow-right');
    begin.disabled = !all.some(isDue);
    for (const { pool, cards } of this.groups) {
      const section = body.createEl('section', { cls: 'pfr-note-review-group' });
      const header = section.createEl('header');
      header.createEl('h3', { text: pool?.title || (cards.length > 1 ? '同段挖空' : cardType(cards[0])) });
      if (pool) {
        header.createEl('small', { text: [sourceLabels[pool.kind], pool.locator].filter(Boolean).join(' · ') });
        button(header, '打开加工池', async () => { await this.ui.openPool(pool.id); this.close(); }, false, 'arrow-up-right');
      }
      if (this.groups.length > 1 && cards.some(isDue)) button(header, '复习这组', () => start(cards, pool?.title || '这组练习'));
      for (const card of cards) {
        const line = section.createDiv({ cls: 'pfr-note-review-card' });
        const info = line.createDiv();
        info.createEl('small', { text: cardType(card) });
        info.createEl('p', { text: cardLabel(card) });
        const status = this.ui.engine.data.cards[card.id] ? this.ui.engine.status(card) : null;
        if (status?.suspended) {
          const pending = this.ui.engine.followUps.some(entry => entry.linked && entry.id === card.id && !entry.dismissed);
          line.createEl('small', { text: pending ? '待核' : '已暂停' });
          if (pending) button(line, '查看待核', () => {
            this.close();
            this.ui.openResearch(this.file, card.id);
          }, false, 'bookmark');
          else {
            const resume = button(line, '恢复复习', async () => {
              resume.disabled = true;
              try {
                const { current } = await this.ui.cardForRating(card.id, card.hash, card.version);
                if (this.ui.engine.status(current).suspended) await this.ui.engine.suspend(current, false);
                this.ui.refreshDesk();
                this.contentEl.empty();
                this.onOpen();
              } finally { resume.disabled = false; }
            });
          }
        }
        else if (!status || status.changed || status.dueAt <= now) button(line, '练这一条', () => {
          this.close();
          if (card.version === 2) this.ui.openResearch(null, null, card.id);
          else this.ui.openFacts(card.id);
        }, false, 'arrow-right');
        else line.createEl('time', { text: '下次 ' + status.dueAt.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }),
          attr: { datetime: status.dueAt.toISOString() } });
      }
    }
  }
}

module.exports = { NoteReviewGroups };
