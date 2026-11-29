// SPDX-License-Identifier: MPL-2.0
const { Rating } = require('./review-engine.cjs');
const { sourceLabels, recallFrame } = require('./research-record.cjs');
const { clozeLine, clozeHint } = require('./review-pool.cjs');
const { button, render } = require('./review-view.cjs');
const { showStudyHint } = require('./review-assist-view.cjs');
const { openCardShare } = require('./review-share-view.cjs');

function interval(due, now) {
  const minutes = Math.max(0, (new Date(due) - now) / 60000);
  if (minutes < 60) return Math.max(1, Math.round(minutes)) + ' 分钟';
  if (minutes < 1440) return (minutes / 60).toFixed(1) + ' 小时';
  return (minutes / 1440).toFixed(1) + ' 天';
}

function ratingButtons(ui, parent, card, rate) {
  const now = new Date();
  const outcomes = new Map(ui.engine.preview(card, now).map(item => [item.grade, item.card]));
  const actions = parent.createDiv({ cls: 'pfr-rating', attr: { role: 'group', 'aria-label': '按自己的回忆情况评分' } });
  for (const [grade, title] of [[Rating.Again, '没想起'], [Rating.Hard, '费力想起'], [Rating.Good, '想起来了'], [Rating.Easy, '很轻松']]) {
    const outcome = outcomes.get(grade);
    const label = title + (outcome ? ' · ' + interval(outcome.dueAt, now) : '');
    const control = button(actions, label, async () => {
      actions.querySelectorAll('button').forEach(item => { item.disabled = true; });
      try { await rate(grade); }
      finally { actions.querySelectorAll('button').forEach(item => { item.disabled = false; }); }
    }, grade === Rating.Good);
    if (grade === Rating.Good) control.focus();
  }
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

async function presentRecall(ui, content, card, { run, advance, lookup, end, share = () => openCardShare(ui, card) }) {
  const { engine } = ui;
  const { revision } = engine.status(card);
  const frame = recallFrame(card.frame);
  const origin = card.poolId && engine.data.pool[card.poolId];
  const reference = origin ? [sourceLabels[origin.kind], origin.title, origin.locator].filter(Boolean).join(' · ') : card.file;
  content.createEl('p', { text: reference, cls: 'pfr-source' });
  if (frame) content.createEl('p', { cls: 'pfr-context pfr-frame-caption', text: frame.label });
  const front = content.createDiv({ cls: card.kind === 'cloze' ? 'pfr-question pfr-cloze-line' : 'pfr-question' });
  if (card.kind === 'cloze') {
    clozeLine(front, card.cloze);
    const hint = clozeHint(card.cloze);
    if (hint) front.createSpan({ cls: 'pfr-context', text: '（' + hint + '）' });
  } else {
    await render(ui.plugin, card.question, front, card.file);
    showStudyHint(content, card);
  }
  const answer = content.createDiv({ cls: 'pfr-answer' });
  answer.hidden = true;
  const flip = button(content, frame ? '自己回想一遍，再对照' : '先想一想，再看答案', () => run(async () => {
    if (flip.disabled) return;
    flip.disabled = true;
    try {
      if (card.kind === 'cloze') {
        front.empty();
        clozeLine(front, card.cloze, true);
      } else {
        answer.empty();
        await render(ui.plugin, card.answer, answer, card.file);
        if (frame) {
          const transfer = answer.createEl('details', { cls: 'pfr-study-hint pfr-frame-transfer' });
          transfer.createEl('summary', { text: '换个题目试用' });
          transfer.createEl('p', { text: frame.transfer });
        }
        answer.hidden = false;
      }
      flip.hidden = true;
      shareButton.hidden = false;
      ratingButtons(ui, content, card, grade => run(async () => {
        const { indexed, current } = await ui.cardForRating(card.id, card.hash, 1);
        await engine.rate(current, grade, revision);
        await advance(true, indexed);
      }));
    } finally { flip.disabled = flip.hidden; }
  }), true);
  const other = content.createDiv({ cls: 'pfr-actions' });
  button(other, '先跳过', () => run(() => advance(false)));
  button(other, '暂停这张卡', () => run(async () => {
    const { indexed, current } = await ui.cardForRating(card.id, card.hash, 1);
    await engine.suspend(current, true);
    await advance(false, indexed);
  }));
  button(other, card.poolId ? '看摘录' : '返回笔记', () => run(() => lookup(card)));
  const shareButton = button(other, '分享这张卡', () => run(share), false, 'share');
  shareButton.hidden = true;
  if (end) button(other, '结束这次复习', end);
}

module.exports = { interval, presentRecall, recallEdit, ratingButtons };
