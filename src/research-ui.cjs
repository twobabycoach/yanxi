// SPDX-License-Identifier: MPL-2.0
const { Modal, Notice, SuggestModal, MarkdownView, TFile } = require('obsidian');
const { isMobile, isMacDesktop, usesCommandKey, randomUUID } = require('./runtime.cjs');
const { parseCards } = require('./review-engine.cjs');
const { decisions, sourceLabels, reviewScopes, reviewLengths, researchOptions, markdownLines, sourcesInNote, sourceMaterial, researchBlock, researchHash,
  draftCapture, anchorDraft, findDraft, draftAnnotation, annotateDraft,
  followUpTimes, localDay, followUpReady, validFollowUp, studyHint, researchBasis } = require('./research-record.cjs');
const { button, clean, iconLabel, noteLeaf, noteText, registerModalShortcut } = require('./review-view.cjs');
const { readDraftEvidence } = require('./draft-evidence.cjs');
const { appliedFollowUps, followUpOutstanding, pendingPosition } = require('./draft-overview.cjs');
const { questionField, hintField, showStudyHint, reviewAnswerField, answerComparison } = require('./review-assist-view.cjs');
const { noteLimit, displayName, sourceKey, wanderURL, openWander, clipboardSource } = require('./research-sources.cjs');
const { poolHost, poolSource } = require('./review-pool.cjs');
const { studyRows, scopeRows, dueTime, dueRows, pickInterleaved } = require('./review-round.cjs');
const { presentRecall, recallEdit, ratingButtons, makeReviewTool, clearReviewInput, setReviewInput,
  startReviewInput, stopReviewInput } = require('./review-recall.cjs');
const { saveWithReviewFeedback, clearReviewFeedback } = require('./review-feedback.cjs');
const { openCardShare } = require('./review-share-view.cjs');

function field(parent, label, tag, attributes = {}) {
  const wrapper = parent.createEl('label', { cls: 'pfr-field' });
  wrapper.createEl('span', { text: label });
  return wrapper.createEl(tag, { attr: attributes, ...(tag === 'select' ? { cls: 'dropdown' } : {}) });
}

function addOption(select, value, text) {
  select.createEl('option', { text, attr: { value } });
}

class ChooseSource extends SuggestModal {
  constructor(plugin, sources, onSelect) {
    super(plugin.app);
    this.sources = sources;
    this.onSelect = onSelect;
    this.setPlaceholder('搜索摘录正文或笔记名');
    this.emptyStateText = '找不到这条摘录，可以换个关键词。';
  }
  getSuggestions(query) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return this.sources.filter(entry => {
      const content = (entry.text + ' ' + (entry.file ? displayName(entry.file) : '') + ' ' + (entry.file?.path || '') + ' ' + sourceLabels[entry.kind]).toLowerCase();
      return words.every(word => content.includes(word));
    }).slice(0, 80);
  }
  renderSuggestion(entry, el) {
    el.addClass('pfr-finder-result');
    el.createEl('small', { cls: 'pfr-context', text: sourceLabels[entry.kind] + (entry.file ? ' · ' + displayName(entry.file) : '') });
    el.createEl('div', { text: fragment(entry.text).replace(/\s+/g, ' ').slice(0, 160) });
  }
  onChooseSuggestion(entry) { this.onSelect(entry); }
}
const fragment = text => text.replace(/^> ?/gm, '');
const judgmentText = card => [decisions[card.answer.decision], card.answer.reason].filter(Boolean).join('。');

function followUpForCard(card) {
  const basis = researchBasis(card);
  const material = basis?.source ? basis : card.materials.find(value => value.source);
  return {
    id: card.id, linked: true, file: card.file, claim: card.claim,
    question: card.answer.followUp || '', when: 'manual',
    ...(card.draft ? { draft: card.draft } : {}), ...(material ? { material } : {}), ...(card.poolId ? { poolId: card.poolId } : {})
  };
}

function pendingItems(engine, cards) {
  const suspended = cards.filter(card => card.version === 2 && engine.data.cards[card.id]?.suspended);
  const saved = engine.followUps;
  const planned = new Set(saved.map(entry => entry.id));
  const byId = new Map(suspended.map(card => [card.id, card]));
  return [...saved.map(entry => ({ entry, card: entry.linked ? byId.get(entry.id) : null })),
    ...suspended.filter(card => !planned.has(card.id)).map(card => ({ entry: followUpForCard(card), card }))];
}

async function activeFollowUps(ui, cards) {
  const pending = pendingItems(ui.engine, cards).filter(({ entry }) => !entry.dismissed);
  const paths = [...new Set(pending.filter(({ entry }) => entry.material).map(({ entry }) => entry.file))];
  const states = new Map();
  const batchSize = isMobile ? 3 : 12;
  for (let start = 0; start < paths.length; start += batchSize) {
    await Promise.allSettled(paths.slice(start, start + batchSize).map(async path => {
      const file = ui.plugin.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.stat?.size > noteLimit) return;
      const text = await noteText(ui.plugin, file);
      const { uses, rechecks } = readDraftEvidence(text);
      states.set(path, { completed: appliedFollowUps(uses), rechecks });
    }));
  }
  return pending.filter(({ entry }) => {
    const state = states.get(entry.file);
    return state ? followUpOutstanding(state.completed, state.rechecks, entry) : !entry.recheck;
  });
}

function relatedResearchCard(card, path, keys) {
  return Boolean(card && path && (card.file === path || card.materials.some(material => material.source && keys?.has(sourceKey(material.source)))));
}

function relatedPending({ entry, card }, path, keys) {
  return Boolean(path && (entry.file === path || (entry.material && keys?.has(sourceKey(entry.material.source)))
    || relatedResearchCard(card, path, keys)));
}

function followUpTitle(entry) {
  const quote = entry.material ? fragment(entry.material.text).replace(/\s+/g, ' ').trim() : '';
  return entry.question || entry.claim || (quote.length > 96 ? quote.slice(0, 96) + '…' : quote);
}

class FollowUpEditor extends Modal {
  constructor(ui, entry, { file, onSaved, onClosed, existing } = {}) {
    super(ui.plugin.app);
    this.ui = ui;
    this.entry = entry;
    this.file = file;
    this.onSaved = onSaved;
    this.onClosed = onClosed;
    this.existing = existing;
  }
  onOpen() {
    const entry = this.entry;
    const revision = entry.linked ? this.ui.engine.data.cards[entry.id]?.revision : undefined;
    this.modalEl?.addClass('pfr-research-modal');
    this.contentEl.addClass('pfr-research', 'pfr-followup');
    const title = this.existing || entry.linked || entry.question ? '安排回看' : entry.material ? '留待核' : '留个待核问题';
    iconLabel(this.titleEl, 'bookmark', title);
    const context = this.contentEl.createDiv({ cls: 'pfr-followup-context' });
    const name = displayName(this.file || { path: entry.file });
    iconLabel(context.createEl('p', { cls: 'pfr-context pfr-note-name' }), 'file-text', name);
    if (entry.claim) context.createEl('blockquote', { cls: 'pfr-claim', text: entry.claim });
    if (entry.material) {
      context.createEl('blockquote', { cls: 'pfr-followup-excerpt', text: fragment(entry.material.text) });
    }
    const { input: question, cancel } = questionField(this.contentEl, this.ui, {
      label: '待核问题', value: entry.question, rows: '2',
      placeholder: entry.linked || entry.material ? '想核对的地方，可留空' : '写一句你下次想核对的问题',
      readContext: () => ({ claim: entry.claim, materials: [entry.material?.text], paragraph: entry.draft?.excerpt })
    });
    this.cancelAssist = cancel;
    const timing = this.contentEl.createDiv({ cls: 'pfr-followup-time' });
    const when = field(timing, '什么时候回来', 'select');
    for (const [value, label] of Object.entries(followUpTimes)) addOption(when, value, label);
    when.value = entry.when;
    const dateWrap = timing.createDiv();
    const date = field(dateWrap, '回看日期', 'input', { type: 'date' });
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    date.value = entry.day || localDay(tomorrow);
    const updateTiming = () => { dateWrap.hidden = when.value !== 'date'; };
    when.addEventListener('change', updateTiming); updateTiming();
    const status = this.contentEl.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
    const actions = this.contentEl.createDiv({ cls: 'pfr-research-actions pfr-submit' });
    button(actions, '取消', () => this.close());
    const save = button(actions, '保存待核', async () => {
      const updated = { ...entry, file: this.file?.path || entry.file, question: question.value.trim(), when: when.value };
      delete updated.dismissed;
      if (when.value === 'date') updated.day = date.value;
      else delete updated.day;
      if (!updated.linked && !updated.material && !updated.question) { status.textContent = '留一句想核对的问题就好。'; question.focus(); return; }
      if (!validFollowUp(updated)) { status.textContent = '请选一个有效的回看日期。'; date.focus(); return; }
      save.disabled = true;
      try {
        await this.ui.engine.saveFollowUp(updated, revision);
      } catch (error) { status.textContent = error.message; return; }
      finally { save.disabled = false; }
      this.close();
      new Notice('已保存待核。');
      this.ui.refreshDesk?.();
      await this.onSaved?.();
    }, true);
    if (!isMobile) question.focus();
  }
  onClose() { this.cancelAssist?.(); this.onClosed?.(); }
}

