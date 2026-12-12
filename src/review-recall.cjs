// SPDX-License-Identifier: MPL-2.0
const { setIcon } = require('obsidian');
const { isMobile } = require('./runtime.cjs');
const { Rating, recallGrades } = require('./review-engine.cjs');
const { sourceLabels, recallFrame } = require('./research-record.cjs');
const { clozeLine, clozeHints } = require('./review-pool.cjs');
const { button, render } = require('./review-view.cjs');
const { showStudyHint, reviewAnswerField, answerComparison } = require('./review-assist-view.cjs');
const { openCardShare } = require('./review-share-view.cjs');
const { reviewGamepad, gamepadBindings, gamepadButtonName } = require('./review-gamepad.cjs');
const { saveWithReviewFeedback } = require('./review-feedback.cjs');
const { keycapPalette } = require('./review-theme.cjs');

const recallIcons = { missed: ['rotate-ccw', 'red'], partial: ['circle-dashed', 'gold'], wrong: ['shuffle', 'pink'],
  assisted: ['lightbulb', 'blue'], effortful: ['mountain', 'teal'], recalled: ['check', 'green'], fluent: ['sparkles', 'violet'] };
const toolFaces = { skip: ['skip-forward', 'blue'], pause: ['pause', 'gold'], source: ['book-open', 'teal'],
  share: ['share', 'violet'], edit: ['file-pen-line', 'pink'] };
const gamepadEnabled = ui => ui.plugin.settings?.[isMobile ? 'mobileReviewGamepad' : 'reviewGamepad'] === true;
const buttonSkin = ui => ui.plugin.settings?.reviewButtonStyle === 'simple' ? 'simple' : 'gamepad';

function capIcon(control, [icon, color]) {
  control.setAttribute('data-key-tone', color);
  setIcon(control.createSpan({ cls: 'pfr-rating-key', attr: { 'aria-hidden': 'true' } }), icon);
}

function makeReviewTool(ui, parent, title, action, kind, { bind = true } = {}) {
  const control = button(parent, '', action);
  control.addClass('pfr-card-tool');
  control.setAttribute('data-keys', keycapPalette(ui.plugin.settings?.reviewKeycapPalette));
  control.setAttribute('data-style', buttonSkin(ui));
  capIcon(control, toolFaces[kind]);
  control.createSpan({ text: title });
  if (bind && gamepadEnabled(ui) && kind !== 'edit') {
    const value = gamepadBindings(ui.plugin.settings.reviewGamepadBindings)[kind];
    control.createEl('kbd', { cls: 'pfr-pad-shortcut', text: gamepadButtonName(value) });
  }
  return control;
}

function stopReviewInput(modal) {
  modal.reviewPad?.stop();
  modal.ui.reviewPads?.delete(modal.reviewPad);
  modal.reviewPad = null;
}

function clearReviewInput(modal) {
  stopReviewInput(modal);
  modal.reviewInput = null;
}

function startReviewInput(modal) {
  if (!modal.reviewInput || modal.reviewPad || !gamepadEnabled(modal.ui)) return;
  modal.reviewPad = reviewGamepad(modal, modal.reviewInput);
  (modal.ui.reviewPads ??= new Set()).add(modal.reviewPad);
}

function setReviewInput(modal, parent, { reveal, ratings, hint, skip, pause, source, share }) {
  if (!modal || !gamepadEnabled(modal.ui)) return;
  clearReviewInput(modal);
  const help = parent.createDiv({ cls: 'pfr-gamepad-guide', attr: { role: 'status' } });
  setIcon(help.createSpan({ cls: 'pfr-ui-icon', attr: { 'aria-hidden': 'true' } }), 'gamepad-2');
  const status = help.createSpan();
  const messages = {
    waiting: '按一下已配对手柄以连接研习',
    ready: '左摇杆或方向键选评级 · ' + gamepadButtonName(gamepadBindings(modal.ui.plugin.settings.reviewGamepadBindings).confirm) + '翻面或确认',
    unsupported: '当前手柄或窗口不支持标准映射'
  };
  modal.reviewInput = { reveal, ratings: () => [...ratings.querySelectorAll('button')], hint, skip, pause, source, share,
    bindings: () => modal.ui.plugin.settings.reviewGamepadBindings,
    enabled: () => gamepadEnabled(modal.ui),
    isBusy: () => modal.closed || modal.busy || modal.screen?.hidden || modal.finished,
    onStatus: state => status.setText(messages[state] || '') };
  startReviewInput(modal);
}

