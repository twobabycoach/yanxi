// SPDX-License-Identifier: MPL-2.0
const { randomUUID } = require('./runtime.cjs');
const { assistRoute, sameAssistRoute } = require('./cloud-review-assist.cjs');
const { answerAssessments } = require('./local-review-assist.cjs');
const { button, iconLabel } = require('./review-view.cjs');
const { studyHint, hintLimit, recallFrames, recallFrame } = require('./research-record.cjs');

function modelSuggestion(group, heading, input, { label, waiting, source, watch = input, readContext, request, onApply }) {
  const candidate = group.createDiv({ cls: 'pfr-local-suggestion' });
  candidate.hidden = true;
  const caption = candidate.createDiv({ cls: 'pfr-suggestion-heading' });
  caption.createEl('p', { text: source });
  const proposed = candidate.createEl('p', { cls: 'pfr-local-question' });
  const status = group.createEl('p', { cls: 'pfr-inline-status', attr: { role: 'status' } });
  let pending = null;
  let suggestion = null;
  const snapshot = () => JSON.stringify([input.value, readContext()]);

  const apply = button(caption, '采用这句', () => {
    if (input.disabled || !suggestion || snapshot() !== suggestion.original) return;
    input.value = suggestion.text;
    input.focus();
    onApply?.();
    candidate.hidden = true;
    status.textContent = '';
    suggestion = null;
  }, false, 'corner-down-left');

  function update() {
    if (!suggestion) return;
    apply.disabled = snapshot() !== suggestion.original;
    status.textContent = apply.disabled ? '内容已改动，可以重新拟一句。' : '';
  }
  watch.addEventListener('input', update);
  watch.addEventListener('change', update);

  function cancel() {
    pending?.abort();
    pending = null;
    suggestion = null;
    candidate.hidden = true;
    generateLabel.textContent = label;
    status.textContent = '';
  }

  const generate = button(heading, label, async () => {
    if (pending) { cancel(); return; }
    const controller = new AbortController();
    const original = snapshot();
    pending = controller;
    suggestion = null;
    candidate.hidden = true;
    generateLabel.textContent = '停止';
    status.textContent = waiting;
    try {
      const text = await request(readContext(), controller.signal);
      if (pending !== controller) return;
      suggestion = { text, original };
      proposed.textContent = text;
      candidate.hidden = false;
      update();
    } catch (error) {
      if (pending === controller) status.textContent = error.message;
    } finally {
      if (pending === controller) {
        pending = null;
        generateLabel.textContent = label;
      }
    }
  });
  const generateLabel = iconLabel(generate, 'sparkles', label);
  return cancel;
}

function assistance(ui, group, operation, localLabel, cloudLabel, dataLabel) {
  const route = assistRoute(ui);
  if (route.mode === 'off') return null;
  if (!route.ready) {
    group.createEl('p', { cls: 'pfr-context pfr-assist-destination', text: '在研习设置填好云端地址、模型和密钥后即可使用。' });
    return null;
  }
  const cloud = route.mode === 'cloud';
  if (cloud) group.createEl('p', { cls: 'pfr-context pfr-assist-destination', text: '点击后将' + dataLabel + '发送到 ' + route.name + '（' + route.host + '）' });
  return {
    label: cloud ? cloudLabel : localLabel,
    source: cloud ? route.name + ' 建议' : '本地模型建议',
    request: async (context, signal) => {
      if (!sameAssistRoute(route, assistRoute(ui))) throw Error('AI 配置已更新，请重新打开当前编辑。');
      const result = await route.client[operation](route.options, context, signal);
      if (operation === 'assessAnswer') return result;
      return operation === 'suggestHint' ? result.hint : result.question;
    }
  };
}

function questionField(parent, ui, { label, rows, placeholder, value = '', limit = 1500, purpose, readContext, watch, onApply }) {
  const group = parent.createDiv({ cls: 'pfr-question-editor' });
  const heading = group.createDiv({ cls: 'pfr-question-heading' });
  const id = 'pfr-question-' + randomUUID();
  heading.createEl('label', { text: label, attr: { for: id } });
  const input = rows ? group.createEl('textarea', { attr: { id, rows, maxlength: String(limit), placeholder } })
    : group.createEl('input', { attr: { id, type: 'text', maxlength: String(limit), placeholder } });
  input.value = value;
  const assist = purpose === 'review'
    ? assistance(ui, group, 'suggestReviewQuestion', '本地拟题', '云端拟题', '当前问题、摘录及旁注')
    : assistance(ui, group, 'suggest', '本地拟一句', '云端拟一句', '当前句子和核对材料');
  if (!assist) return { input };

  const cancel = modelSuggestion(group, heading, input, {
    ...assist, waiting: '正在拟一句，你可以继续写。', watch,
    readContext: () => ({ ...readContext(), question: input.value }),
    onApply
  });
  return { input, cancel };
}