class ResearchAuthor extends Modal {
  constructor(ui, file, { source, draft, record, raw, pool, revise, batch } = {}) {
    super(ui.plugin.app);
    this.ui = ui;
    this.file = file;
    this.source = source;
    this.draft = draft;
    this.record = record;
    this.raw = raw;
    this.pool = pool;
    this.revise = revise;
    this.batch = batch;
    this.id = record?.id || randomUUID();
    this.formKey = authorKey({ record, pool });
    this.created = record?.created || new Date().toISOString();
    this.materials = (record?.materials || [source || { text: '' }]).map(value => ({ ...value }));
    registerModalShortcut(this, ['Mod'], 'Enter', () => this.saveButton?.click());
  }
  onOpen() {
    this.closed = false;
    if (this.claim) {
      this.pauseNotice?.hide?.();
      this.pauseNotice = null;
      this.draftStatus.textContent = '已接回刚才填写的内容。';
      this.updateDraftControls();
      if (!isMobile) (this.lastField || this.claim).focus();
      return;
    }
    this.build();
  }
  changeBatchEntry(entry) {
    this.cancelAssist?.();
    this.pool = entry;
    this.source = poolEvidence(entry);
    this.materials = [{ ...this.source }];
    this.id = randomUUID();
    this.created = new Date().toISOString();
    this.claim = this.lastField = null;
    this.contentEl.empty();
    if (!this.closed) this.build();
  }
  build() {
    this.modalEl?.addClass('pfr-research-modal', 'pfr-author-modal');
    this.contentEl.addClass('pfr-research', 'pfr-author');
    if (this.revise) this.contentEl.addClass('pfr-revise');
    else {
      this.modalEl?.addClass('pfr-compact-modal');
      this.contentEl.addClass('pfr-compact-author');
    }
    if (this.batch) this.modalEl?.addClass('pfr-batch-author');
    const content = this.contentEl.createDiv({ cls: 'pfr-author-body' });
    iconLabel(this.titleEl, 'file-pen-line', this.revise ? '调整这道练习' : this.record ? '修改科研判断' : '制作科研判断');
    this.batch?.progress(content);
    const context = this.pool ? [sourceLabels[this.pool.kind], this.pool.locator, this.pool.title || '加工池'].filter(Boolean).join(' · ')
      : this.draft ? '稿件 · ' + displayName(this.file)
      : this.source?.source ? sourceLabels[this.source.source.kind] + '摘录 · ' + displayName(this.file) : displayName(this.file);
    iconLabel(content.createEl('p', { cls: 'pfr-context pfr-author-context pfr-note-name', attr: { title: context } }), 'file-text', context);
    content.createEl('p', { cls: 'pfr-context pfr-author-purpose', text: '练习用证据做写作判断。先想材料能支持到哪里，再留下你自己的说法。' });
    const materialText = () => this.materials.map(material => material.input?.value ?? material.text);
    const question = questionField(content, this.ui, {
      label: '要判断的问题或原句', rows: '2', limit: 2000, purpose: 'review', watch: content,
      placeholder: '这段材料支持这个说法吗？能支持到哪里？', value: this.record?.claim || this.draft?.excerpt || '',
      readContext: () => ({ kind: 'research', materials: materialText(), comment: this.pool?.comment }),
      onApply: () => this.updateDraftControls()
    });
    this.claim = question.input;
    const firstRule = this.revise ? content.createDiv({ cls: 'pfr-author-rule' }) : null;
    const evidence = this.evidence = content.createEl('details', { cls: 'pfr-evidence-editor pfr-author-source' });
    evidence.open = !this.materials.some(material => material.text.trim());
    const summary = evidence.createEl('summary');
    this.evidenceLabel = iconLabel(summary.createDiv({ cls: 'pfr-author-source-label' }), 'quote', '判断材料');
    this.evidencePreview = summary.createSpan({ cls: 'pfr-author-quote-preview' });
    this.rows = evidence.createDiv({ cls: 'pfr-evidence-rows' });
    this.materials.forEach((material, index) => this.addMaterial(material, index));
    const extra = button(evidence.createDiv({ cls: 'pfr-source-actions' }), '添加对照材料', () => {
      const material = { text: '' };
      this.materials.push(material);
      this.addMaterial(material, this.materials.length - 1);
      extra.hidden = this.materials.length === 3;
      material.input.focus();
      this.updateDraftControls();
    }, false, 'plus');
    extra.hidden = this.materials.length === 3;

    const rule = firstRule || content.createDiv({ cls: 'pfr-author-rule' });
    this.reason = field(rule, '我的判断和理由', 'textarea', { rows: '3', maxlength: '3000', placeholder: '用自己的话写。你准备怎么表述？是什么证据让你这么想？' });
    this.reason.value = this.originalReason = this.record ? judgmentText(this.record) : '';
    if (this.draft || this.record?.draft) {
      const details = content.createEl('details');
      details.createEl('summary', { text: '预填回稿批注' });
      this.followUp = field(details, '核查批注', 'textarea', { rows: '2', maxlength: '1500' });
      this.followUp.value = this.record?.answer.followUp || '';
      details.open = !this.revise && Boolean(this.followUp.value);
    }
    if (this.revise) this.splitFields(content);
    const hint = hintField(content, this.ui, {
      value: this.record?.hint,
      readContext: () => ({ kind: 'research', question: this.claim.value, answer: this.reason.value,
        materials: materialText(), comment: this.pool?.comment }),
      onApply: () => this.updateDraftControls()
    });
    this.hint = hint.input;
    this.cancelAssist = () => { question.cancel?.(); hint.cancel?.(); };
    const footer = this.contentEl.createDiv({ cls: 'pfr-author-footer' });
    this.draftStatus = footer.createEl('p', { cls: 'pfr-inline-status pfr-draft-restored', attr: { role: 'status' } });
    this.status = footer.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
    const actions = footer.createDiv({ cls: 'pfr-research-actions' });
    if (this.batch) {
      this.batchControls = this.batch.controls(actions, () => this.save());
      this.saveButton = this.batchControls.save;
    } else {
      this.discardButton = button(actions, this.record ? '放弃修改' : '放弃草稿', () => this.end());
      this.discardButton.addClass('pfr-discard-draft');
      this.closeButton = button(actions, '取消', () => this.close());
      if (this.pool && !this.revise) this.practiceButton = button(actions, '保存并试做', () => this.save(true));
      this.saveButton = button(actions, this.revise ? '保存并继续' : '保存练习', () => this.save(), true);
    }
    const mac = usesCommandKey;
    this.saveButton.setAttribute('aria-keyshortcuts', mac ? 'Meta+Enter' : 'Control+Enter');
    this.saveButton.setAttribute('title', mac ? '⌘↵' : 'Ctrl+Enter');
    this.initial = this.formContent();
    this.updateDraftControls();
    content.addEventListener('input', () => this.updateDraftControls());
    content.addEventListener('change', () => this.updateDraftControls());
    content.addEventListener('focusin', event => {
      if (/^(TEXTAREA|SELECT|INPUT)$/.test(event.target?.tagName || '')) this.lastField = event.target;
    });
    if (!isMobile) this.claim.focus();
  }
  formContent() {
    return JSON.stringify([this.claim.value, this.materials.map(({ input, source }) => [input.value, source]),
      this.reason.value, this.followUp?.value, this.hint.value]);
  }
  updateDraftControls() {
    const material = this.materials.map(row => row.input.value.trim()).filter(Boolean);
    this.evidenceLabel.textContent = material.length ? '判断材料 · ' + material.length + ' 条' : '判断材料';
    this.evidencePreview.textContent = material.length ? fragment(material[0]).replace(/\s+/g, ' ').slice(0, 150) : '可带入库中的摘录';
    if (this.batch) return;
    const changed = this.initial !== this.formContent();
    this.discardButton.hidden = !changed || Boolean(this.revise);
    this.closeButton.textContent = changed && !this.revise ? '稍后继续' : '取消';
  }
  end() {
    this.ended = true;
    this.close();
  }
  onClose() {
    this.closed = true;
    this.cancelAssist?.();
    if (this.batch) return;
    if (this.revise) {
      if (!this.saving) this.revise.finish(this.savedCards);
      return;
    }
    const forms = this.ui.authorForms.get(this.file);
    if (forms?.get(this.formKey) !== this) return;
    if (!this.ended && this.claim && this.initial !== this.formContent()) {
      const entry = this.record ? '编辑科研判断' : '制作科研判断';
      this.pauseNotice = new Notice('已暂存。再点「' + entry + '」可以继续。');
    } else forms.delete(this.formKey);
  }
  splitFields(content) {
    const section = content.createDiv({ cls: 'pfr-author-split' });
    this.split = field(section, '拆成两题', 'input', { type: 'checkbox' });
    const second = section.createDiv({ cls: 'pfr-author-split-fields' });
    second.hidden = true;
    second.createEl('p', { cls: 'pfr-context', text: '两题沿用上面的材料，各自判断。原题保留复习记录。' });
    this.secondClaim = field(second, '第二题原句', 'textarea', { rows: '2', maxlength: '2000' });
    this.secondReason = field(second, '第二题的判断和理由', 'textarea', { rows: '2', maxlength: '3000' });
    this.split.addEventListener('change', () => {
      second.hidden = !this.split.checked;
      this.saveButton.textContent = this.split.checked ? '保存两题并继续' : '保存并继续';
      if (this.split.checked) this.secondClaim.focus();
    });
  }
  addMaterial(material, index) {
    const group = this.rows.createDiv({ cls: 'pfr-evidence-input' });
    material.input = field(group, '材料 ' + (index + 1), 'textarea', { rows: '2', maxlength: '3000',
      placeholder: '保留足够判断的一小段材料' });
    material.input.value = material.text;
    const links = group.createDiv({ cls: 'pfr-source-actions pfr-material-links' });
    const summary = links.createEl('span', { cls: 'pfr-context' });
    const browse = button(links, '带入摘录', async () => {
      const label = browse.textContent;
      browse.textContent = '正在查找…'; browse.disabled = true;
      try {
        const { entries, unread } = await this.ui.sources.browse(this.file.path);
        if (this.closed) return;
        if (!entries.length) {
          this.status.textContent = unread ? '有笔记暂不可读。可以重试，或先填入材料。' : '库里还没有识别到漫读或研贴摘录，可以先填入材料。';
          return;
        }
        new ChooseSource(this.ui.plugin, entries, entry => {
          const choice = sourceMaterial(entry, entry.file);
          material.input.value = choice.text;
          material.source = choice.source;
          this.status.textContent = '';
          refresh();
          this.cancelAssist?.();
          this.updateDraftControls();
        }).open();
      } finally { browse.disabled = false; browse.textContent = label; }
    });
    const detach = button(links, '清除出处', () => { delete material.source; refresh(); this.updateDraftControls(); });
    const refresh = () => {
      summary.textContent = material.source ? sourceLabels[material.source.kind] + ' · ' + displayName(material.source) : '';
      detach.hidden = !material.source;
    };
    refresh();
  }
  async save(practice = false) {
    if (this.saveButton.disabled) return;
    const materials = this.materials.map(({ input, source }) => ({ text: input.value.trim(), ...(source ? { source } : {}) })).filter(material => material.text);
    const followUp = this.followUp?.value.trim();
    const hint = studyHint(this.hint.value);
    const draft = this.record?.draft || (this.draft && { excerpt: this.draft.excerpt, block: this.draft.block });
    const claim = this.claim.value.trim();
    const reason = this.reason.value.trim();
    const legacy = this.record?.answer;
    const preserveJudgment = legacy?.decision && this.record.claim === claim && this.originalReason === reason
      && JSON.stringify(materials.map(item => item.text)) === JSON.stringify(this.record.materials.map(item => item.text));
    const card = {
      version: 2, id: this.id, created: this.created, claim, materials,
      answer: { ...(preserveJudgment && { material: legacy.material, decision: legacy.decision }),
        reason: preserveJudgment ? legacy.reason : reason, ...(followUp && { followUp }) },
      ...(draft ? { draft } : {}), ...(hint ? { hint } : {})
    };
    let batchSaved = false;
    try {
      this.draftStatus.textContent = '';
      this.status.textContent = '';
      if (!card.claim) { this.claim.focus(); throw Error('先写一句你想判断的话。'); }
      if (!materials.length) {
        this.evidence.open = true;
        this.materials[0].input.focus();
        throw Error('留下一条够你判断的材料。');
      }
      if (!reason) { this.reason.focus(); throw Error('用自己的话写下判断和理由。'); }
      const cards = [card];
      if (this.split?.checked) {
        const claim = this.secondClaim.value.trim();
        if (!claim || claim === card.claim) { this.secondClaim.focus(); throw Error('请写一句独立的第二题。'); }
        if (!this.secondReason.value.trim()) { this.secondReason.focus(); throw Error('请用自己的话写下第二题的判断和理由。'); }
        this.splitID ||= randomUUID();
        cards.push({ version: 2, id: this.splitID, created: new Date().toISOString(), claim, materials,
          answer: { reason: this.secondReason.value.trim() }, ...(draft ? { draft } : {}) });
      }
      const blocks = cards.map(researchBlock);
      this.saving = true;
      this.saveButton.disabled = true;
      this.batchControls?.setBusy(true);
      this.cancelAssist?.();
      if (this.practiceButton) this.practiceButton.disabled = true;
      if (this.pool) {
        if (this.batch) {
          await this.batch.save([card]);
          batchSaved = true;
          return;
        }
        if (this.revise) {
          await this.ui.engine.savePoolCards(this.pool.id, cards, new Date(), this.revise.expected);
          this.savedCards = cards;
        } else await this.ui.engine.savePoolCard(this.pool.id, card);
        this.end();
        this.ui.refreshDesk();
        if (practice) this.ui.openResearch(null, null, card.id);
        else if (!this.revise) new Notice('科研判断已进入复习。');
        return;
      }
      const { vault } = this.app;
      await vault.process(this.file, text => {
        clean(this.ui.plugin, this.file, text);
        if (!markdownLines(text).writable) throw Error('笔记里有未闭合的代码块、属性区或托管区。请先核对笔记。');
        const parsed = parseCards(text, this.file.path);
        const existing = parsed.filter(value => value.id === card.id);
        const current = existing[0];
        const nl = text.includes('\r\n') ? '\r\n' : '\n';
        const normalized = blocks.join('\n\n').replace(/\n/g, nl);
        if (existing.length > 1) throw Error('这条练习的 ID 重复，请先核对笔记。');
        if (cards.length > 1 && parsed.some(value => value.id === this.splitID))
          throw Error('第二题的编号已存在，请重新打开。');
        if (current && text.slice(current.start, current.end) === normalized) return text;
        if (this.record) {
          if (!current || text.slice(current.start, current.end) !== this.raw) throw Error('练习已被改动，请重新打开编辑。');
          return text.slice(0, current.start) + normalized + text.slice(current.end);
        }
        if (current) throw Error('这条练习已有另一份内容，请重新打开编辑。');
        if (this.source && !sourcesInNote(text).some(entry => sourceKey(entry) === sourceKey(this.source.source))) {
          throw Error('原摘录已移动，请在原摘录的新位置留题。');
        }
        return anchorDraft(text, this.draft) + nl + nl + normalized + nl;
      });
      const stored = parseCards(await vault.read(this.file), this.file.path);
      for (const [index, saved] of cards.entries()) {
        const matches = stored.filter(value => value.id === saved.id);
        if (matches.length !== 1 || researchBlock(persistedCard(matches[0])) !== blocks[index])
          throw Error('保存后未能核对练习，请检查这份笔记。');
      }
      this.ui.researchCards?.delete(this.file);
      if (this.revise) this.savedCards = cards;
      else new Notice('练习已保存。可在复习台或本篇笔记的复习组里练习。');
      this.ui.refreshDesk?.();
      this.end();
    } catch (error) { this.status.textContent = error.message; }
    finally {
      this.saving = false;
      this.saveButton.disabled = false;
      this.batchControls?.setBusy(false);
      if (this.practiceButton) this.practiceButton.disabled = false;
      if (this.revise && this.closed) this.revise.finish(this.savedCards);
      if (batchSaved) this.batch.advance(true);
    }
  }
}

