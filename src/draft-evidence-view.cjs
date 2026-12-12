// SPDX-License-Identifier: MPL-2.0
const { Modal, Notice, TFile } = require('obsidian');
const { isMacDesktop, isMobile, randomUUID } = require('./runtime.cjs');
const { sourceLabels, sourceMaterial, paragraphAt, uuid } = require('./research-record.cjs');
const { evidenceRoles, captureDraftSelection, locateDraftSelection, rankExcerpts,
  evidenceBlock, evidenceInsertion, readDraftEvidence } = require('./draft-evidence.cjs');
const { appliedFollowUps, followUpApplied, pendingPosition, withdrawEvidence } = require('./draft-overview.cjs');
const { openWander, wanderURL, vaultTarget, clipboardSource, clipboardURL, openClipboardEvidence,
  displayName, sourceKey } = require('./research-sources.cjs');
const { openSource, openDraftEvidenceFollowUp, pendingItems } = require('./research-ui.cjs');
const { parseCards } = require('./review-engine.cjs');
const { assistRoute, sameAssistRoute } = require('./cloud-review-assist.cjs');
const { webOrigin } = require('./review-pool.cjs');
const { button, iconLabel, noteLeaf, noteText } = require('./review-view.cjs');
const { DraftUsageIndex } = require('./draft-usage.cjs');

const lanes = { ...evidenceRoles, related: '相关摘录' };
const urlPart = value => encodeURIComponent(value).replace(/[()]/g, char => char === '(' ? '%28' : '%29');

function clipboardBlock(entry, id, evidence, vault, archivedFile) {
  const note = entry.id.toLowerCase();
  const url = archivedFile
    ? 'obsidian://pfr-excerpt?vault=' + urlPart(vault) + '&file=' + urlPart(archivedFile.path) + '&id=' + note
    : clipboardURL(entry, vault);
  return evidenceBlock({ version: 1, id: evidence, draft: id, note, quote: entry.text, title: entry.title,
    location: entry.locator, citekey: entry.citekey }, {
    evidence, draft: id, note, kind: 'pfr', url,
    clipboardApp: entry.clipboardApp, originURL: entry.originURL, capturedAt: entry.capturedAt
  });
}

function focusRange(editor, range) {
  const from = editor.offsetToPos(range.start), to = editor.offsetToPos(range.end);
  editor.setSelection(from, to);
  editor.scrollIntoView({ from, to }, true);
  if (!isMobile) editor.focus();
}

function evidenceHighlight(plugin) {
  if (isMobile || typeof plugin.registerEditorExtension !== 'function') return () => {};
  const { StateEffect, StateField } = require('@codemirror/state');
  const { Decoration, EditorView } = require('@codemirror/view');
  const flash = StateEffect.define();
  const mark = Decoration.mark({ class: 'pfr-evidence-return-mark' });
  const field = StateField.define({
    create: () => Decoration.none,
    update(current, transaction) {
      for (const effect of transaction.effects) {
        if (!effect.is(flash)) continue;
        const range = effect.value;
        return range ? Decoration.set([mark.range(range.from, range.to)]) : Decoration.none;
      }
      return current.map(transaction.changes);
    },
    provide: field => EditorView.decorations.from(field)
  });
  plugin.registerEditorExtension(field);
  const timers = new Map();
  plugin.register(() => { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); });
  return (editor, change) => {
    const view = editor.cm;
    const from = change.offset + change.inserted.search(/\S/);
    const visible = change.inserted.split(/<!-- pfr-draft-use:/, 1)[0].trimEnd();
    const to = change.offset + visible.length;
    if (!view?.state?.field?.(field, false) || from >= to || from < change.offset
        || view.state.doc.sliceString(change.offset, change.offset + change.inserted.length) !== change.inserted) return;
    clearTimeout(timers.get(view));
    view.dispatch({ effects: flash.of({ from, to }) });
    timers.set(view, setTimeout(() => {
      timers.delete(view);
      if (view.dom.isConnected && view.state.field(field, false)) view.dispatch({ effects: flash.of(null) });
    }, 2200));
  };
}

