// SPDX-License-Identifier: MPL-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const moduleScope = { exports: {} };
runInNewContext(readFileSync(join(__dirname, '../src/review-feedback.cjs'), 'utf8'), {
  module: moduleScope, require: () => ({ setIcon() {} })
});
const { saveWithReviewFeedback, clearReviewFeedback } = moduleScope.exports;

function fixture() {
  let scheduled;
  const window = {
    setTimeout(callback) { scheduled = callback; return 1; },
    clearTimeout() { scheduled = undefined; }
  };
  const create = (options = {}, parent) => ({
    options, children: [], ownerDocument: { defaultView: window },
    createDiv(child) { const element = create(child, this); this.children.push(element); return element; },
    createSpan(child) { return this.createDiv(child); },
    empty() { this.children.length = 0; },
    remove() { parent.children.splice(parent.children.indexOf(this), 1); }
  });
  const modal = { ui: { plugin: { settings: {} } }, modalEl: create(), contentEl: create() };
  return { modal, tone: () => modal.modalEl.children[0]?.children[0]?.options.attr['data-tone'], expire: () => scheduled?.() };
}

test('feedback is visible immediately and survives replacing the question', async () => {
  const { modal, tone, expire } = fixture();
  let resolveWrite;
  const promise = saveWithReviewFeedback(modal, 'fluent', () => new Promise(resolve => { resolveWrite = resolve; }));
  assert.equal(tone(), 'pending');
  resolveWrite({ saved: true });
  assert.deepEqual(await promise, { saved: true });
  assert.equal(tone(), 'success');
  modal.contentEl.empty();
  assert.equal(tone(), 'success');
  expire();
  assert.equal(tone(), undefined);
});

test('failed persistence stays distinct, while a new attempt and settings both work', async () => {
  const { modal, tone } = fixture();
  const error = Error('read-only vault');
  await assert.rejects(saveWithReviewFeedback(modal, 'fluent', () => { throw error; }), candidate => candidate === error);
  assert.equal(tone(), 'error');
  await saveWithReviewFeedback(modal, 'partial', () => true);
  assert.equal(tone(), 'retry');
  clearReviewFeedback(modal);
  modal.ui.plugin.settings.reviewFeedback = false;
  assert.equal(await saveWithReviewFeedback(modal, 'missed', () => 'stored'), 'stored');
  assert.equal(tone(), undefined);
});

test('closing while a grade writes leaves no stale response on reopening', async () => {
  const { modal, tone } = fixture();
  let finish;
  const previous = saveWithReviewFeedback(modal, 'missed', () => new Promise(resolve => { finish = resolve; }));
  modal.closed = true;
  clearReviewFeedback(modal);
  modal.closed = false;
  await saveWithReviewFeedback(modal, 'fluent', () => true);
  finish();
  await previous;
  assert.equal(tone(), 'success');
});
