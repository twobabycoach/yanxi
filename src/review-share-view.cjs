// SPDX-License-Identifier: MPL-2.0
const { Modal, SuggestModal } = require('obsidian');
const { isMobile, randomUUID } = require('./runtime.cjs');
const { button, iconLabel } = require('./review-view.cjs');
const { studyRows } = require('./review-round.cjs');
const { cardKind, shareText, shareContent, shareSourceFields, shareCardFields, shareFooter } = require('./review-share.cjs');
const { templates, cardFormats, renderShareCard, paintTemplateThumbnail } = require('./review-share-layout.cjs');

function pngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('图片生成失败，请重试。')), 'image/png');
  });
}

async function copyImage(win, png) {
  if (win.ClipboardItem && win.navigator.clipboard?.write) {
    try { await win.navigator.clipboard.write([new win.ClipboardItem({ 'image/png': png })]); return; }
    catch (_) { /* Some Obsidian releases only provide the desktop clipboard. */ }
  }
  const blob = await png;
  if (isMobile) throw Error('暂时无法复制图片，请点「存到库中」。');
  try {
    const { Buffer } = require('buffer');
    const { clipboard, nativeImage } = require('electron');
    const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
    if (image.isEmpty()) throw Error('PNG is empty');
    clipboard.writeImage(image);
  } catch (_) { throw Error('暂时无法复制图片，可以保存为 PNG。'); }
}

async function saveImage(win, png, filename, plugin) {
  const blob = await png;
  if (isMobile) {
    const path = '研习/分享卡/' + filename.replace(/\.png$/, '-' + randomUUID().slice(0, 8) + '.png');
    try {
      await plugin.folders(path);
      await plugin.app.vault.createBinary(path, await blob.arrayBuffer());
    } catch (_) { throw Error('保存失败，请检查笔记库的写入权限和可用空间。'); }
    return '已保存至 ' + path;
  }
  let remote;
  try {
    const electron = require('@electron/remote');
    if (electron.dialog?.showSaveDialog) remote = electron;
  } catch (_) { /* Older desktop releases may not expose a native save dialog. */ }
  if (remote) {
    const { join } = require('path');
    const { writeFile } = require('fs/promises');
    const { Buffer } = require('buffer');
    const { canceled, filePath } = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), {
      title: '保存知识卡', defaultPath: join(remote.app.getPath('downloads'), filename),
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    });
    if (canceled || !filePath) return '';
    try { await writeFile(filePath, Buffer.from(await blob.arrayBuffer())); }
    catch (_) { throw Error('无法写入这个位置，请选择其他文件夹。'); }
    return 'PNG 已保存';
  }
  const url = win.URL.createObjectURL(blob);
  const anchor = win.document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  win.document.body.append(anchor);
  anchor.click();
  anchor.remove();
  win.setTimeout(() => win.URL.revokeObjectURL(url), 30000);
  return '已开始下载 PNG';
}