const authorKey = context => context?.record?.id || (context?.pool ? 'pool:' + context.pool.id : 'new');
function openAuthor(ui, file, context) {
  const key = authorKey(context);
  let forms = ui.authorForms.get(file);
  if (!forms) {
    forms = new Map();
    ui.authorForms.set(file, forms);
  }
  let form = forms.get(key);
  if (!form) {
    form = new ResearchAuthor(ui, file, context);
    forms.set(key, form);
  } else if (!form.closed) return;
  form.open();
}

function poolEvidence(entry) {
  const excerpt = poolSource(entry);
  const source = sourceMaterial(excerpt, excerpt.file);
  source.text = source.text.slice(0, 3000);
  return source;
}
function authorPool(ui, entry, batch) {
  const source = poolEvidence(entry);
  if (batch) return new ResearchAuthor(ui, poolHost, { source, pool: entry, batch });
  openAuthor(ui, poolHost, { source, pool: entry });
}

function persistedCard({ file, hash, start, end, ...card }) { return card; }

class ResearchSession extends Modal {
  constructor(ui, preferredFile, pending = null, target = null, round = null) {
    super(ui.plugin.app);
    this.ui = ui;
    this.preferredFile = preferredFile;
    this.seen = new Set();
    this.answers = 0;
    this.busy = false;
    this.started = Date.now();
    this.options = researchOptions(ui.plugin.settings?.research);
    if (!this.preferredFile) this.options.scope = 'all';
    this.target = target;
    this.round = round;
    this.plan = round?.whole ? { label: '练完整个范围', count: Infinity, minutes: Infinity }
      : reviewLengths[target ? 'one' : this.options.length];
    this.pausedAt = null;
    this.pendingRequest = pending;
    this.pendingOnly = pending !== null;
  }
  async onOpen() {
    this.closed = false;
    if (this.pausedAt !== null) {
      this.pauseNotice?.hide?.();
      this.pauseNotice = null;
      this.started += Date.now() - this.pausedAt;
      this.pausedAt = null;
      this.ui.refreshDesk?.();
      startReviewInput(this);
      if (this.advancePending) {
        await this.run(() => this.next()).catch(error => new Notice(error.message));
        return;
      }
      const control = this.returningFromLookup ? this.peekTrigger : this.lastControl;
      if (this.returningFromLookup) {
        this.returningFromLookup = false;
        this.returnToReview();
      }
      // The host sets its initial focus after onOpen returns.
      control?.ownerDocument?.defaultView?.requestAnimationFrame(() => {
        if (!this.closed && control.isConnected && !control.disabled
          && !(isMobile && control.matches?.('input, textarea, select')))
          (control.closest('.pfr-recall-scale') || control).focus({ preventScroll: true });
      });
      if (this.pendingRequest !== null) {
        await this.showRequestedPending().catch(error => new Notice(error.message));
      }
      return;
    }
    this.modalEl?.addClass('pfr-research-modal');
    this.contentEl.addClass('pfr-research');
    iconLabel(this.titleEl, 'book-open', this.round ? '复习一轮' : this.pendingOnly ? '待核' : '科研判断');
    this.contentEl.addEventListener('focusin', event => { this.lastControl = event.target; });
    this.contentEl.createEl('p', { cls: 'pfr-context pfr-review-body', text: this.round ? '正在整理到期练习…' : '正在找需要复习的判断…' });
    try {
      if (this.pendingOnly) {
        this.contentEl.empty();
        this.screen = this.contentEl.createDiv({ cls: 'pfr-review-screen' });
        await this.showRequestedPending();
      } else await this.next();
    }
    catch (error) {
      this.contentEl.empty();
      const body = this.contentEl.createDiv({ cls: 'pfr-review-body' });
      body.createEl('p', { text: error.message });
      button(body.createDiv({ cls: 'pfr-research-actions' }), '关闭', () => this.end(), true);
    }
  }
  onClose() {
    this.closed = true;
    stopReviewInput(this);
    clearReviewFeedback(this);
    this.cancelAssist?.();
    this.ui.refreshDesk?.();
    if (!this.ended) {
      if (this.pausedAt !== null) return;
      if (!this.pendingOnly && this.screen && (!this.finished || (this.peekEl && !this.peekEl.hidden))) {
        this.pausedAt = Date.now();
        this.pauseNotice = new Notice('本轮已暂停。打开复习台可以继续。');
        return;
      }
    }
    if (this.ui.researchSession === this) this.ui.researchSession = null;
  }
  end() {
    this.ended = true;
    this.close();
  }
  pauseForLookup(keepPanel = false, returnButton = false) {
    if (this.closed) return;
    this.returningFromLookup = !keepPanel;
    this.pausedAt = Date.now();
    this.close();
    this.pauseNotice = new Notice(returnButton ? '可从出处窗口回到刚才的复习。' : '可从复习台继续刚才的内容。');
  }
  async visitOriginal(source, keepPanel = false) {
    await this.ui.openReturnableSource(source, 'review', () => {
      if (this.ended || this.ui.researchSession !== this) throw Error('刚才的一轮已经结束。');
      if (this.pausedAt !== null) this.open();
    });
    this.pauseForLookup(keepPanel, true);
  }
  frame(indexed, lockScope = false) {
    this.advancePending = false;
    clearReviewInput(this);
    this.cancelAssist?.();
    this.cancelAssist = null;
    this.contentEl.empty();
    if (isMobile) this.contentEl.scrollTop = 0;
    this.peekEl = null;
    const screen = this.screen = this.contentEl.createDiv({ cls: 'pfr-review-screen' });
    const bar = screen.createDiv({ cls: 'pfr-review-bar' });
    const scope = bar.createDiv({ cls: 'pfr-session-scope' });
    this.scopeSelect = null;
    if (this.round) {
      scope.createSpan({ cls: 'pfr-round-label', text: this.round.label });
    } else {
      this.scopeSelect = scope.createEl('select', { cls: 'dropdown', attr: { 'aria-label': '本轮复习范围' } });
      for (const [key, name] of Object.entries(reviewScopes)) {
        if (this.preferredFile || key === 'all') addOption(this.scopeSelect, key, name);
      }
      this.scopeSelect.value = this.options.scope;
      this.scopeSelect.disabled = lockScope;
      this.scopeSelect.addEventListener('change', () => {
        this.run(async () => { this.options.scope = this.scopeSelect.value; await this.next(indexed); })
          .catch(error => new Notice(error.message));
      });
    }
    const limit = this.round ? Math.min(this.plan.count, this.roundBank?.length || 0) : this.plan.count;
    const length = this.round && limit ? '本轮最多 ' + limit + ' 条' : this.plan.label;
    scope.createEl('span', { cls: 'pfr-review-length', text: this.answers ? '已记 ' + this.answers + ' / ' + limit : length });
    const meta = bar.createDiv({ cls: 'pfr-session-meta' });
    const pending = this.round ? [] : this.pendingQueue || [];
    if (pending.length && !lockScope) {
      const relatedHere = item => relatedPending(item, this.preferredFile?.path, this.contextSources);
      const readyItems = this.revisitOffered ? [] : pending.filter(item => {
        const related = relatedHere(item);
        return (this.options.scope !== 'note' || related) && followUpReady(item.entry, related);
      });
      const ready = readyItems.find(relatedHere) || readyItems[0];
      const list = button(meta, ready ? '接着查' : '待核', () => this.run(() => {
        if (!ready || this.revisitOffered) return this.inspectPending(list);
        this.revisitOffered = true;
        list.textContent = '待核';
        this.inspectFollowUp(ready, list);
      }));
    }
    if (!this.finished) button(meta, '结束本轮', () => this.end());
    const body = this.reviewBody = screen.createDiv({ cls: 'pfr-review-body' });
    if (indexed.unread) body.createEl('p', { cls: 'pfr-context', attr: { role: 'status' },
      text: '有 ' + indexed.unread + ' 篇笔记暂不可读。' });
    return body;
  }
  async showRequestedPending() {
    const requested = this.pendingRequest;
    this.pendingRequest = null;
    await this.inspectPending(this.peekTrigger, requested === true ? null : requested);
  }
  async inspectPending(trigger, requestedID = null) {
    const panel = this.peek('待核', trigger);
    const indexed = await this.ui.reviewCatalog();
    const pending = this.pendingQueue = await activeFollowUps(this.ui, indexed.cards);
    if (this.closed || panel.hidden || this.peekEl !== panel) return;
    const item = pending.find(item => item.entry.id === requestedID);
    if (item) { this.inspectFollowUp(item, trigger); return; }
    if (!pending.length) panel.createEl('p', { cls: 'pfr-context', text: '这里还没有待核问题。' });
    for (const item of pending) {
      const { entry, card } = item;
      const row = panel.createDiv({ cls: 'pfr-pending-row' });
      row.createEl('p', { text: followUpTitle(entry), cls: 'pfr-claim' });
      row.createEl('small', { text: displayName({ path: card?.file || entry.file }) + ' · ' + (entry.day || followUpTimes[entry.when]), cls: 'pfr-context' });
      const actions = row.createDiv({ cls: 'pfr-source-actions' });
      button(actions, '回看', () => this.inspectFollowUp(item, trigger));
    }
  }
  inspectFollowUp({ entry, card }, trigger) {
    const panel = this.peek('接着查', trigger);
    panel.createEl('p', { cls: 'pfr-context', text: displayName({ path: card?.file || entry.file }) });
    if (entry.claim) panel.createEl('blockquote', { cls: 'pfr-claim', text: entry.claim });
    if (entry.question) panel.createEl('p', { cls: 'pfr-followup-question', text: entry.question });
    if (entry.material) panel.createEl('blockquote', { cls: 'pfr-lookup-quote', text: fragment(entry.material.text) });
    const actions = panel.createDiv({ cls: 'pfr-research-actions' });
    const poolId = card?.poolId || entry.poolId;
    button(actions, poolId ? '打开加工池摘录' : '打开所在笔记', () => this.run(async () => {
      if (poolId) {
        await this.ui.openPool(poolId);
        this.pauseForLookup(true);
        return;
      }
      const file = this.ui.plugin.app.vault.getAbstractFileByPath(card?.file || entry.file);
      if (file instanceof TFile) {
        if (entry.draft || entry.recheck) await openNoteAt(this.ui.plugin, file, text => pendingPosition(text, entry));
        else if (entry.material?.source.path === file.path) await openSource(this.ui, entry.material.source);
        else await openNoteAt(this.ui.plugin, file, card ? text => {
          const matches = parseCards(text, file.path).filter(candidate => candidate.id === card.id);
          return matches.length === 1 ? matches[0] : null;
        } : null);
      } else if (entry.material) await openSource(this.ui, entry.material.source);
      else throw Error('暂时找不到所在笔记。上面保留了你留下的内容。');
      this.pauseForLookup(true);
    }), true);
    const tools = panel.createDiv({ cls: 'pfr-source-actions' });
    if (entry.material && entry.material.source.path !== (card?.file || entry.file)) {
      button(tools, '查摘录出处', () => this.run(async () => { await openSource(this.ui, entry.material.source); this.pauseForLookup(true); }));
    }
    const inReader = entry.material?.source;
    if (inReader && wanderURL(inReader) && isMacDesktop) {
      button(tools, '回漫读原页', () => this.run(() => this.visitOriginal(inReader, true)));
    } else {
      const saved = this.ui.engine.data.pool?.[inReader?.poolId || poolId];
      if (saved && clipboardSource(saved) && isMacDesktop)
        button(tools, '核对研贴出处', () => this.run(() => this.visitOriginal(saved, true)));
    }
    button(tools, '安排回看', () => new FollowUpEditor(this.ui, card ? { ...entry, file: card.file } : entry, {
      existing: true,
      onSaved: () => this.run(() => this.inspectPending(trigger))
    }).open());
    if (!entry.linked && entry.material && !entry.draft && !entry.recheck) {
      button(tools, '建立判断练习', () => this.run(async () => {
        const { entry: source, issue } = await this.ui.sources.resolve(entry.material.source);
        if (!source) throw Error(issue);
        if (source.poolId) {
          if (!this.closed) this.ui.authorPool(this.ui.engine.data.pool[source.poolId]);
          return;
        }
        if (!this.closed) openAuthor(this.ui, source.file, { source: sourceMaterial(source, source.file) });
      }), false, 'book-open');
    }
    if (card) button(tools, '恢复复习', () => this.run(async () => {
      const { indexed, current } = await this.fresh(card);
      await this.ui.engine.suspend(current, false);
      this.seen.delete(card.id);
      if (this.finished) await this.next(indexed);
      else await this.inspectPending(trigger);
    }));
    else button(tools, '收起待核', () => this.run(async () => {
      await this.ui.engine.dismissFollowUp(entry, true);
      this.ui.refreshDesk?.();
      await this.inspectPending(trigger);
    }));
    button(tools, '其他待核', () => this.run(() => this.inspectPending(trigger)));
  }
  async next(indexed) {
    // A swipe can close the sheet while an answer is being saved. Resume
    // after the committed card, without advancing past an uncommitted one.
    this.advancePending = true;
    if (this.closed) return;
    if (this.answers >= this.plan.count || (this.seen.size && Date.now() - this.started >= this.plan.minutes * 60000)) {
      this.finish('这轮已结束');
      return;
    }
    indexed ||= await this.ui.index(true);
    if (this.closed) return;
    if (this.round) return this.nextRound(indexed);
    this.pendingQueue = await activeFollowUps(this.ui, indexed.cards);
    if (this.closed) return;
    const supplied = indexed.cards.filter(card => card.version === 2 && (!this.target || card.id === this.target));
    const preferred = this.preferredFile?.path;
    const keys = this.contextSources = new Set((await this.ui.sources.fromFile(this.preferredFile).catch(() => [])).map(sourceKey));
    if (preferred) for (const row of this.ui.engine.pool) {
      if (row.note && this.ui.noteExcerptFile(row)?.path === preferred) keys.add(sourceKey(row));
    }
    if (this.closed) return;
    const related = card => relatedResearchCard(card, preferred, keys);
    const remaining = supplied.filter(card => !this.seen.has(card.id) && !this.ui.engine.status(card).suspended
      && (this.options.scope !== 'note' || related(card)));
    const due = this.ui.engine.due(remaining);
    const local = this.options.scope === 'priority' ? due.filter(related) : [];
    const ordered = dueRows(studyRows(local.length ? local : due, this.ui.engine.pool), this.ui.engine.data.cards);
    const next = pickInterleaved(ordered, this.lastRoundRow);
    if (next) {
      this.lastRoundRow = next;
      return this.show(next.card, indexed);
    }
    const edited = remaining.find(value => this.ui.engine.status(value).changed);
    if (edited) return this.reviewEdit(edited, indexed);
    const empty = !supplied.length && !indexed.conflicts.length && !indexed.unread && !this.pendingQueue.length;
    const message = empty ? '从手头的材料留一个判断'
      : indexed.unread ? '可读取的笔记暂无到期判断'
      : this.options.scope === 'note' ? '当前笔记暂无到期判断' : '暂无到期的科研判断';
    this.finish(message, indexed, empty);
  }
  async nextRound(indexed) {
    const { engine } = this.ui;
    const now = new Date();
    this.roundBank ??= dueRows(scopeRows(studyRows(indexed.cards, engine.pool), this.round), engine.data.cards, now);
    const current = new Map(indexed.cards.map(card => [card.id, card]));
    const remaining = this.roundBank.flatMap(row => {
      const card = current.get(row.card.id);
      if (!card || this.seen.has(card.id) || dueTime(card, engine.data.cards, now) > +now) return [];
      return [{ ...row, card }];
    });
    const next = pickInterleaved(remaining, this.lastRoundRow);
    if (!next) {
      this.finish(this.seen.size ? '这轮已结束' : '这个范围暂无到期练习', indexed);
      return;
    }
    this.lastRoundRow = next;
    const { card } = next, changed = engine.status(card).changed;
    if (card.version === 2) return changed ? this.reviewEdit(card, indexed) : this.show(card, indexed);
    this.finished = false;
    const content = this.frame(indexed);
    const run = action => this.run(action);
    const advance = (rated, newIndex) => {
      this.seen.add(card.id);
      if (rated) this.answers++;
      return this.next(newIndex || indexed);
    };
    if (changed) return recallEdit(this.ui, content, card, { run, refresh: nextIndex => this.next(nextIndex), skip: () => advance(false) });
    return presentRecall(this.ui, content, card, { modal: this, run, advance, share: () => this.share(card),
      setCancel: cancel => { this.cancelAssist = cancel; }, lookup: async () => {
      const saved = this.ui.engine.data.pool?.[card.poolId];
      const source = saved || card.origin;
      if (source && isMacDesktop && (wanderURL(source) || clipboardSource(source)))
        return this.visitOriginal(source);
      if (saved?.note) await this.ui.openNoteExcerpt(saved);
      else if (card.poolId) await this.ui.openPool(card.poolId);
      else await this.app.workspace.openLinkText(card.file, '', false);
      this.pauseForLookup();
    } });
  }
  finish(message, indexed, empty = false) {
    if (this.closed) return;
    clearReviewInput(this);
    this.finished = true;
    this.advancePending = false;
    if (!indexed) this.contentEl.empty();
    const content = indexed ? this.frame(indexed) : this.contentEl.createDiv({ cls: 'pfr-review-body' });
    const summary = content.createDiv({ cls: 'pfr-review-empty' });
    summary.createEl('h3', { text: message });
    if (this.answers) summary.createEl('p', { cls: 'pfr-context', text: '已保存 ' + this.answers + (this.round ? ' 次作答。' : ' 次判断。') });
    if (indexed?.conflicts.length) summary.createEl('p', { cls: 'pfr-context', text: '有重复的练习 ID，可在原笔记核对。' });
    if (empty && this.preferredFile) {
      const actions = summary.createDiv({ cls: 'pfr-research-actions' });
      button(actions, '制作科研判断', async () => { this.end(); await createResearch(this.ui); }, true);
      button(actions, '留个待核问题', async () => { this.end(); await createFollowUp(this.ui); });
    } else {
      const actions = summary.createDiv({ cls: 'pfr-research-actions' });
      if (indexed?.unread) button(actions, '重试读取', () => this.run(() => this.next()), true);
      const now = new Date();
      const more = this.roundBank?.some(row => !this.seen.has(row.card.id)
        && dueTime(row.card, this.ui.engine.data.cards, now) <= +now);
      if (more) button(actions, '再来一轮', () => {
        this.end();
        this.ui.startRound(this.round);
      }, true, 'arrow-right');
      const pool = this.target && this.ui.engine.poolCards.find(card => card.id === this.target);
      button(actions, pool ? '回到加工池' : this.preferredFile ? '返回笔记' : '完成', async () => {
        this.end();
        if (pool) await this.ui.openPool(pool.poolId);
      }, !indexed?.unread && !more).focus();
    }
  }
  async run(action) {
    if (this.busy || this.closed) return;
    this.busy = true;
    try { await action(); } finally { this.busy = false; }
  }
  async outsideReview(work) {
    this.externalSince = Date.now();
    try { return await work(); }
    finally {
      this.started += Date.now() - this.externalSince;
      this.externalSince = null;
    }
  }
  share(card) { return this.outsideReview(() => openCardShare(this.ui, card)); }
  reviewEdit(card, indexed) {
    this.finished = false;
    const content = this.frame(indexed);
    content.createEl('h3', { text: '这条判断修改过了' });
    content.createEl('p', { text: card.claim, cls: 'pfr-claim' });
    const actions = content.createDiv({ cls: 'pfr-research-actions' });
    const accept = reset => this.run(async () => {
      const { indexed, current } = await this.fresh(card);
      await this.ui.engine.acceptEdit(current, reset);
      await this.next(indexed);
    });
    button(actions, '沿用复习历史', () => accept(false));
    button(actions, '按新判据练习', () => accept(true), true);
    button(actions, '这次跳过', () => this.run(async () => { this.seen.add(card.id); await this.next(); }));
  }
  async reviseCurrent(card, revision) {
    const { current } = await this.fresh(card, revision);
    const { vault } = this.app;
    const pool = current.poolId && this.ui.engine.data.pool[current.poolId];
    const file = pool ? poolHost : vault.getAbstractFileByPath(current.file);
    if (!pool && !(file instanceof TFile)) throw Error('找不到练习所在笔记。');
    let record = current, raw;
    if (!pool) {
      const text = await vault.read(file);
      clean(this.ui.plugin, file, text);
      const matches = parseCards(text, file.path).filter(value => value.id === card.id);
      if (matches.length !== 1 || matches[0].hash !== card.hash) throw Error('这道练习已改动，请重新打开。');
      record = matches[0];
      raw = text.slice(record.start, record.end);
    }
    if (this.closed) return;
    const expected = { id: card.id, hash: card.hash, revision };
    const saved = await this.outsideReview(() => new Promise(finish => {
      new ResearchAuthor(this.ui, file, { record, raw, pool, revise: { expected, finish } }).open();
    }));
    if (!saved || this.closed) return;
    const { indexed, current: updated } = await this.ui.cardForRating(card.id, researchHash(saved[0]), 2);
    if (!pool && this.ui.engine.status(updated).changed) {
      try { await this.ui.engine.acceptEdit(updated, false, expected); }
      catch (error) {
        new Notice(error.message);
        return this.reviewEdit(updated, indexed);
      }
    }
    new Notice(saved.length > 1 ? '已拆成两题。继续这一轮。' : '这道练习已更新。');
    if (!this.closed) this.show(updated, indexed);
  }
  show(card, indexed) {
    this.finished = false;
    const content = this.frame(indexed);
    const revision = this.ui.engine.status(card).revision;
    const original = content.createDiv({ cls: 'pfr-original' });
    original.createEl('p', { cls: 'pfr-context', text: '科研判断' });
    original.createEl('blockquote', { text: card.claim, cls: 'pfr-claim' });
    const materials = content.createDiv({ cls: 'pfr-review-evidence', attr: { 'aria-label': '判断材料' } });
    for (const material of card.materials) {
      materials.createEl('blockquote', { cls: 'pfr-basis-summary', text: fragment(material.text) });
    }
    materials.hidden = this.options.prompt === 'claim';
    if (materials.hidden) {
      const show = button(content.createDiv({ cls: 'pfr-source-actions' }), '看材料', () => {
        show.parentElement.hidden = true;
        materials.hidden = false;
      }, false, 'quote');
    }
    const response = reviewAnswerField(content, '用自己的话说说证据能支持到哪里。写一句，也可以口头答。');
    let hintSeen = false;
    const hint = showStudyHint(content, [card.hint], () => { hintSeen = true; });
    const compare = content.createDiv({ cls: 'pfr-research-actions' });
    const result = content.createDiv({ cls: 'pfr-judgment', attr: { 'aria-live': 'polite' } });
    result.hidden = true;
    const ratings = content.createDiv();
    const tools = content.createDiv({ cls: 'pfr-source-actions pfr-handoff' });
    const targets = {};
    const reveal = button(compare, '对照我的判断', () => {
      if (compare.hidden) return;
      compare.hidden = true;
      hintSeen ||= hint?.open === true;
      if (hint) hint.hidden = true;
      if (isMobile) response.blur?.();
      response.readOnly = true;
      response.parentElement.hidden = !response.value.trim();
      if (this.scopeSelect) this.scopeSelect.disabled = true;
      this.reviewPad?.reset();
      this.result(card, revision, result, ratings, tools, { answer: response.value, hintSeen, targets });
    }, true);
    const skip = makeReviewTool(this.ui, tools, '跳过', () => this.run(async () => { this.seen.add(card.id); await this.next(); }), 'skip');
    const pause = makeReviewTool(this.ui, tools, '待核', () => this.run(() => this.defer(card, revision)), 'pause');
    makeReviewTool(this.ui, tools, '调整题目', () => this.run(() => this.reviseCurrent(card, revision)), 'edit');
    setReviewInput(this, content, { reveal: () => compare.hidden ? null : reveal, ratings, hint: () => hint,
      skip: () => skip, pause: () => pause, source: () => targets.source, share: () => targets.share });
    if (!isMobile) reveal.focus();
  }
  async fresh(card, revision) {
    const { indexed, current } = await this.ui.cardForRating(card.id, card.hash, 2);
    if (revision != null && this.ui.engine.status(current).revision !== revision) {
      throw Error('这道练习已修改或作答，请重新打开本轮复习。');
    }
    return { indexed, current };
  }
  async defer(card, revision) {
    const { indexed, current } = await this.fresh(card, revision);
    await this.ui.engine.saveFollowUp(followUpForCard(current), revision);
    this.seen.add(card.id);
    new Notice('已转为待核。可从练习所在笔记恢复。');
    await this.next(indexed);
  }
  result(card, revision, result, ratings, tools, { answer, hintSeen, targets }) {
    result.hidden = false;
    result.createEl('p', { cls: 'pfr-context', text: '我当时的判断' });
    const reference = judgmentText(card);
    result.createEl('p', { text: reference });
    this.cancelAssist = answerComparison(result, this.ui, { question: card.claim, reference, answer });
    ratingButtons(this.ui, ratings, card, (grade, recall) => this.run(async () => {
      const indexed = await saveWithReviewFeedback(this, recall.outcome, async () => {
        const { indexed, current } = await this.fresh(card, revision);
        await this.ui.engine.rate(current, grade, revision, new Date(), undefined, recall);
        return indexed;
      });
      this.answers++;
      this.seen.add(card.id);
      await this.next(indexed);
    }), { hintSeen, answerStart: result });
    targets.source = addSourceActions(tools, card, (source, material, trigger) => this.run(async () => {
      if (source.kind !== 'obsidian') return this.inspectSource(source, material, trigger);
      await openSource(this.ui, source);
      this.pauseForLookup();
    }), this.ui);
    if (card.draft) {
      const draft = button(tools, '带回稿件', () => this.run(() => this.inspectDraft(card, revision, draft)), false, 'file-pen-line');
    }
    targets.share = makeReviewTool(this.ui, tools, '分享这张卡', () => this.run(() => this.share(card)), 'share');
    const practice = button(tools, '试一份新材料', () => this.run(() => this.chooseNewMaterial(card, practice)), false, 'layers');
  }
  async chooseNewMaterial(card, trigger) {
    const panel = this.peek('试一份新材料', trigger);
    const status = panel.createEl('p', { cls: 'pfr-context', text: '正在找可以对照的摘录…' });
    const used = new Set(card.materials.filter(value => value.source).map(value => sourceKey(value.source)));
    const { entries, unread } = await this.ui.sources.browse(card.file);
    if (this.closed || panel.hidden) return;
    const choices = entries.filter(entry => entry.text.trim() && !used.has(sourceKey(entry)));
    if (!choices.length) {
      status.textContent = unread ? '还有笔记暂时读不到，可以稍后再找。' : '有新的漫读或研贴摘录时，可以在这里对照。';
      return;
    }
    status.textContent = '挑一条真实摘录，看看它会怎样影响原句。';
    const pick = () => new ChooseSource(this.ui.plugin, choices, entry => {
      if (!this.closed && !panel.hidden) {
        const material = sourceMaterial(entry, entry.file);
        this.tryNewMaterial(card, { ...material, text: material.text.slice(0, 3000) }, trigger);
      }
    }).open();
    button(panel, '选择摘录', pick, true);
    pick();
  }
  tryNewMaterial(card, material, trigger) {
    const panel = this.peek('试一份新材料', trigger);
    panel.createEl('blockquote', { cls: 'pfr-claim', text: card.claim });
    panel.createEl('p', { cls: 'pfr-context', text: sourceLabels[material.source.kind] + ' · ' + displayName(material.source) });
    panel.createEl('blockquote', { cls: 'pfr-lookup-quote', text: fragment(material.text) });
    panel.createEl('p', { text: '这份材料会改变你对原句的判断吗？' });
    const compare = panel.createEl('details', { cls: 'pfr-compare' });
    compare.createEl('summary', { text: '对照当时的判断' });
    compare.createEl('p', { text: judgmentText(card) });
    const tools = panel.createDiv({ cls: 'pfr-source-actions' });
    button(tools, '打开摘录', () => this.run(async () => {
      await openSource(this.ui, material.source);
      this.pauseForLookup(true);
    }));
    button(tools, '留个待核问题', () => new FollowUpEditor(this.ui, {
      id: randomUUID(), file: card.file, claim: card.claim, question: '', when: 'note',
      material, ...(card.draft ? { draft: card.draft } : {})
    }).open());
  }
  peek(title, trigger) {
    this.cancelAssist?.();
    this.cancelAssist = null;
    this.screen.hidden = true;
    this.peekTrigger = trigger;
    if (!this.peekEl) this.peekEl = this.contentEl.createDiv({ cls: 'pfr-lookup' });
    this.peekEl.empty();
    this.peekEl.hidden = false;
    const bar = this.peekEl.createDiv({ cls: 'pfr-lookup-bar' });
    button(bar, this.pendingOnly ? '返回复习台' : '返回判断', () => {
      if (!this.pendingOnly) return this.returnToReview();
      this.end();
      return this.ui.openDesk();
    }, false, 'arrow-left').focus();
    this.peekEl.createEl('h3', { text: title });
    return this.peekEl;
  }
  returnToReview() {
    this.cancelAssist?.();
    if (this.peekEl) this.peekEl.hidden = true;
    if (this.screen) this.screen.hidden = false;
    this.peekTrigger?.focus();
  }
  async inspectSource(source, material, trigger) {
    const panel = this.peek(sourceLabels[source.kind] + '摘录', trigger);
    const content = panel.createDiv({ cls: 'pfr-lookup-body' });
    const locate = async () => {
      content.empty();
      content.createEl('p', { cls: 'pfr-context', text: '正在查找原摘录…' });
      const { entry, issue, relocated } = await this.ui.sources.resolve(source);
      if (this.closed || panel.hidden) return;
      content.empty();
      iconLabel(content.createEl('p', { cls: 'pfr-context pfr-note-name' }), 'file-text',
        entry ? (relocated ? '已找回 · ' : '') + entry.file.path : '留题时的材料');
      if (issue) content.createEl('p', { cls: 'pfr-inline-status', text: issue, attr: { role: 'status' } });
      const quote = entry ? sourceMaterial(entry, entry.file).text : material.text;
      content.createEl('blockquote', { cls: 'pfr-lookup-quote', text: fragment(quote) });
      const actions = content.createDiv({ cls: 'pfr-research-actions pfr-submit' });
      const status = content.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
      const act = action => this.run(async () => {
        status.textContent = '';
        try { await action(); } catch (error) { status.textContent = error.message; }
      });
      if (entry) button(actions, entry.poolId ? '到加工池看摘录' : '在笔记中打开', () => act(async () => {
        await openSource(this.ui, source); this.pauseForLookup();
        }), true, 'arrow-up-right');
      else button(actions, '重新查找', () => act(locate));
      if (wanderURL(source) && isMacDesktop) {
        button(actions, '回漫读原页', () => act(() => this.visitOriginal(source)));
      } else if (entry?.poolId && clipboardSource(entry) && isMacDesktop) {
        button(actions, '核对研贴出处', () => act(() => this.visitOriginal(entry)));
      }
    };
    await locate();
  }
  async inspectDraft(card, revision, trigger) {
    const { vault } = this.ui.plugin.app;
    const panel = this.peek('带回稿件', trigger);
    const file = vault.getAbstractFileByPath(card.file);
    const text = file instanceof TFile ? await vault.read(file) : '';
    if (this.closed || panel.hidden) return;
    const previous = draftAnnotation(text, card.id)?.note ?? null;
    iconLabel(panel.createEl('p', { cls: 'pfr-context pfr-note-name' }), 'file-text', card.file);
    const paragraph = findDraft(text, card.draft);
    panel.createEl('blockquote', { cls: 'pfr-lookup-quote', text: paragraph?.text.replace(/ \^[a-zA-Z0-9-]+\s*$/, '') || card.draft.excerpt });
    const { input: note, cancel } = questionField(panel, this.ui, {
      label: '核查批注', rows: '3', placeholder: '留下一条需要核对的问题',
      value: previous ?? card.answer.followUp ?? '',
      readContext: () => ({
        claim: card.claim, materials: card.materials.map(material => material.text),
        criterion: card.answer.reason, paragraph: paragraph?.text || card.draft.excerpt
      }),
      onApply: () => sync()
    });
    this.cancelAssist = cancel;
    const status = panel.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'alert' } });
    if (!paragraph) status.textContent = '当前无法唯一定位原段。可以先打开稿件核对。';
    const actions = panel.createDiv({ cls: 'pfr-research-actions pfr-submit' });
    const save = button(actions, '带回批注', () => this.run(async () => {
      try {
        const { current } = await this.fresh(card, revision);
        await saveAnnotation(this.ui.plugin, current, note.value, previous);
        await openDraft(this.ui.plugin, current);
        this.pauseForLookup();
      } catch (error) { status.textContent = error.message; }
    }), true);
    const sync = () => { save.disabled = !paragraph || !note.value.trim(); };
    note.addEventListener('input', sync); sync();
    button(actions, '打开原稿', () => this.run(async () => {
      try { await openDraft(this.ui.plugin, card); this.pauseForLookup(); }
      catch (error) { status.textContent = error.message; }
    }));
  }
}