async function takeEvidence(id) {
  if (!isMacDesktop || !uuid.test(id)) throw Error('请回到 Mac 上核对漫读原文。');
  const { open, unlink } = require('fs/promises');
  const { constants } = require('fs');
  const { homedir } = require('os');
  const { join } = require('path');
  const path = join(homedir(), 'Library/Caches/local.wanderread.mac/draft-evidence', id + '.json');
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 512_000 || Date.now() - stat.mtimeMs > 600_000) throw Error();
    return JSON.parse(await file.readFile('utf8'));
  } catch (_) {
    throw Error('未收到这条核对后的摘录。可以重新核对后再带回。');
  } finally {
    if (file) {
      await file.close().catch(() => {});
      await unlink(path).catch(() => {});
    }
  }
}

function offerEvidenceCopy(message, block) {
  const body = document.createDocumentFragment();
  const content = document.createElement('div');
  content.className = 'pfr-evidence-recovery';
  const description = document.createElement('div');
  description.textContent = message;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = '复制已核证据';
  content.append(description, copy);
  body.append(content);
  const notice = new Notice(body, 0);
  copy.addEventListener('click', async event => {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(block);
      notice.hide();
      new Notice('已复制摘录与出处');
    } catch (_) { new Notice('复制失败，可以再试一次。'); }
  });
}

function showPassage(block, passage, quote) {
  if (!quote) {
    block.setText(passage.length > 430 ? passage.slice(0, 427) + '…' : passage);
    return;
  }
  const at = passage.indexOf(quote);
  const end = at + quote.length;
  const before = Math.max(0, at - Math.max(0, Math.min(110, 430 - quote.length)));
  const after = Math.min(passage.length, Math.max(end, before + 430));
  block.createSpan({ text: (before ? '…' : '') + passage.slice(before, at) });
  block.createEl('mark', { text: quote });
  block.createSpan({ text: passage.slice(end, after) + (after < passage.length ? '…' : '') });
}

class DraftEvidenceWorkflow {
  constructor(ui) {
    this.ui = ui;
    this.usages = new DraftUsageIndex(ui.plugin, () => ui.engine.pool);
  }

  start() {
    const { plugin } = this.ui;
    const report = error => new Notice(error.message);
    this.highlight = evidenceHighlight(plugin);
    plugin.addCommand({
      id: 'draft-evidence', name: '从稿件找回证据', icon: 'search',
      editorCheckCallback: (checking, editor, view) => {
        if (view.file?.extension !== 'md' || !editor.getSelection().trim()) return false;
        if (!checking) {
          try { this.open(editor, view.file); } catch (error) { report(error); }
        }
        return true;
      }
    });
    plugin.addCommand({
      id: 'return-to-evidence-draft', name: '回到刚才的稿句', icon: 'corner-up-left',
      checkCallback: checking => {
        if (!this.session) return false;
        if (!checking) this.resume(this.session.id).catch(report);
        return true;
      }
    });
    if (!isMobile) plugin.registerObsidianProtocolHandler('pfr-evidence-return', ({ id, evidence }) => this.resume(id, evidence).catch(report));
    this.usages.start();
    plugin.register?.(() => { this.dialog?.close(); this.session = null; });
  }

  menuItem(menu, editor, file) {
    let anchor;
    try { anchor = captureDraftSelection(editor); } catch (_) { return; }
    menu.addItem(item => item.setTitle('从稿件找回证据').setIcon('search').onClick(() => {
      try { this.open(editor, file, anchor); } catch (error) { new Notice(error.message); }
    }));
  }

  open(editor, file, anchor = captureDraftSelection(editor)) {
    const { workspace } = this.ui.plugin.app;
    const leaf = workspace.getLeavesOfType('markdown').find(candidate => candidate.view?.editor === editor);
    this.dialog?.close();
    const session = { id: randomUUID(), file, leaf, anchor };
    this.session = session;
    this.dialog = new DraftEvidenceModal(this, session);
    this.dialog.open();
  }