function interval(due, now) {
  const minutes = Math.max(0, (new Date(due) - now) / 60000);
  if (minutes < 60) return Math.max(1, Math.round(minutes)) + ' 分钟';
  if (minutes < 1440) return (minutes / 60).toFixed(1) + ' 小时';
  return (minutes / 1440).toFixed(1) + ' 天';
}

function ratingButtons(ui, parent, card, rate, { hintSeen = false, answerStart } = {}) {
  const now = new Date();
  const outcomes = new Map(ui.engine.preview(card, now).map(item => [item.grade, item.card]));
  const skin = buttonSkin(ui);
  const scale = parent.createDiv({ cls: 'pfr-recall-scale', attr: { role: 'group', tabindex: '-1', 'aria-label': '请选择本次回忆情况',
    'data-style': skin, 'data-keys': keycapPalette(ui.plugin.settings?.reviewKeycapPalette) } });
  const failed = [['missed', '没想起'], ['partial', '只想起一部分'], ['wrong', '想起来但答错']];
  if (hintSeen) failed.push(['assisted', '提示后答对']);
  const again = outcomes.get(Rating.Again);
  const groups = [
    [again ? '再练 · ' + interval(again.dueAt, now) + '后' : '再练', failed, false],
    ['独立答对', [['effortful', '费力答对'], ['recalled', '想起来了'], ['fluent', '轻松答对']], true]
  ];
  for (const [label, choices, showIntervals] of groups) {
    const group = scale.createDiv({ cls: 'pfr-recall-grade-group' });
    group.createEl('p', { cls: 'pfr-context', text: label });
    const actions = group.createDiv({ cls: 'pfr-rating', attr: { role: 'group', 'aria-label': label } });
    for (const [outcome, title] of choices) {
      const grade = recallGrades[outcome], next = outcomes.get(grade);
      const control = button(actions, title, async () => {
        const controls = scale.querySelectorAll('button');
        controls.forEach(item => { item.disabled = true; });
        try { await rate(grade, { outcome, hintSeen }); }
        finally { controls.forEach(item => { item.disabled = false; }); }
      });
      control.empty();
      if (skin === 'gamepad') capIcon(control, recallIcons[outcome]);
      const caption = control.createSpan({ cls: 'pfr-rating-label' });
      caption.createSpan({ text: title });
      if (showIntervals && next) caption.createSpan({ cls: 'pfr-grade-interval', text: interval(next.dueAt, now) });
    }
  }
  scale.focus({ preventScroll: true });
  // Only move a long page enough to show where the answer starts. Reaching
  // the buttons must not scroll past the explanation or the revealed cloze.
  if (isMobile && answerStart) answerStart.ownerDocument?.defaultView?.requestAnimationFrame(() => {
    if (!answerStart.isConnected) return;
    const viewport = answerStart.closest('.modal-content')?.getBoundingClientRect();
    if (!viewport) return;
    const answer = answerStart.getBoundingClientRect();
    if (answer.top < viewport.top || answer.bottom > viewport.bottom || scale.getBoundingClientRect().bottom > viewport.bottom) {
      answerStart.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
  });
}

async function recallEdit(ui, content, card, { run, refresh, skip }) {
  content.createEl('h3', { text: '这张卡的内容改过了' });
  await render(ui.plugin, card.question, content.createDiv(), card.file);
  content.createEl('p', { text: '你可以沿用原来的历史，或按改过的内容重新学习。', cls: 'pfr-muted' });
  const actions = content.createDiv({ cls: 'pfr-research-actions' });
  const accept = reset => run(async () => {
    const { indexed, current } = await ui.cardForRating(card.id, card.hash, 1);
    await ui.engine.acceptEdit(current, reset);
    await refresh(indexed);
  });
  button(actions, '保留原复习历史', () => accept(false));
  button(actions, '按新卡重新学习', () => accept(true));
  button(actions, '这次先跳过', () => run(skip));
}

async function presentRecall(ui, content, card, { modal, run, advance, lookup, end, setCancel, share = () => openCardShare(ui, card) }) {
  const { engine } = ui;
  const { revision } = engine.status(card);
  const frame = recallFrame(card.frame);
  const origin = card.poolId && engine.data.pool[card.poolId];
  const reference = origin ? [sourceLabels[origin.kind], origin.title, origin.locator].filter(Boolean).join(' · ') : card.file;
  content.createEl('p', { text: reference, cls: 'pfr-source' });
  if (frame) content.createEl('p', { cls: 'pfr-context pfr-frame-caption', text: frame.label });
  const front = content.createDiv({ cls: card.kind === 'cloze' ? 'pfr-question pfr-cloze-line' : 'pfr-question' });
  const isCloze = card.kind === 'cloze';
  if (isCloze) clozeLine(front, card.cloze);
  else await render(ui.plugin, card.question, front, card.file);
  const response = isCloze ? null : reviewAnswerField(content, '用自己的话写一句或几个要点，也可以先在心里答。');
  let hintSeen = false;
  const hint = showStudyHint(content, isCloze ? clozeHints(card.cloze) : [card.hint], () => { hintSeen = true; });
  let cancel;
  const answer = content.createDiv({ cls: 'pfr-answer' });
  answer.hidden = true;
  const ratings = content.createDiv();
  ratings.hidden = true;
  const flip = button(content, isCloze ? '先想一想，再看答案' : '对照答案', () => run(async () => {
    if (flip.disabled) return;
    flip.disabled = true;
    try {
      if (isCloze) {
        front.empty();
        clozeLine(front, card.cloze, true);
      } else {
        answer.empty();
        answer.createEl('p', { cls: 'pfr-context', text: '你留下的参考答案' });
        await render(ui.plugin, card.answer, answer, card.file);
        if (isMobile) response.blur?.();
        response.readOnly = true;
        response.parentElement.hidden = !response.value.trim();
        cancel = answerComparison(answer, ui, { question: card.question, reference: card.answer, answer: response.value });
        setCancel?.(cancel);
        if (frame) {
          const transfer = answer.createEl('details', { cls: 'pfr-study-hint pfr-frame-transfer' });
          transfer.createEl('summary', { text: '换个题目试用' });
          transfer.createEl('p', { text: frame.transfer });
        }
        answer.hidden = false;
      }
      flip.hidden = true;
      hintSeen ||= hint?.open === true;
      if (hint) hint.hidden = true;
      shareButton.hidden = false;
      ratings.hidden = false;
      modal?.reviewPad?.reset();
      ratingButtons(ui, ratings, card, (grade, recall) => run(async () => {
        const indexed = await saveWithReviewFeedback(modal, recall.outcome, async () => {
          const { indexed, current } = await ui.cardForRating(card.id, card.hash, 1);
          await engine.rate(current, grade, revision, new Date(), undefined, recall);
          return indexed;
        });
        cancel?.();
        await advance(true, indexed);
      }), { hintSeen, answerStart: isCloze ? front.querySelector?.('.pfr-cloze-revealed') || front : answer });
    } finally { flip.disabled = flip.hidden; }
  }), true);
  const other = content.createDiv({ cls: 'pfr-actions' });
  const skip = makeReviewTool(ui, other, '先跳过', () => run(() => { cancel?.(); return advance(false); }), 'skip');
  const pause = makeReviewTool(ui, other, '暂停这张卡', () => run(async () => {
    const { indexed, current } = await ui.cardForRating(card.id, card.hash, 1);
    await engine.suspend(current, true);
    cancel?.();
    await advance(false, indexed);
  }), 'pause');
  const source = makeReviewTool(ui, other, origin?.kind === 'obsidian' ? '回原笔记' : card.poolId ? '看摘录' : '返回笔记', () => run(() => lookup(card)), 'source');
  const shareButton = makeReviewTool(ui, other, '分享这张卡', () => run(share), 'share');
  shareButton.hidden = true;
  if (end) button(other, '结束这次复习', end);
  setReviewInput(modal, content, { reveal: () => flip, ratings, hint: () => hint,
    skip: () => skip, pause: () => pause, source: () => source, share: () => shareButton });
}

module.exports = { interval, presentRecall, recallEdit, ratingButtons, makeReviewTool,
  clearReviewInput, startReviewInput, stopReviewInput, setReviewInput };