async function openNoteAt(plugin, file, position, { preferredLeaf, select = false } = {}) {
  const { workspace } = plugin.app;
  const leaf = noteLeaf(workspace, file, preferredLeaf) || workspace.getLeaf('tab');
  if (!position || leaf.view?.file !== file || !leaf.view.editor || leaf.view.getMode?.() === 'preview')
    await leaf.openFile(file, { active: true, ...(position ? { state: { mode: 'source' } } : {}) });
  if (!position) return;
  await workspace.revealLeaf?.(leaf);
  workspace.setActiveLeaf?.(leaf, { focus: !isMobile });
  const editor = leaf.view?.editor;
  if (!editor) throw Error('打开了笔记，当前窗口无法定位到选段。');
  const range = position(editor.getValue());
  if (!range) { new Notice('已打开笔记。原位置需要重新核对。'); return; }
  const from = editor.offsetToPos(range.start), to = editor.offsetToPos(range.end);
  if (select) editor.setSelection(from, to);
  else editor.setCursor(from);
  editor.scrollIntoView({ from, to }, true);
  if (!isMobile) editor.focus?.();
}

async function openSource(ui, source, options) {
  const locate = text => {
    const matches = sourcesInNote(text).filter(entry => sourceKey(entry) === sourceKey(source));
    if (matches.length !== 1) return null;
    const match = matches[0];
    const start = text.indexOf(match.text, match.start);
    return { start: start >= match.start && start < match.end ? start : match.start, end: match.end };
  };
  const { entry, issue } = await ui.sources.resolve(source, options);
  if (!entry) throw Error(issue);
  if (entry.note) return ui.openNoteExcerpt(entry);
  if (entry.poolId) return ui.openPool(entry.poolId);
  await openNoteAt(ui.plugin, entry.file, locate);
}