  async inspect(row, session) {
    if (session !== this.session) throw Error('已切换稿句，请重新打开证据。');
    const vault = await vaultTarget(this.ui.plugin.app.vault);
    if (session !== this.session) return;
    const evidence = randomUUID();
    session.inspection = { evidence, entry: row.entry, vault };
    const target = { id: session.id, vault, evidence };
    if (clipboardSource(row.entry)) await openClipboardEvidence(row.entry, target);
    else await openWander(row.entry, target);
  }

  async openExcerpt(row, session) {
    if (session !== this.session) return;
    await openSource(this.ui, sourceMaterial(row.entry, row.entry.file).source);
    if (session === this.session) this.dialog?.close();
  }

  async defer(row, session) {
    if (session !== this.session) return;
    const { file, anchor, leaf } = session;
    const text = await noteText(this.ui.plugin, file, leaf);
    if (session !== this.session) return;
    const range = locateDraftSelection(text, anchor);
    const paragraph = range && paragraphAt(text, range.start, range.end);
    if (!paragraph) throw Error('暂时找不到稿句。请回到稿件重新选中这一句。');
    const draft = { excerpt: anchor.claim, ...(paragraph.block ? { block: paragraph.block } : {}) };
    openDraftEvidenceFollowUp(this.ui, file, draft, sourceMaterial(row.entry, row.entry.file, row.passage), text);
  }

  followUpPosition(session, text) {
    const { followUp, file } = session;
    const cards = followUp.linked ? parseCards(text, file.path) : [];
    const current = pendingItems(this.ui.engine, cards).find(({ entry }) => entry.id === followUp.id)?.entry;
    if (!current || current.dismissed || current.file !== file.path || !current.material
        || sourceKey(current.material.source) !== sourceKey(followUp.material.source)) {
      throw Error('这条待核已有变动，请从证据总览重新打开。');
    }
    const { uses, rechecks } = readDraftEvidence(text);
    const range = pendingPosition(text, current, undefined, rechecks);
    if (!range) throw Error('暂时无法定位原段，请先核对稿件里的位置。');
    return { range, applied: followUpApplied(appliedFollowUps(uses), current) };
  }

  async followUpSession(followUp, file, leaf, close) {
    const session = { id: randomUUID(), file, leaf, followUp, close };
    await this.ui.engine.tail;
    this.followUpPosition(session, await noteText(this.ui.plugin, file, leaf));
    return session;
  }

  async inspectFollowUp(followUp, file, leaf, entry, overview) {
    const session = await this.followUpSession(followUp, file, leaf, overview.close);
    session.overviewOpen = overview.isOpen;
    this.dialog?.close();
    this.dialog = null;
    this.session = session;
    try { await this.inspect({ entry }, session); }
    catch (error) { if (this.session === session) this.session = null; throw error; }
  }

  async openRevisit(row, file, leaf, isOpen) {
    const vault = await vaultTarget(this.ui.plugin.app.vault);
    if (!isOpen()) return;
    const session = { id: randomUUID(), file, leaf, revisit: true };
    this.dialog?.close();
    this.dialog = null;
    this.session = session;
    try {
      await openWander({ kind: 'wanderread', item: row.item, id: row.note },
        { id: session.id, vault }, { revisit: true });
    } catch (error) {
      if (this.session === session) this.session = null;
      throw error;
    }
  }

