// SPDX-License-Identifier: MPL-2.0
const { Modal, Notice, MarkdownView, TFile, SuggestModal } = require('obsidian');
const { isMobile, randomUUID } = require('./runtime.cjs');
const { ReviewStorage } = require('./review-storage.cjs');
const { ReviewEngine, parseCards, distinctCards, cardBlock } = require('./review-engine.cjs');
const { validResearch, uuid, sourceLabels, recallFrame, sourcesInNote, sourceMaterial, markdownLines } = require('./research-record.cjs');
const { SourceCatalog, clipboardSource, openClipboardEvidence, openWander, vaultTarget, sourceKey, displayName } = require('./research-sources.cjs');
const { LocalReviewAssist } = require('./local-review-assist.cjs');
const { CloudReviewAssist } = require('./cloud-review-assist.cjs');
const { render, button, clean, iconLabel } = require('./review-view.cjs');
const { ResearchSession, createResearch, createFollowUp, openExcerptFollowUp, showResearchCard, noteLimit, authorPool, openSource, openNoteAt } = require('./research-ui.cjs');
const { ReviewDesk, deskType } = require('./review-desk.cjs');
const { clozeLine, clozeHints, validCloze, poolSource } = require('./review-pool.cjs');
const { createClozeFromNote } = require('./review-pool-view.cjs');
const { NoteReviewGroups } = require('./review-note-groups.cjs');
const { interval, presentRecall, recallEdit, clearReviewInput } = require('./review-recall.cjs');
const { clearReviewFeedback } = require('./review-feedback.cjs');
const { recallAuthorFields, showStudyHint } = require('./review-assist-view.cjs');
const { ReviewScopePicker } = require('./review-round-view.cjs');
const { DraftEvidenceWorkflow } = require('./draft-evidence-view.cjs');
const { captureTextSelection, locateDraftSelection, literalMarkdown } = require('./draft-evidence.cjs');
const noteArchiveFolder = '研习/笔记摘录';
const isMarkdown = file => file instanceof TFile && file.extension === 'md';
class ChooseExcerpt extends SuggestModal {
  constructor(ui, file, values) { super(ui.plugin.app); this.ui = ui; this.file = file; this.values = values; this.setPlaceholder('选择要制作问答卡的摘录'); }
  getSuggestions(query) { return this.values.filter(v => v.text.includes(query)); }
  renderSuggestion(value, el) { el.createEl('div', { text: value.text.slice(0, 160) }); }
  onChooseSuggestion(value) { new CreateCardModal(this.ui, this.file, value).open(); }
}
class CreateCardModal extends Modal {
  constructor(ui, file, excerpt) { super(ui.plugin.app); this.ui = ui; this.plugin = ui.plugin; this.file = file; this.excerpt = excerpt; }
  onOpen() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-compact-modal', 'pfr-short-modal');
    this.contentEl.addClass('pfr-research', 'pfr-author', 'pfr-compact-author');
    iconLabel(this.titleEl, 'message-circle', '制作短问答');
    const body = this.contentEl.createDiv({ cls: 'pfr-author-body' });
    const source = body.createEl('details', { cls: 'pfr-author-source' });
    const material = sourceMaterial(this.excerpt, this.file);
    iconLabel(source.createEl('summary'), 'quote', '查看' + sourceLabels[this.excerpt.kind] + '摘录');
    source.createEl('blockquote', { cls: 'pfr-author-quote', text: material.text });
    const { question, answer, frame, hint, cancel } = recallAuthorFields(body, this.ui, {
      text: material.text, onChange: () => sync() });
    this.cancelAssist = cancel;
    const actions = this.contentEl.createDiv({ cls: 'pfr-author-footer' }).createDiv({ cls: 'pfr-research-actions' });
    button(actions, '取消', () => this.close());
    let saving = false;
    const save = button(actions, '保存问答卡', async () => {
      if (save.disabled) return;
      const block = cardBlock({ question: question.value, answer: answer.value, frame: frame(), hint: hint.value,
        origin: material.source, excerptID: this.excerpt.kind === 'pfr' ? this.excerpt.id : null });
      saving = save.disabled = true;
      cancel();
      try {
        const before = await this.app.vault.read(this.file); clean(this.plugin, this.file, before);
        await this.app.vault.process(this.file, text => {
          clean(this.plugin, this.file, text);
          if (!sourcesInNote(text).some(source => sourceKey(source) === sourceKey(this.excerpt)))
            throw Error('原摘录已移动或删除，请重新选择。');
          if (!markdownLines(text).writable) throw Error('笔记里有未闭合的代码块、属性区或托管区。请先核对笔记。');
          return text + block;
        });
        const after = await this.app.vault.read(this.file);
        if (!after.includes(block.trim())) throw Error('保存后未找到问答卡，请检查笔记。');
        new Notice('短问答已保存，可在复习台或本篇笔记的复习组里练习。'); this.close();
      } finally { saving = false; sync(); }
    }, true);
    const sync = () => { save.disabled = saving || !question.value.trim() || !answer.value.trim(); };
    body.addEventListener('input', sync);
    sync();
    if (!isMobile) question.focus();
  }
  onClose() { this.cancelAssist?.(); }
}
class RecallPractice extends Modal {
  constructor(ui, target) {
    super(ui.plugin.app);
    Object.assign(this, { ui, target });
    this.busy = false;
  }
  async onOpen() {
    this.modalEl?.addClass('pfr-research-modal');
    this.contentEl.addClass('pfr-review');
    iconLabel(this.titleEl, 'book-open', '练这一条');
    try { await this.show(); }
    catch (error) { this.contentEl.createEl('p', { text: error.message }); }
  }
  async show(indexed) {
    clearReviewInput(this);
    this.contentEl.empty();
    if (isMobile) this.contentEl.scrollTop = 0;
    indexed ||= await this.ui.index(true);
    const card = indexed.cards.find(candidate => candidate.version === 1 && candidate.id === this.target);
    const run = async action => {
      if (this.busy) return;
      this.busy = true;
      try { await action(); } finally { this.busy = false; }
    };
    if (card && this.ui.engine.status(card).changed) return recallEdit(this.ui, this.contentEl, card, {
      run, refresh: next => this.show(next), skip: () => this.close()
    });
    if (!card || !this.ui.engine.due([card]).length) {
      const message = card ? '这条练习尚未到期。' : '暂时找不到这条练习。';
      this.contentEl.createEl('p', { text: message });
      button(this.contentEl, '关闭', () => this.close(), true); return;
    }
    if (recallFrame(card.frame)) iconLabel(this.titleEl, 'layers', '框架回忆');
    await presentRecall(this.ui, this.contentEl, card, {
      modal: this,
      run,
      advance: rated => {
        if (!rated) return this.close();
        clearReviewInput(this);
        this.contentEl.empty();
        this.contentEl.createEl('p', { text: '已保存作答，下一次复习已排好。' });
        button(this.contentEl, '完成', () => this.close(), true).focus();
      },
      lookup: async () => {
        const entry = this.ui.engine.data.pool?.[card.poolId];
        if (entry?.note) { await this.ui.openNoteExcerpt(entry); this.close(); }
        else if (card.poolId) { await this.ui.openPool(card.poolId); this.close(); }
        else await this.app.workspace.openLinkText(card.file, '', false);
      },
      setCancel: cancel => { this.cancelAssist = cancel; },
      end: () => this.close()
    });
  }
  onClose() { clearReviewInput(this); clearReviewFeedback(this); this.cancelAssist?.(); this.ui.refreshDesk(); }
}
class ReviewUI {
  constructor(plugin) {
    this.plugin = plugin;
    this.sources = new SourceCatalog(plugin.app.vault, () => this.engine?.pool || []);
    this.localAssist = new LocalReviewAssist();
    this.cloudAssist = new CloudReviewAssist(name => plugin.app.secretStorage?.getSecret(name));
    this.researchCards = new WeakMap();
    this.authorForms = new WeakMap();
    this.researchSession = null;
    this.sourceReturns = new Map();
  }
  openFacts(target) { new RecallPractice(this, target).open(); }
  authorPool(entry, batch) { return authorPool(this, entry, batch); }
  openArchivedSource(entry) {
    if (entry.note) return this.openNoteExcerpt(entry);
    const source = poolSource(entry);
    return openSource(this, { ...source, path: source.file.path }, { archived: true });
  }
  captureNoteExcerpt(editor, file) {
    const picked = captureTextSelection(editor, 48_000);
    if (!picked) throw Error('请选中要摘录的文字。一次最多 48,000 字。');
    const { claim: text, ...anchor } = picked;
    const noteText = editor.getValue();
    const operation = (this.noteCaptureTail || Promise.resolve()).then(async () => {
      const { app } = this.plugin, { vault } = app;
      const old = this.engine.pool.find(row => row.note?.path === file.path && row.text === text
        && locateDraftSelection(noteText, { ...row.note.anchor, claim: row.text })?.start === anchor.start);
      if (old) return old.id;
      if (file.path.length > 500) throw Error('原笔记路径太长，暂时无法关联。');
      for (const folder of ['研习', noteArchiveFolder]) {
        if (await vault.adapter.exists(folder)) continue;
        try { await vault.createFolder(folder); }
        catch (error) { if (!(await vault.adapter.exists(folder))) throw error; }
      }
      const id = randomUUID();
      const title = displayName(file);
      const name = title.replace(/[\\/:*?"<>|\[\]#^%\r\n]/g, '').trim().slice(0, 45) || '笔记';
      const archivePath = noteArchiveFolder + '/' + name + ' · 摘录 ' + id.slice(0, 8) + '.md';
      const link = app.fileManager.generateMarkdownLink(file, archivePath, undefined, '打开原笔记');
      const target = encodeURIComponent(await vaultTarget(vault)).replace(/[()]/g, char => char === '(' ? '%28' : '%29');
      const quote = literalMarkdown(text).replace(/\r\n?/g, '\n').split('\n').map(line => '> ' + line).join('\n');
      const body = `${link} · [在加工池中打开](obsidian://pfr-pool?vault=${target}&id=${id})\n\n${quote}\n`;
      const archive = await vault.create(archivePath, body);
      try {
        const row = { id, kind: 'obsidian', text, title: displayName(file), locator: '', citekey: '', comment: '', image: false,
          receivedAt: new Date().toISOString(), note: { path: file.path, archivePath: archive.path, anchor } };
        const { rejected } = await this.engine.importPool([row]);
        if (rejected[id]) throw Error(rejected[id]);
      } catch (error) {
        if (!error.uncertain && await vault.read(archive).catch(() => '') === body) await vault.delete(archive).catch(() => {});
        throw error;
      }
      return id;
    });
    this.noteCaptureTail = operation.catch(() => {});
    return operation.then(id => { this.refreshDesk(); new Notice('已入加工池，原笔记已关联。'); return id; });
  }
  noteExcerptFile(entry) {
    const { vault, metadataCache } = this.plugin.app;
    const stored = vault.getAbstractFileByPath(entry.note.path);
    if (isMarkdown(stored)) return stored;
    const link = entry.note && vault.getAbstractFileByPath(entry.note.archivePath);
    const cached = link && metadataCache?.getFileCache?.(link)?.links;
    // The native link can resolve a move done while the plugin was disabled.
    const destination = cached?.length === 1 && metadataCache.getFirstLinkpathDest(cached[0].link, link.path);
    return isMarkdown(destination) ? destination : null;
  }
  async openNoteExcerpt(entry) {
    entry = this.engine.data.pool?.[entry.id] || entry;
    if (!entry.note) throw Error('这条摘录已从加工池移除。');
    const file = this.noteExcerptFile(entry);
    if (!file) throw Error('找不到原笔记。加工池里仍有摘录。');
    await openNoteAt(this.plugin, file, text => locateDraftSelection(text, { ...entry.note.anchor, claim: entry.text }), { select: true });
  }
  researchFile() {
    const { workspace, vault } = this.plugin.app;
    const active = workspace.getActiveFile();
    if (isMarkdown(active)) this.lastResearchFile = active;
    const previous = this.lastResearchFile;
    return previous && isMarkdown(vault.getAbstractFileByPath(previous.path)) ? previous : null;
  }
  researchContext(file) {
    const view = this.plugin.app.workspace.getLeavesOfType('markdown')
      .find(leaf => leaf.view?.file?.path === file.path && leaf.view.getMode?.() !== 'preview')?.view;
    return { file, editor: view?.editor };
  }
  openPool(id = null, state) { return this.openDesk(id, state); }
  openDesk(poolId, poolState) {
    if (this.deskOpening) return this.deskOpening.then(() => this.openDesk(poolId, poolState));
    const workspace = this.plugin.app.workspace;
    const file = this.researchFile();
    this.deskOpening = Promise.resolve().then(async () => {
      let leaf = workspace.getLeavesOfType(deskType)[0];
      if (!leaf) {
        leaf = workspace.getLeaf('tab');
        await leaf.setViewState({ type: deskType, active: true });
      }
      await workspace.revealLeaf(leaf);
      workspace.setActiveLeaf(leaf, { focus: true });
      if (leaf.view instanceof ReviewDesk) {
        if (poolId !== undefined) leaf.view.showPool(poolId, poolState);
        else await leaf.view.showDesk(file);
      }
    }).finally(() => { this.deskOpening = null; });
    return this.deskOpening;
  }
  async openReturnableSource(source, from, resume) {
    const vault = this.plugin.app.vault;
    const origin = { id: randomUUID(), from, vault: await vaultTarget(vault) };
    if (this.sourceReturns.size >= 16) this.sourceReturns.delete(this.sourceReturns.keys().next().value);
    this.sourceReturns.set(origin.id, resume);
    try {
      if (source.kind === 'wanderread') await openWander(source, null, { origin });
      else if (clipboardSource(source)) await openClipboardEvidence(source, { ...origin, evidence: randomUUID() });
      else throw Error('可在 Obsidian 里继续查看这条摘录。');
    } catch (error) {
      this.sourceReturns.delete(origin.id);
      throw error;
    }
  }
  async returnFromSource(id) {
    const resume = this.sourceReturns.get(id);
    if (!resume) throw Error('已回到 Obsidian。可从研习打开加工池或继续本轮复习。');
    this.sourceReturns.delete(id);
    await resume();
  }
  refreshDesk() {
    this.noteGroups?.refresh();
    for (const leaf of this.plugin.app.workspace.getLeavesOfType(deskType)) {
      if (leaf.view instanceof ReviewDesk) leaf.view.refresh();
    }
  }
  chooseRound() {
    if (this.scopePicker) return;
    this.scopePicker = new ReviewScopePicker(this);
    this.scopePicker.open();
  }
  startRound(scope) {
    if (this.researchSession) {
      if (!scope && this.researchSession.pausedAt !== null) this.researchSession.open();
      else if (scope) new Notice('先从复习台继续或结束手上的一轮。');
      return;
    }
    this.researchSession = new ResearchSession(this, null, null, null, scope || { label: '全部到期' });
    this.researchSession.open();
  }
  openResearch(file = this.researchFile(), pending = null, target = null) {
    if (this.researchSession) {
      if (target) { new Notice('这一条已保存。可以先接着刚才的科研复习，再回来试做。'); return; }
      if (pending !== null) this.researchSession.pendingRequest = pending;
      if (this.researchSession.pausedAt !== null) this.researchSession.open();
      return;
    }
    this.researchSession = new ResearchSession(this, file, pending, target);
    this.researchSession.open();
  }
  async init() {
    const plugin = this.plugin, { vault } = plugin.app;
    this.engine = await new ReviewEngine(new ReviewStorage(vault, plugin.manifest.id)).init();
    if (plugin.registerEvent && vault.on) {
      for (const event of ['modify', 'delete']) {
        plugin.registerEvent(vault.on(event, file => {
          this.researchCards.delete(file);
          if (this.engine.followUps.some(entry => entry.material && entry.file === file.path)) this.refreshDesk();
        }));
      }
      plugin.registerEvent(vault.on('rename', (file, previous) => {
        this.researchCards.delete(file);
        this.engine.moveFollowUps(previous, file.path).then(changed => { if (changed) this.refreshDesk(); }).catch(error => new Notice(error.message));
      }));
    }
    this.noteGroups = new NoteReviewGroups(this);
    this.noteGroups.start();
    this.draftEvidence = new DraftEvidenceWorkflow(this);
    this.draftEvidence.start();
    const { workspace } = plugin.app;
    const report = error => new Notice(error.message);
    const commandIcons = { 'open-draft-overview': 'list-tree', 'open-note-review-groups': 'layers',
      'create-recall-card': 'message-circle', 'create-research-review': 'book-open', 'create-research-followup': 'bookmark' };
    const noteCommand = (id, name, run) => plugin.addCommand({ id, name, icon: commandIcons[id], checkCallback: checking => {
      const view = workspace.getActiveViewOfType(MarkdownView);
      if (!isMarkdown(view?.file) || view.file.stat?.size > noteLimit) return false;
      if (!checking) run(view).catch(report);
      return true;
    } });
    noteCommand('open-draft-overview', '打开证据总览', view => this.noteGroups.openOverview(view));
    noteCommand('open-note-review-groups', '打开笔记复习组', view => this.noteGroups.open(view.file));
    noteCommand('create-recall-card', '从笔记摘录制作短问答', view => this.create(view));
    noteCommand('create-research-review', '制作科研判断', view => createResearch(this, { file: view.file }));
    noteCommand('create-research-followup', '留个待核问题', view => createFollowUp(this, { file: view.file }));
    const capture = async (editor, file) => {
      try { await this.captureNoteExcerpt(editor, file); } catch (error) { report(error); }
    };
    plugin.addCommand({ id: 'capture-note-excerpt', icon: 'inbox', name: '摘录到加工池', editorCheckCallback: (checking, editor, view) => {
      if (!isMarkdown(view?.file) || !editor.getSelection().trim() || view.file.path.startsWith(noteArchiveFolder + '/')) return false;
      if (!checking) capture(editor, view.file);
      return true;
    } });
    const makeCloze = context => {
      try {
        if (!context) {
          const desk = plugin.app.workspace.getActiveViewOfType(ReviewDesk);
          if (desk?.poolPane?.openCloze()) return;
        }
        createClozeFromNote(this, context);
      }
      catch (error) { new Notice(error.message); }
    };
    plugin.addCommand({ id: 'create-cloze-card', icon: 'scissors', name: '制作挖空卡', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'K' }], checkCallback: checking => {
      const entry = workspace.getActiveViewOfType(ReviewDesk)?.poolPane?.currentEntry;
      const view = workspace.getActiveViewOfType(MarkdownView);
      if (!(entry?.text && !entry.trashedAt) && !(isMarkdown(view?.file) && view.editor && view.getMode?.() !== 'preview')) return false;
      if (!checking) makeCloze();
      return true;
    } });
    plugin.addCommand({ id: 'start-review', name: '开始复习', icon: 'play', callback: () => this.startRound() });
    if (plugin.registerView) {
      plugin.registerView(deskType, leaf => new ReviewDesk(leaf, this));
      const openDesk = () => this.openDesk().catch(error => new Notice(error.message));
      const openPool = () => this.openPool().catch(error => new Notice(error.message));
      plugin.addCommand({ id: 'open-review-desk', name: '打开复习台', icon: 'book-open', callback: openDesk });
      plugin.addCommand({ id: 'open-review-pool', name: '打开加工池', icon: 'inbox', callback: openPool });
      plugin.addRibbonIcon('book-open', '研习 · 打开复习台', openDesk);
      plugin.addRibbonIcon('inbox', '研习 · 打开加工池', openPool);
      plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', leaf => {
        if (leaf?.view instanceof ReviewDesk && !this.deskOpening) leaf.view.refresh();
        else if (isMarkdown(leaf?.view?.file)) this.lastResearchFile = leaf.view.file;
      }));
    }
    if (plugin.registerEvent) plugin.registerEvent(plugin.app.workspace.on('editor-menu', (menu, editor, view) => {
      if (!isMarkdown(view.file) || !editor.getSelection().trim()) return;
      if (!view.file.path.startsWith(noteArchiveFolder + '/')) menu.addItem(item => item.setTitle('摘录到加工池').setIcon('inbox')
        .onClick(() => capture(editor, view.file)));
      this.draftEvidence.menuItem(menu, editor, view.file);
      menu.addItem(item => item.setTitle('制作科研判断').setIcon('book-open')
        .onClick(() => createResearch(this, { editor, file: view.file }).catch(error => new Notice(error.message))));
      menu.addItem(item => item.setTitle('留个待核问题').setIcon('bookmark')
        .onClick(() => createFollowUp(this, { editor, file: view.file }).catch(error => new Notice(error.message))));
      menu.addItem(item => item.setTitle('制作挖空卡').setIcon('scissors').onClick(() => makeCloze({ editor, file: view.file })));
    }));
    plugin.registerObsidianProtocolHandler('pfr-review', params => (async () => {
      const path = await this.resolveFile(params);
      const file = path && plugin.app.vault.getAbstractFileByPath(path);
      if (!isMarkdown(file)) throw Error('没有找到这条摘录所在笔记，请在 Obsidian 中打开目标笔记。');
      const groups = await this.noteGroups.groups(file);
      const ids = groups.flatMap(group => group.cards.map(card => card.id));
      if (!ids.length) throw Error('这篇笔记还没有关联的练习。');
      this.startRound({ label: displayName(file), ids });
    })().catch(e => new Notice(e.message)));
    plugin.registerObsidianProtocolHandler('pfr-excerpt', params => (async () => {
      const path = await this.resolveFile(params); if (!path) throw Error('没有找到原摘录笔记');
      const file = plugin.app.vault.getAbstractFileByPath(path); await plugin.app.workspace.getLeaf(false).openFile(file);
      const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
      const text = await plugin.app.vault.read(file), offset = text.indexOf(`<!-- pfr:${params.id}:start -->`);
      if (view?.editor && offset >= 0) { const pos = view.editor.offsetToPos(offset); view.editor.setCursor(pos); view.editor.scrollIntoView({ from: pos, to: pos }, true); }
    })().catch(e => new Notice(e.message)));
    if (!isMobile) plugin.registerObsidianProtocolHandler('pfr-intake', params => this.openIntake(params).catch(error => new Notice(error.message)));
    if (!isMobile) plugin.registerObsidianProtocolHandler('pfr-source-return', ({ id }) =>
      this.returnFromSource(id).catch(error => new Notice(error.message)));
    plugin.registerObsidianProtocolHandler('pfr-pool', ({ id }) => (async () => {
      if (id && !uuid.test(id)) throw Error('加工池链接里的摘录编号无效。');
      await plugin.receivePool();
      await this.openPool(id || null);
    })().catch(error => new Notice(error.message)));
    plugin.registerMarkdownCodeBlockProcessor('pfr-card', async (source, el, ctx) => {
      let card; try { card = JSON.parse(source); } catch (_) { el.setText('问答卡 JSON 格式错误，请切换源码修正。'); return; }
      if (card?.version === 2) {
        if (validResearch(card)) showResearchCard(this, card, el, ctx.sourcePath);
        else el.setText('这条科研判断的格式不完整，请切换源码核对。');
        return;
      }
      el.addClass('pfr-card-preview');
      const question = el.createDiv({ cls: 'pfr-question' });
      if (card.kind === 'cloze' && validCloze(card.cloze)) {
        question.addClass('pfr-cloze-line');
        clozeLine(question, card.cloze);
        showStudyHint(el, clozeHints(card.cloze));
      }
      else await render(plugin, card.question || '未填写问题', question, ctx.sourcePath);
      const answer = el.createDiv(); answer.hidden = true;
      button(el, '查看答案（不计入复习）', async () => { if (answer.childNodes.length === 0) await render(plugin, card.answer || '', answer, ctx.sourcePath); answer.hidden = !answer.hidden; });
    });
    return this;
  }
  async openIntake({ kind, file, id, item, receive }) {
    if (this.intakeOpen) return;
    if (!this.plugin.validPath(file) || !uuid.test(id) || (kind !== 'pfr' && (kind !== 'wanderread' || !uuid.test(item)))) {
      throw Error('这个入口缺少有效的摘录出处。');
    }
    const { vault } = this.plugin.app;
    this.intakeOpen = true;
    try {
      if (kind === 'pfr' && receive === '1') await this.plugin.receiveForIntake(id, file);
      // A direct export can arrive one filesystem notification before Obsidian indexes its new note.
      if (kind === 'wanderread' && !vault.getAbstractFileByPath(file) && await vault.adapter.exists(file)) {
        for (let i = 0; i < 12 && !vault.getAbstractFileByPath(file); i++) await new Promise(resolve => setTimeout(resolve, 100));
      }
      const { entry, issue } = await this.sources.resolve({ kind, path: file, id, item });
      if (!entry) throw Error(issue);
      openExcerptFollowUp(this, entry, () => { this.intakeOpen = false; });
    } catch (error) {
      this.intakeOpen = false;
      throw error;
    }
  }
  async index(research = false) {
    const { cards, unread } = await this.scanCards(research);
    return { ...await this.engine.synchronize(cards), unread };
  }
  async reviewCatalog() {
    const { cards, unread } = await this.scanCards(true);
    return { ...distinctCards(cards), unread };
  }
  async scanCards(research) {
    const { vault } = this.plugin.app;
    const files = vault.getMarkdownFiles().filter(file => !(file.stat?.size > noteLimit));
    const cards = [...this.engine.poolCards];
    let unread = 0;
    const batchSize = isMobile ? 3 : 12;
    for (let start = 0; start < files.length; start += batchSize) {
      const group = files.slice(start, start + batchSize);
      if (research) {
        const batch = await Promise.allSettled(group.map(file => this.readResearchCards(file)));
        for (const result of batch) {
          if (result.status === 'fulfilled') cards.push(...result.value);
          else unread++;
        }
        continue;
      }
      const batch = await Promise.all(group.map(async file => {
        const text = await vault.read(file);
        if (!text.includes('pfr-card')) return [];
        clean(this.plugin, file, text);
        return parseCards(text, file.path);
      }));
      for (const entries of batch) cards.push(...entries);
    }
    return { cards, unread };
  }
  async readResearchCards(file) {
    const { path, stat } = file;
    const { mtime, size } = stat || {};
    const cached = this.researchCards.get(file);
    if (cached && cached.path === path && cached.mtime === mtime && cached.size === size) return cached.parsed;
    const parsed = this.plugin.app.vault.cachedRead(file).then(text => text.includes('pfr-card') ? parseCards(text, path) : []);
    if (!Number.isFinite(mtime)) return parsed;
    const entry = { path, mtime, size, parsed };
    this.researchCards.set(file, entry);
    try { return await parsed; }
    catch (error) {
      if (this.researchCards.get(file) === entry) this.researchCards.delete(file);
      throw error;
    }
  }
  async cardForRating(id, hash, version) {
    const indexed = await this.index(true);
    const card = indexed.cards.find(value => value.id === id && value.hash === hash && value.version === version);
    if (!card) throw Error(indexed.unread ? '暂时找不到这条判断。请确认笔记已同步，再重新打开复习。' : '笔记中的练习已改动或删除，请重新开始。');
    if (card.poolId && this.engine.data.poolCards?.[card.id]?.poolId === card.poolId) return { indexed, current: card };
    const { vault } = this.plugin.app;
    const file = vault.getAbstractFileByPath(card.file);
    if (!(file instanceof TFile)) throw Error('找不到练习所在笔记。');
    const text = await vault.read(file);
    clean(this.plugin, file, text);
    const current = parseCards(text, file.path).filter(value => value.id === id);
    if (current.length !== 1 || current[0].hash !== hash) throw Error('笔记中的练习已改动，请重新开始。');
    return { indexed, current: current[0] };
  }
  async create(view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView)) {
    const file = view?.file || this.plugin.app.workspace.getActiveFile();
    if (!isMarkdown(file) || file.stat?.size > noteLimit) throw Error('请先打开包含摘录的 Markdown 笔记。');
    const text = await this.plugin.app.vault.read(file); clean(this.plugin, file, text);
    const values = sourcesInNote(text);
    if (!values.length) throw Error('当前笔记没有识别到漫读或研贴摘录。也可从加工池制作短问答。');
    const editor = view?.getMode?.() !== 'preview' && view?.editor;
    const offset = editor ? editor.posToOffset(editor.getCursor()) : -1;
    const current = values.find(v => offset >= v.start && offset <= v.end);
    if (current || values.length === 1) new CreateCardModal(this, file, current || values[0]).open(); else new ChooseExcerpt(this, file, values).open();
  }
  async resolveFile(params) {
    if (params.file && this.plugin.validPath(params.file) && this.plugin.app.vault.getAbstractFileByPath(params.file) instanceof TFile) {
      const file = this.plugin.app.vault.getAbstractFileByPath(params.file);
      if (!params.id || (await this.plugin.app.vault.read(file)).includes(`<!-- pfr:${params.id}:start -->`)) return params.file;
    }
    if (!/^[a-f0-9-]{36}$/i.test(params.id || '')) return null;
    for (const file of this.plugin.app.vault.getMarkdownFiles()) if (file.stat?.size <= 2000000 && (await this.plugin.app.vault.cachedRead(file)).includes(`<!-- pfr:${params.id}:start -->`)) return file.path;
    return null;
  }
}
module.exports = { ReviewUI, interval };