function addSourceActions(tools, card, onSource, ui) {
  const sources = new Map();
  for (const material of card.materials) {
    if (material.source) sources.set(sourceKey(material.source), material);
  }
  let first;
  for (const material of sources.values()) {
    const { source } = material;
    const sameKind = [...sources.values()].filter(value => value.source.kind === source.kind).length;
    const context = sameKind > 1 ? ' · ' + displayName(source) : '';
    const label = source.kind === 'obsidian' ? '回原笔记' : '查' + sourceLabels[source.kind] + '出处';
    const activate = () => onSource(source, material, trigger);
    const trigger = ui ? makeReviewTool(ui, tools, label + context, activate, 'source', { bind: !first })
      : button(tools, label + context, activate, false, source.kind === 'wanderread' ? 'book-open' : 'quote');
    first ??= trigger;
  }
  return first;
}

async function openDraft(plugin, card) {
  const file = plugin.app.vault.getAbstractFileByPath(card.file);
  if (!(file instanceof TFile)) throw Error('找不到原稿所在笔记。');
  await openNoteAt(plugin, file, text => findDraft(text, card.draft));
}

async function saveAnnotation(plugin, card, note, previous) {
  const { vault } = plugin.app;
  const file = vault.getAbstractFileByPath(card.file);
  if (!(file instanceof TFile)) throw Error('找不到原稿所在笔记。');
  await vault.process(file, text => {
    clean(plugin, file, text);
    const current = parseCards(text, file.path).filter(value => value.id === card.id);
    if (current.length !== 1 || current[0].hash !== card.hash) throw Error('原稿中的练习已修改，请重新打开。');
    return annotateDraft(text, current[0], note, previous);
  });
  new Notice('核查批注已留在稿件段落后。');
}