  async carryFollowUp(followUp, file, leaf, entry, close, archivedFile) {
    const session = await this.followUpSession(followUp, file, leaf, close);
    const vault = await vaultTarget(this.ui.plugin.app.vault);
    const evidence = randomUUID();
    let block;
    if (!archivedFile && webOrigin(followUp.recheck?.originURL)) {
      block = followUp.recheck.block;
      const { uses } = readDraftEvidence(block, { details: true });
      const citation = uses[0];
      if (uses.length !== 1 || citation.quotationStart !== 0 || citation.footerEnd !== block.length
          || citation.item || citation.note !== followUp.material.source.id.toLowerCase()) {
        throw Error('保存的引文格式有变动，请在出处里重新核对。');
      }
    } else block = clipboardBlock(entry, session.id, evidence, vault, archivedFile);
    session.close();
    const editor = await this.openDraftEditor(session);
    await this.finishFollowUp(session, editor, block, evidence);
  }

  async openDraftEditor(session, current = () => true) {
    const { vault, workspace } = this.ui.plugin.app;
    const file = vault.getAbstractFileByPath(session.file.path);
    if (!(file instanceof TFile) || file !== session.file) throw Error('稿件已移除或替换，请在 Obsidian 中核对文件。');
    const leaf = noteLeaf(workspace, file, session.leaf) || workspace.getLeaf('tab');
    await workspace.revealLeaf(leaf);
    if (!current()) return null;
    if (leaf.view?.file !== file || !leaf.view.editor || leaf.view.getMode?.() === 'preview') {
      await leaf.openFile(file, { active: true, state: { mode: 'source' } });
    }
    if (!current()) return null;
    workspace.setActiveLeaf(leaf, { focus: !isMobile });
    if (leaf.view?.file !== file || !leaf.view.editor) throw Error('已打开稿件，请切换到编辑视图后重试。');
    return leaf.view.editor;
  }

  async withdrawFromDraft(file, leaf, selected, source, snapshot, current) {
    const editor = await this.openDraftEditor({ file, leaf }, current);
    if (!editor) return false;
    await this.ui.engine.tail;
    const stillOpen = () => {
      const { workspace, vault } = this.ui.plugin.app;
      return vault.getAbstractFileByPath(file.path) === file
        && workspace.getLeavesOfType('markdown').some(leaf => leaf.view?.file === file && leaf.view.editor === editor);
    };
    const check = () => {
      if (!stillOpen() || editor.getValue() !== snapshot) throw Error('稿件刚有改动，请重新打开证据总览。');
    };
    if (!current()) return false;
    check();
    const index = readDraftEvidence(snapshot, { details: true });
    const use = index.uses.find(row => row.id === selected.id && row.item === selected.item && row.note === selected.note);
    if (!use) throw Error('暂时找不到这条引文，请重新打开证据总览。');
    const path = file.path;
    const entries = pendingItems(this.ui.engine, parseCards(snapshot, path)).map(({ entry }) => entry);
    const change = withdrawEvidence(snapshot, index, use, path, entries, source);
    await this.ui.engine.saveWithdrawal(change.records);
    if (!current()) return false;
    check();
    if (file.path !== path) throw Error('稿件位置刚有改动，请重新打开证据总览。');
    editor.replaceRange(change.replacement, editor.offsetToPos(change.from), editor.offsetToPos(change.to));
    const updated = editor.getValue();
    if (updated === snapshot) throw Error('稿件暂不可编辑，请切换到编辑视图后重试。');
    this.usages.updateText(file, updated);
    this.ui.refreshDesk?.();
    return true;
  }

  async finishFollowUp(session, editor, block, evidence, current = () => true) {
    await this.ui.engine.tail;
    if (!current()) return;
    const { workspace, vault } = this.ui.plugin.app;
    if (vault.getAbstractFileByPath(session.file.path) !== session.file
        || !workspace.getLeavesOfType('markdown').some(leaf => leaf.view?.file === session.file && leaf.view.editor === editor)) {
      throw Error('稿件刚有变动，请从证据总览重新打开。');
    }
    const text = editor.getValue();
    const { range, applied } = this.followUpPosition(session, text);
    if (block && !applied) {
      const change = evidenceInsertion(text, range, block, evidence, session.followUp.id);
      if (!change) throw Error('原段已有改动，请从证据总览重新核对。');
      if (change.inserted) {
        editor.replaceRange(change.inserted, editor.offsetToPos(change.offset));
        this.highlight?.(editor, change);
        this.usages.updateText(session.file, editor.getValue());
      }
    }
    focusRange(editor, range);
    if (block) {
      this.ui.refreshDesk?.();
      new Notice(applied ? '这条证据已在稿件里。' : '已带回原段 · 转为已用');
    }
  }

