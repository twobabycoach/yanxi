// SPDX-License-Identifier: MPL-2.0
const { setIcon } = require('obsidian');

const results = {
  missed: ['retry', 'rotate-ccw', '再试一次', '卡住很正常。下次还有机会。'],
  partial: ['retry', 'circle-dashed', '已经想起一部分', '下次试着把它接完整。'],
  wrong: ['retry', 'shuffle', '找到容易混淆的地方了', '下次留意这处区别。'],
  assisted: ['retry', 'lightbulb', '线索接上了', '下次试试自己想起来。'],
  effortful: ['success', 'mountain', '费了点劲，你还是想对了。'],
  recalled: ['success', 'check', '这次是自己想起来的。'],
  fluent: ['success', 'sparkles', '答得很顺，记忆又扎实了一点。']
};
const pending = ['pending', 'loader-circle', '正在记下这次作答…'];
const failed = ['error', 'circle-alert', '这次作答未能保存。'];
const surfaces = new WeakMap();

function surfaceFor(modal) {
  const host = modal?.modalEl ?? modal?.contentEl;
  if (!host?.createDiv || modal.closed) return null;
  const active = surfaces.get(modal);
  if (active) return active;
  const region = host.createDiv({ cls: 'pfr-review-feedback', attr: { role: 'status', 'aria-atomic': 'true' } });
  const state = { region, clock: region.ownerDocument?.defaultView || globalThis, attempt: 0, hideTimer: undefined };
  surfaces.set(modal, state);
  return state;
}

function show(state, [tone, iconName, title, message]) {
  const { region, clock } = state;
  clock.clearTimeout?.(state.hideTimer);
  region.empty();
  region.hidden = false;
  const banner = region.createDiv({ cls: 'pfr-feedback-banner', attr: { 'data-tone': tone } });
  const mark = banner.createSpan({ cls: 'pfr-feedback-mark', attr: { 'aria-hidden': 'true' } });
  setIcon(mark.createSpan({ cls: 'pfr-feedback-glyph' }), iconName);
  const copy = banner.createSpan({ cls: 'pfr-feedback-copy' });
  copy.createSpan({ cls: 'pfr-feedback-caption', text: title });
  if (message) copy.createSpan({ cls: 'pfr-feedback-detail', text: message });
  if (tone === 'success') {
    const sparks = mark.createSpan({ cls: 'pfr-feedback-sparks' });
    for (let i = 0; i < 4; i++) sparks.createSpan();
  }
  state.hideTimer = tone === 'success' || tone === 'retry' ? clock.setTimeout?.(() => {
    region.hidden = true;
    region.empty();
  }, 3200) : undefined;
  state.hideTimer?.unref?.();
}

async function saveWithReviewFeedback(modal, outcome, save) {
  const result = results[outcome];
  if (!result || modal?.ui?.plugin?.settings?.reviewFeedback === false) return save();
  const state = surfaceFor(modal);
  if (!state) return save();
  const attempt = ++state.attempt;
  const present = notice => {
    if (!modal.closed && surfaces.get(modal) === state && state.attempt === attempt) show(state, notice);
  };
  present(pending);
  let saved;
  try { saved = await save(); }
  catch (error) { present(failed); throw error; }
  present(result);
  return saved;
}

function clearReviewFeedback(modal) {
  const state = surfaces.get(modal);
  if (!state) return;
  state.clock.clearTimeout?.(state.hideTimer);
  state.region.remove?.();
  surfaces.delete(modal);
}

module.exports = { saveWithReviewFeedback, clearReviewFeedback };