async function fromResearchNote(ui, context, open) {
  const { app } = ui.plugin;
  const file = context?.file || app.workspace.getActiveFile();
  if (!(file instanceof TFile) || file.extension !== 'md') throw Error('请打开摘录笔记或稿件。');
  if (file.stat.size > noteLimit) throw Error('这份笔记超过 12 MB，请在较短的笔记中留题。');
  const view = app.workspace.getActiveViewOfType(MarkdownView);
  const editor = context?.editor || (view?.file?.path === file.path && view.getMode?.() !== 'preview' ? view.editor : null);
  const text = editor?.getValue() ?? await app.vault.read(file);
  const sources = sourcesInNote(text);
  if (editor) {
    const from = editor.posToOffset(editor.getCursor('from'));
    const to = editor.posToOffset(editor.getCursor('to'));
    const focused = sources.find(entry => from >= entry.start && to <= entry.end);
    if (focused) return open(file, { source: sourceMaterial(focused, file, editor.getSelection()) });
    const draft = draftCapture(text, from, to, editor.getSelection());
    if (draft) return open(file, { draft });
  }
  const create = entry => open(file, { source: sourceMaterial(entry, file) });
  if (sources.length === 1) return create(sources[0]);
  if (sources.length) return new ChooseSource(ui.plugin, sources, create).open();
  open(file, {});
}