  async resume(id, evidence) {
    const session = this.session;
    if (!uuid.test(id) || id !== session?.id) throw Error('这次查证已结束，可以重新选中要核对的原句。');
    if (this.returning) return;
    this.returning = true;
    let block;
    try {
      if (session.followUp && evidence == null && session.overviewOpen?.()) {
        this.session = null;
        return;
      }
      if (evidence != null) {
        const inspection = session.inspection;
        if (!uuid.test(evidence) || evidence !== inspection?.evidence) throw Error('这次核对已结束，请从稿件重新打开证据。');
        const { entry, vault } = inspection;
        if (clipboardSource(entry)) block = clipboardBlock(entry, id, evidence, vault);
        else {
          const packet = await takeEvidence(evidence);
          if (this.session !== session || session.inspection !== inspection) return;
          block = evidenceBlock(packet, {
            evidence, draft: id, item: entry.item.toLowerCase(), note: entry.id.toLowerCase(),
            url: wanderURL(entry), savedCitekey: entry.citekey
          });
        }
      }
      this.dialog?.close();
      session.close?.();
      const current = () => this.session === session;
      const editor = await this.openDraftEditor(session, current);
      if (!editor || !current()) return;
      if (session.followUp) {
        await this.finishFollowUp(session, editor, block, evidence, current);
        if (current()) this.session = null;
        return;
      }
      if (session.revisit) {
        this.session = null;
        return;
      }
      const text = editor.getValue();
      const range = locateDraftSelection(text, session.anchor, { requireContext: Boolean(block) });
      if (block) {
        const change = range && evidenceInsertion(text, range, block, evidence);
        if (change?.inserted) {
          editor.replaceRange(change.inserted, editor.offsetToPos(change.offset));
          this.highlight?.(editor, change);
          new Notice('已把证据插在原句下方 · ⌘Z 可撤销');
        } else if (change) new Notice('这条证据已在原句下方');
        else offerEvidenceCopy('已带回证据。请选一个合适的位置粘贴。', block);
      }
      if (range) focusRange(editor, range);
      else if (!block) new Notice('已回到稿件。原句有改动或出现多处相同位置，请重新选中。');
      this.session = null;
    } catch (error) {
      if (session.followUp && this.session === session) {
        this.session = null;
        throw error;
      }
      if (!block || this.session !== session) throw error;
      offerEvidenceCopy('暂时无法插到原稿，可以复制这段证据。', block);
      this.session = null;
    } finally { this.returning = false; }
  }
}

class DraftEvidenceModal extends Modal {
  constructor(workflow, session) {
    super(workflow.ui.plugin.app);
    this.workflow = workflow;
    this.session = session;
    this.role = 'all';
    this.rows = [];
    this.labels = new Map();
  }

  onOpen() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-evidence-modal');
    iconLabel(this.titleEl, 'search', '找回证据');
    this.contentEl.addClass('pfr-evidence');
    const head = this.contentEl.createDiv({ cls: 'pfr-evidence-head' });
    const draft = head.createDiv({ cls: 'pfr-evidence-draft' });
    iconLabel(draft.createEl('p', { cls: 'pfr-evidence-file' }), 'file-pen-line', this.session.file.basename || this.session.file.path);
    const claim = this.session.anchor.claim;
    draft.createEl('blockquote', { text: claim });