function hintField(parent, ui, { value = '', label = '复习提示', limit = hintLimit, watch = parent,
  dataLabel = '你写的题答和相关材料', readContext, onApply } = {}) {
  const drawer = parent.createEl('details', { cls: 'pfr-author-hint' });
  const summary = drawer.createEl('summary');
  const group = drawer.createDiv({ cls: 'pfr-question-editor' });
  const heading = group.createDiv({ cls: 'pfr-question-heading' });
  const id = 'pfr-hint-' + randomUUID();
  heading.createEl('label', { text: '卡住时给一条线索', attr: { for: id } });
  const input = group.createEl('input', { attr: {
    id, type: 'text', maxlength: String(limit), placeholder: '一个联想、类比或小情境，留一点给自己想'
  } });
  input.value = studyHint(value);
  const update = () => summary.setText(input.value.trim() ? label + ' · 已填写' : label);
  input.addEventListener('input', update);
  update();
  const assist = assistance(ui, group, 'suggestHint', '本地拟提示', '云端拟提示', dataLabel);
  const cancel = assist && modelSuggestion(group, heading, input, {
    ...assist, waiting: '正在拟一条线索，你可以继续写。', watch, readContext,
    onApply: () => { update(); onApply?.(); }
  });
  return { drawer, input, cancel, setValue: next => { input.value = next; update(); } };
}

function recallAuthorFields(parent, ui, { text, comment, onChange }) {
  const area = parent.createDiv({ cls: 'pfr-recall-fields' });
  const picker = area.createEl('details', { cls: 'pfr-frame-picker' });
  const summary = picker.createEl('summary');
  const caption = iconLabel(summary, 'layers', '框架回忆');
  const choices = picker.createDiv({ cls: 'pfr-frame-options', attr: { role: 'group', 'aria-label': '要回忆的结构' } });
  let frame = '';
  const context = () => ({ frame, materials: [text], comment });
  const question = questionField(area, ui, { label: '问题', rows: '2', limit: 420, purpose: 'review', watch: area,
    placeholder: '这段里哪一点值得记住？', readContext: context, onApply: onChange });
  const answerLabel = area.createEl('label', { cls: 'pfr-field', text: '我的回答' });
  const answer = answerLabel.createEl('textarea', { attr: { rows: '3', maxlength: '1600', placeholder: '合上原文，用自己的话写一句，复习时和自己对照。' } });
  const hint = hintField(area, ui, {
    readContext: () => ({ ...context(), question: question.input.value, answer: answer.value })
  });
  const cancel = () => { question.cancel?.(); hint.cancel?.(); };
  const options = new Map();
  for (const [id, info] of Object.entries(recallFrames)) {
    const option = button(choices, info.label, () => {
      if (answer.disabled) return;
      cancel();
      frame = frame === id ? '' : id;
      const selected = recallFrame(frame);
      caption.textContent = selected?.label || '框架回忆';
      question.input.setAttribute('placeholder', selected?.question || '这段里哪一点值得记住？');
      answer.setAttribute('placeholder', selected?.answer || '合上原文，用自己的话写一句，复习时和自己对照。');
      for (const [key, control] of options) control.setAttribute('aria-pressed', String(frame === key));
      question.input.focus();
    });
    option.setAttribute('aria-pressed', 'false');
    options.set(id, option);
  }
  return { question: question.input, answer, hint: hint.input, frame: () => frame, cancel };
}

function showStudyHint(parent, values, onUse) {
  const hints = values.map(studyHint).filter(Boolean);
  if (!hints.length) return;
  const drawer = parent.createEl('details', { cls: 'pfr-study-hint' });
  iconLabel(drawer.createEl('summary'), 'lightbulb', '看提示');
  for (const hint of hints) drawer.createEl('p', { text: hint });
  if (onUse) drawer.addEventListener('toggle', () => { if (drawer.open) onUse(); });
  return drawer;
}

function reviewAnswerField(parent, placeholder) {
  const label = parent.createEl('label', { cls: 'pfr-field pfr-review-answer-field' });
  label.createSpan({ text: '这次怎么答' });
  return label.createEl('textarea', { attr: { rows: '2', maxlength: '1600', placeholder } });
}

function answerComparison(parent, ui, { question, reference, answer }) {
  if (!answer.trim()) return;
  const group = parent.createDiv({ cls: 'pfr-answer-comparison' });
  const header = group.createDiv({ cls: 'pfr-question-heading' });
  const assist = assistance(ui, group, 'assessAnswer', '本地对照', '云端对照', '问题、你的参考答案和本次作答');
  if (!assist) return;
  const feedback = group.createDiv({ cls: 'pfr-answer-feedback', attr: { role: 'status' } });
  feedback.hidden = true;
  let pending, finished = false;
  const cancel = () => {
    if (!pending) return;
    pending.abort();
    pending = null;
    feedback.hidden = true;
    caption.setText(assist.label);
  };
  const control = button(header, '', async () => {
    if (finished) return;
    if (pending) { cancel(); return; }
    const job = pending = new AbortController();
    caption.setText('停止对照');
    feedback.hidden = false;
    feedback.setText('正在比对回答中的意思和要点…');
    try {
      const comparison = await assist.request({ question, reference, answer }, job.signal);
      if (job !== pending) return;
      finished = true;
      feedback.empty();
      feedback.createEl('strong', { text: answerAssessments[comparison.status] });
      feedback.createEl('p', { text: comparison.note });
      control.disabled = true;
    } catch (error) {
      if (job === pending) feedback.setText(error.message);
    } finally {
      if (job === pending) {
        pending = null;
        caption.setText(finished ? assist.source : assist.label);
      }
    }
  });
  const caption = iconLabel(control, 'sparkles', assist.label);
  return cancel;
}

module.exports = { questionField, hintField, showStudyHint, recallAuthorFields, reviewAnswerField, answerComparison };