function createResearch(ui, context) {
  const file = context?.file || ui.plugin.app.workspace.getActiveFile();
  if (file instanceof TFile && ui.authorForms.get(file)?.has('new')) return Promise.resolve(openAuthor(ui, file));
  return fromResearchNote(ui, context, (file, captured) => openAuthor(ui, file, captured));
}

function createFollowUp(ui, context) {
  return fromResearchNote(ui, context, (file, { source, draft }) => {
    const entry = { id: randomUUID(), file: file.path, claim: draft?.excerpt.slice(0, 2000) || '', question: '', when: 'note' };
    if (source?.text.trim()) entry.material = { text: source.text.slice(0, 3000), source: source.source };
    if (draft) entry.draft = { excerpt: entry.claim, ...(draft.paragraph?.block ? { block: draft.paragraph.block } : {}) };
    new FollowUpEditor(ui, entry, { file }).open();
  });
}

function openExcerptFollowUp(ui, excerpt, onClosed) {
  const { file } = excerpt;
  const material = sourceMaterial(excerpt, file);
  material.text = material.text.slice(0, 3000);
  if (!material.text.trim()) throw Error('这条摘录没有可回看的内容。');
  const known = ui.engine.followUps.find(entry => !entry.linked && !entry.draft && !entry.recheck && entry.material
    && sourceKey(entry.material.source) === sourceKey(material.source));
  const entry = known
    ? { ...known, file: file.path, material: { ...known.material, source: material.source } }
    : { id: randomUUID(), file: file.path, claim: '', question: '', when: 'note', material };
  new FollowUpEditor(ui, entry, { file, onClosed, existing: Boolean(known) }).open();
}