    const search = head.createEl('form', { cls: 'pfr-evidence-search', attr: { role: 'search' } });
    this.input = search.createEl('input', { type: 'search', attr: {
      'aria-label': '检索摘录', placeholder: '可换一组关键词，留空按原句查找'
    } });
    search.createEl('button', { text: '查找', attr: { type: 'submit' } });
    search.addEventListener('submit', event => {
      event.preventDefault();
      if (isMobile) this.input.blur();
      void this.search(this.input.value.trim());
    });
    const filters = head.createDiv({ cls: 'pfr-evidence-filters', attr: { role: 'group', 'aria-label': '证据关系' } });
    this.filters = new Map();
    for (const [kind, name] of Object.entries({ all: '全部', ...lanes })) {
      const control = button(filters, name, () => { this.role = kind; this.showRows(); });
      this.filters.set(kind, { control, name });
    }

    this.results = this.contentEl.createDiv({ cls: 'pfr-evidence-results', attr: { 'aria-label': '检索结果' } });
    const foot = this.contentEl.createDiv({ cls: 'pfr-evidence-foot' });
    this.status = foot.createDiv({ cls: 'pfr-evidence-status', attr: { role: 'status', 'aria-live': 'polite' } });
    const actions = foot.createDiv({ cls: 'pfr-research-actions' });
    this.cloudButton = button(actions, '云端分析', () => this.classifyCloud(), false, 'sparkles');
    this.cloudButton.hidden = true;
    button(actions, '继续改稿', () => this.workflow.resume(this.session.id), true, 'corner-up-left');
    return this.search('');
  }

  onClose() {
    this.searching?.abort();
    this.cloudRun?.abort();
    if (this.workflow.dialog === this) this.workflow.dialog = null;
  }

  async search(query) {
    this.searching?.abort();
    this.cloudRun?.abort();
    this.cloudRun = this.cloudChoice = null;
    this.cloudButton.hidden = true;
    const controller = this.searching = new AbortController();
    const { signal } = controller;
    const { anchor, file } = this.session;
    const { sources } = this.workflow.ui;
    this.rows = []; this.labels = new Map(); this.role = 'all';
    this.showRows('正在查找已有摘录…');
    this.status.setText('正在查找摘录');
    try {
      this.catalog ??= await sources.browse(file.path, { signal });
      if (signal.aborted) return;
      this.rows = rankExcerpts(this.catalog.entries, query || anchor.claim, this.session);
      const partial = this.catalog.unread ? ' · 部分笔记暂不可读' : '';
      this.showRows();
      if (!this.rows.length) {
        this.status.setText('可试试更具体的主题词' + partial);
        return;
      }
      const route = assistRoute(this.workflow.ui);
      if (route.mode === 'off') return this.status.setText('已显示相关摘录' + partial);
      if (route.mode === 'cloud') {
        if (!route.ready) return this.status.setText('已显示相关摘录 · 可在研习设置配置云端 API' + partial);
        this.cloudChoice = { route, partial };
        this.cloudButton.hidden = false;
        iconLabel(this.cloudButton, 'sparkles', '云端分析');
        this.status.setText(this.cloudCaption());
        return;
      }
      await this.classify(route, signal, partial);
    } catch (error) {
      if (signal.aborted) return;
      this.showRows('暂时读不到摘录，可以重试查找。');
      this.status.setText(error.message);
    }
  }

  cloudCaption() {
    const { route, partial } = this.cloudChoice;
    return '点击后将当前稿句和 ' + this.rows.length + ' 条摘录发送到 ' + route.name + '（' + route.host + '）' + partial;
  }

  async classifyCloud() {
    if (this.cloudRun) {
      this.cloudRun.abort();
      this.cloudRun = null;
      iconLabel(this.cloudButton, 'sparkles', '云端分析');
      this.status.setText(this.cloudCaption());
      return;
    }
    if (!this.cloudChoice) return;
    const { route, partial } = this.cloudChoice;
    const controller = this.cloudRun = new AbortController();
    iconLabel(this.cloudButton, 'square', '停止分析');
    try { await this.classify(route, controller.signal, partial); }
    finally {
      if (this.cloudRun === controller) {
        this.cloudRun = null;
        iconLabel(this.cloudButton, 'sparkles', '云端分析');
      }
    }
  }

  async classify(route, signal, partial) {
    const previous = this.modelJob;
    if (previous) await previous.catch(() => {});
    if (signal.aborted) return;
    if (!sameAssistRoute(route, assistRoute(this.workflow.ui))) {
      this.status.setText('AI 配置已更新，请重新查找摘录。');
      return;
    }
    const source = route.mode === 'cloud' ? route.name + ' ' : '本地模型';
    this.status.setText('已找到摘录 · ' + source + '正在判断关系' + partial);
    const job = this.modelJob = route.client.classifyEvidence(route.options, this.session.anchor.claim, this.rows, signal);
    try {
      const { labels } = await job;
      if (signal.aborted) return;
      this.labels = labels;
      this.showRows();
      this.status.setText((labels.size ? source + '初判 · 请核对出处' : '这批摘录里暂未找到可归类的证据') + partial);
    } catch (error) {
      if (!signal.aborted) this.status.setText('已显示相关摘录 · ' + error.message);
    } finally { if (this.modelJob === job) this.modelJob = null; }
  }

  showRows(message = '') {
    for (const [kind, { control, name }] of this.filters) {
      const count = kind === 'all' ? this.rows.length
        : this.rows.filter(row => (this.labels.get(row.key)?.role || 'related') === kind).length;
      control.setAttribute('aria-pressed', String(this.role === kind));
      control.setText(count ? name + ' ' + count : name);
      control.hidden = kind === 'related' && !count && this.role !== kind;
    }
    this.results.empty();
    if (!this.rows.length) {
      this.results.createEl('p', { cls: 'pfr-evidence-empty', text: message || '暂未找到相关摘录。' });
      return;
    }
    for (const [kind, label] of Object.entries(lanes)) {
      if (this.role !== 'all' && this.role !== kind) continue;
      const rows = this.rows.filter(row => (this.labels.get(row.key)?.role || 'related') === kind);
      if (!rows.length) {
        if (this.role === kind) this.results.createEl('p', { cls: 'pfr-evidence-empty', text: '这次查找暂未归入' + label + '。' });
        continue;
      }
      const section = this.results.createEl('section', { cls: 'pfr-evidence-section', attr: { 'data-kind': kind } });
      section.createEl('h3', { text: label });
      for (const row of rows) this.card(section, row);
    }
  }

  card(section, row) {
    const label = this.labels.get(row.key);
    const card = section.createEl('article', { cls: 'pfr-evidence-card' });
    card.createEl('h4', { text: row.title });
    const source = [sourceLabels[row.entry.kind], row.locator, row.entry.citekey && '@' + row.entry.citekey].filter(Boolean);
    card.createEl('p', { cls: 'pfr-evidence-origin', text: source.join(' · ') });
    showPassage(card.createEl('blockquote'), row.passage, label?.quote);
    const actions = card.createDiv({ cls: 'pfr-evidence-actions' });
    const url = webOrigin(row.entry.originURL);
    if (!isMacDesktop && url) {
      const link = actions.createEl('a', { cls: 'external-link', attr: { href: url, target: '_blank', rel: 'noopener noreferrer' } });
      iconLabel(link, 'arrow-up-right', '打开出处');
    }
    if (isMacDesktop && wanderURL(row.entry)) {
      button(actions, '核对原页', () => this.workflow.inspect(row, this.session), false, 'arrow-up-right');
    }
    if (isMacDesktop && clipboardSource(row.entry)) {
      button(actions, '核对出处', () => this.workflow.inspect(row, this.session), false, 'arrow-up-right');
    }
    button(actions, row.entry.note ? '回原笔记' : row.entry.poolId ? '在加工池查看' : '打开摘录笔记',
      () => this.workflow.openExcerpt(row, this.session), false, 'book-open');
    button(actions, '留待核', () => this.workflow.defer(row, this.session), false, 'bookmark');
  }
}

module.exports = { DraftEvidenceWorkflow };