class ShareCardModal extends Modal {
  constructor(ui, card, done) {
    super(ui.plugin.app);
    Object.assign(this, { ui, card, done });
    this.cardText = shareContent(card);
    this.selected = new Set();
    this.layout = Object.hasOwn(templates, ui.shareLayout) ? ui.shareLayout : 'paper';
    this.format = Object.hasOwn(cardFormats, ui.shareFormat) ? ui.shareFormat : 'portrait';
    this.sourceFields = [];
    this.cardFields = shareCardFields(card, ui.engine.data.cards[card.id]);
  }
  onOpen() {
    this.modalEl.addClass('pfr-research-modal', 'pfr-compact-modal', 'pfr-share-modal');
    iconLabel(this.titleEl, 'share', '分享知识卡');
    const body = this.contentEl.createDiv({ cls: 'pfr-share-body' });
    const stage = body.createDiv({ cls: 'pfr-share-stage' });
    const tools = stage.createDiv({ cls: 'pfr-share-preview-tools' });
    this.zoom = button(tools, '放大预览', () => {
      const expanded = this.preview.dataset.expanded !== 'true';
      this.preview.dataset.expanded = String(expanded);
      this.zoom.setAttribute('aria-pressed', String(expanded));
      this.zoom.title = expanded ? '恢复整张预览' : '放大后可滚动阅读';
      this.preview.scrollTo(0, 0);
    }, false, 'zoom-in');
    this.zoom.setAttribute('aria-pressed', 'false');
    this.zoom.title = '放大后可滚动阅读';
    this.preview = stage.createDiv({ cls: 'pfr-share-preview',
      attr: { 'aria-label': '知识卡预览', role: 'region', tabindex: '0' } });
    this.caption = stage.createSpan({ attr: { id: 'pfr-shared-text-' + randomUUID(), hidden: '' } });
    this.canvas = this.preview.createEl('canvas', { attr: { role: 'img', 'aria-labelledby': this.caption.id } });
    const sidebar = body.createEl('aside', { cls: 'pfr-share-options' });
    const formats = sidebar.createDiv({ cls: 'pfr-share-format', attr: { role: 'group', 'aria-label': '画幅' } });
    formats.createSpan({ text: '画幅' });
    const choices = Object.entries(cardFormats).map(([key, label]) => {
      const choice = button(formats, label, () => {
        if (key === this.format) return;
        this.format = this.ui.shareFormat = key;
        for (const [name, control] of choices) control.setAttribute('aria-pressed', String(name === key));
        for (const [name, , thumbnail] of buttons) paintTemplateThumbnail(thumbnail, name, this.format);
        this.paint();
        this.preview.scrollTo(0, 0);
      });
      choice.setAttribute('aria-pressed', String(key === this.format));
      choice.setAttribute('title', key === 'portrait' ? '4:5 起，长卡随文字延伸' : '按题答与出处内容定高度');
      return [key, choice];
    });
    sidebar.createEl('h3', { text: '卡面版式' });
    const layouts = sidebar.createDiv({ cls: 'pfr-share-layouts', attr: { role: 'group', 'aria-label': '卡面版式' } });
    const buttons = Object.entries(templates).map(([key, template]) => {
      const control = button(layouts, '', () => {
        if (key === this.layout) return;
        this.layout = this.ui.shareLayout = key;
        for (const [name, button] of buttons) button.setAttribute('aria-pressed', String(name === key));
        this.paint();
        this.preview.scrollTo(0, 0);
      });
      const thumbnail = control.createEl('canvas', { cls: 'pfr-share-thumbnail', attr: { 'aria-hidden': 'true' } });
      paintTemplateThumbnail(thumbnail, key, this.format);
      control.createSpan({ text: template.name });
      control.setAttribute('aria-pressed', String(key === this.layout));
      return [key, control, thumbnail];
    });
    this.sources = sidebar.createEl('section', { cls: 'pfr-share-fields', attr: { 'aria-label': '附上出处' } });
    this.sources.createEl('h3', { text: '附上出处' });
    this.sourceChoices = this.sources.createDiv();
    this.sourceChoices.createEl('p', { cls: 'pfr-context', text: '正在读取出处…' });
    const extras = sidebar.createEl('details', { cls: 'pfr-share-extras' });
    extras.createEl('summary', { text: '卡片信息' });
    for (const field of this.cardFields) this.field(extras, field);

    const footer = this.contentEl.createDiv({ cls: 'pfr-share-footer' });
    this.status = footer.createEl('span', { cls: 'pfr-context', attr: { role: 'status' } });
    const actions = footer.createDiv({ cls: 'pfr-research-actions' });
    this.save = button(actions, isMobile ? '存到库中' : '保存 PNG', () => this.export('save'), false, 'download');
    this.primary = button(actions, '复制图片', () => this.export(this.shareFile ? 'share' : 'copy'), true, 'copy');
    this.paint();
    if (!isMobile) this.primary.focus();
    this.loadSources();
  }
  async loadSources() {
    let error = false;
    try { this.sourceFields = await shareSourceFields(this.ui, this.card); }
    catch (_) { error = true; }
    if (this.closed) return;
    this.sourceChoices.empty();
    for (const field of this.sourceFields) this.field(this.sourceChoices, field);
    if (this.cardText.basis) this.field(this.sourceChoices, ['basis', '判断依据']);
    if (!this.sourceFields.length && !this.cardText.basis) {
      this.sourceChoices.createEl('p', { cls: 'pfr-context', text: error ? '出处暂时读不到。' : '这张卡没有记录出处。' });
    }
  }
  field(parent, [key, label]) {
    const row = parent.createEl('label', { cls: 'pfr-share-field' });
    const check = row.createEl('input', { attr: { type: 'checkbox' } });
    row.createSpan({ text: label });
    check.addEventListener('change', () => {
      if (check.checked) this.selected.add(key);
      else this.selected.delete(key);
      this.paint();
    });
  }
  summary() {
    const dimensions = `${this.canvas.width} × ${this.canvas.height} px`;
    return dimensions + (this.selected.size ? ' · 附 ' + this.selected.size + ' 项' : ' · 仅问答');
  }
  paint() {
    const fields = shareFooter([...this.sourceFields, ...this.cardFields], this.selected);
    const basis = this.selected.has('basis');
    try {
      renderShareCard(this.canvas, this.cardText, fields, this.layout, basis, this.format, { mobile: isMobile });
      const { prompt, question, decision, answer } = this.cardText;
      this.caption.textContent = ['问题', prompt, question, '答案', decision, answer, basis && this.cardText.basis,
        ...Object.values(fields)].filter(Boolean).join('\n');
      this.previewError = false;
      this.status.textContent = this.summary();
    } catch (error) {
      this.previewError = true;
      this.status.textContent = error.message;
    }
    this.canvas.hidden = this.previewError;
    this.zoom.disabled = this.previewError;
    this.shareFile = this.preparing = null;
    if (isMobile && !this.previewError) this.prepareMobileImage();
    this.updateActions();
  }
  filename() {
    return '研习知识卡-' + templates[this.layout].name + (this.format === 'portrait' ? '-竖版' : '') + '.png';
  }
  updateActions() {
    this.primary.disabled = this.save.disabled = !!(this.previewError || this.preparing || this.exporting);
    if (!isMobile) return;
    const win = this.canvas.ownerDocument.defaultView;
    const share = this.shareFile || this.preparing;
    this.primary.hidden = !(share || (win.ClipboardItem && win.navigator.clipboard?.write));
    iconLabel(this.primary, share ? 'share' : 'copy', share ? '分享图片' : '复制图片');
    this.save.classList.toggle('mod-cta', this.primary.hidden);
  }
  async prepareMobileImage() {
    const win = this.canvas.ownerDocument.defaultView;
    const { navigator } = win;
    if (!win.File || !navigator.share || !navigator.canShare) return;

    // WebKit needs the share call in the original tap. Encode before enabling
    // the button and discard results from a previous layout or field selection.
    const pending = this.preparing = pngBlob(this.canvas);
    try {
      const blob = await pending;
      if (this.preparing !== pending) return;
      const file = new win.File([blob], this.filename(), { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) this.shareFile = file;
    } catch (_) { /* A fresh PNG can still be generated on save. */ }
    finally {
      if (this.preparing === pending) {
        this.preparing = null;
        this.updateActions();
      }
    }
  }
  async export(action) {
    if (this.exporting || this.previewError || this.preparing || this.closed) return;
    this.exporting = true;
    this.primary.disabled = this.save.disabled = true;
    this.status.textContent = action === 'share' ? '正在分享…' : '正在生成 PNG…';
    try {
      const win = this.canvas.ownerDocument.defaultView;
      let message;
      if (action === 'share') {
        try {
          await win.navigator.share({ files: [this.shareFile] });
          message = '已分享图片';
        } catch (error) {
          if (error.name !== 'AbortError') throw Error('系统分享暂时不可用，请点「存到库中」。');
        }
      } else if (action === 'copy') {
        await copyImage(win, pngBlob(this.canvas));
        message = '图片已复制';
      } else {
        message = await saveImage(win, this.shareFile || pngBlob(this.canvas), this.filename(), this.ui.plugin);
      }
      if (!this.closed) this.status.textContent = message || this.summary();
    } catch (error) {
      if (!this.closed) this.status.textContent = error.message;
    } finally {
      this.exporting = false;
      if (!this.closed) this.updateActions();
    }
  }
  onClose() {
    this.closed = true;
    this.preparing = this.shareFile = null;
    if (isMobile) for (const canvas of this.contentEl.querySelectorAll('canvas')) canvas.width = 0;
    this.contentEl.empty();
    this.done();
  }
}

class ShareCardPicker extends SuggestModal {
  constructor(ui, cards) {
    super(ui.plugin.app);
    this.ui = ui;
    this.rows = studyRows(cards, ui.engine.pool).sort((a, b) => (Date.parse(b.card.created) || 0) - (Date.parse(a.card.created) || 0));
    this.setPlaceholder('搜索要分享的卡片');
    this.emptyStateText = '没有找到匹配的卡片';
  }
  getSuggestions(query) {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return this.rows;
    return this.rows.filter(({ card, documentTitle }) => {
      const corpus = [card.claim || card.question, card.answer?.reason || card.answer, documentTitle].join('\n').toLowerCase();
      return terms.every(term => corpus.includes(term));
    });
  }
  renderSuggestion({ card, documentTitle }, el) {
    el.createDiv({ cls: 'pfr-share-result', text: shareText(card.claim || card.question).replace(/\s+/g, ' ').slice(0, 140) });
    el.createDiv({ cls: 'pfr-context', text: cardKind(card) + ' · ' + documentTitle });
  }
  onChooseSuggestion({ card }) { openCardShare(this.ui, card); }
}

function openCardShare(ui, card) {
  return new Promise(done => new ShareCardModal(ui, card, done).open());
}

function chooseCardToShare(ui, cards) { new ShareCardPicker(ui, cards).open(); }

module.exports = { chooseCardToShare, openCardShare };