function openDraftEvidenceFollowUp(ui, file, draft, material, text) {
  const { uses, rechecks } = readDraftEvidence(text);
  const completed = appliedFollowUps(uses);
  const known = ui.engine.followUps.find(entry => !entry.linked && entry.file === file.path
    && entry.draft?.excerpt === draft.excerpt && entry.draft.block === draft.block
    && entry.material && sourceKey(entry.material.source) === sourceKey(material.source) && followUpOutstanding(completed, rechecks, entry));
  const entry = known || { id: randomUUID(), file: file.path, claim: draft.excerpt, question: '', when: 'note', draft, material };
  new FollowUpEditor(ui, entry, { file, existing: Boolean(known) }).open();
}

async function editResearch(ui, path, id) {
  const { vault } = ui.plugin.app;
  const file = vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) throw Error('找不到这条练习所在的笔记。');
  const text = await vault.read(file);
  clean(ui.plugin, file, text);
  const matches = parseCards(text, path).filter(entry => entry.id === id && entry.version === 2);
  if (matches.length !== 1) throw Error('无法唯一定位这条练习。');
  const record = matches[0];
  openAuthor(ui, file, { record, raw: text.slice(record.start, record.end) });
}

function showResearchCard(ui, card, element, path) {
  element.addClass('pfr-card-preview', 'pfr-research-preview');
  element.createEl('p', { text: card.claim, cls: 'pfr-claim' });
  const actions = element.createDiv({ cls: 'pfr-source-actions' });
  button(actions, '编辑科研判断', () => editResearch(ui, path, card.id));
  addSourceActions(actions, card, source => openSource(ui, source));
  const saved = ui.engine.data.cards[card.id];
  if (saved?.suspended) button(actions, '恢复复习', async () => {
    await ui.engine.suspend(card, false);
    new Notice('这条判断已恢复复习。');
  });
}

module.exports = { ResearchSession, createResearch, createFollowUp, openExcerptFollowUp, showResearchCard, noteLimit,
  pendingItems, activeFollowUps, relatedResearchCard, relatedPending, followUpTitle, authorPool, openSource, openNoteAt, openDraftEvidenceFollowUp };
