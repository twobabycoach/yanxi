// SPDX-License-Identifier: MPL-2.0
const assert = require('node:assert/strict');
const { reviewStats, heatLevel } = require('../src/review-stats.cjs');
const { DefaultScheduler, Rating } = require('../src/vendor/node_modules/ts-fsrs/dist/index.umd.js');
const { localDay } = require('../src/research-record.cjs');

const now = new Date(2026, 10, 22, 10);
const at = (day, hour = 9) => new Date(2026, 10, day, hour).toISOString();
const card = (id, version = 2) => ({ id, version, created: at(18), hash: 'current' });
const cards = [card('new'), card('overdue'), card('later-today'), card('tomorrow'), card('suspended'),
  card('edited'), card('flashcard', 1)];
const schedule = (dueAt, hash = 'current', suspended = false) => ({ hash, suspended, state: { dueAt } });
const log = (cardID, created, cardVersion) => ({ cardID, cardVersion, created, review: { rating: 3 } });
const state = {
  cards: {
    overdue: schedule(at(21)), 'later-today': schedule(at(22, 18)), tomorrow: schedule(at(23)),
    suspended: schedule(at(22), 'current', true), edited: schedule(at(22), 'old'), flashcard: schedule(at(22))
  },
  logs: [
    log('overdue', at(22)), log('overdue', at(22, 8), 2), log('new', at(16)),
    log('new', at(15)), log('deleted-research', at(21), 2),
    log('flashcard', at(22), 1), log('flashcard', at(22)), log('unknown', at(22)),
    log('overdue', at(22, 18), 2), { kind: 'keep-history-after-edit', cardID: 'overdue', created: at(22) }
  ]
};
const snapshot = JSON.stringify(state);
const actual = reviewStats(cards, state, now);
assert.equal(JSON.stringify(state), snapshot, 'opening the desk is read-only');
assert.equal(actual.days.length, 84);
assert.equal(actual.days[0].date.getDay(), 1);
assert.equal(actual.days.at(-1).key, localDay(now));
assert.deepEqual(actual.due.map(value => value.id), ['new', 'overdue']);
assert.deepEqual(actual.changed.map(value => value.id), ['edited']);
assert.deepEqual(actual.forecast.map(value => value.count), [3, 1, 0, 0, 0, 0, 0]);
assert.equal(actual.days.at(-1).count, 2);
assert.equal(actual.recentWeek, 4);
assert.equal(actual.recent.length, 5);
const monday = reviewStats([], { cards: {}, logs: [] }, new Date(2026, 10, 23, 14));
assert.equal(monday.days.filter(day => day.future).length, 6);
assert.deepEqual([0, 1, 2, 4, 8].map(heatLevel), [0, 1, 2, 3, 4]);

(async () => {
  const scheduler = await DefaultScheduler({ version: 'FSRS-7' });
  const reviewedAt = new Date(at(19, 10));
  const { card: memory } = scheduler.review({ card: scheduler.newCard({ now: reviewedAt }), grade: Rating.Good, now: reviewedAt });
  const sample = { cards: { flashcard: { ...schedule(at(24)), state: memory },
    edited: { ...schedule(at(24), 'other'), state: memory }, suspended: { ...schedule(at(24), 'current', true), state: memory } },
  logs: [
    log('flashcard', at(22), 1), { ...log('flashcard', at(21), 1), review: { rating: 2 } },
    { ...log('flashcard', at(21), 1), review: { rating: 1 } }, log('flashcard', at(10), 1),
    { ...log('judgment', at(22), 2), judgmentCorrect: true, review: { rating: 1 } },
    { ...log('judgment', at(18), 2), judgmentCorrect: false, review: { rating: 1 } },
    log('judgment', at(20), 2), { ...log('judgment', at(21), 2), selfRated: true }
  ] };
  const stats = reviewStats(cards, sample, now, true, scheduler.model.forgettingCurve);
  assert.equal(stats.retention.count, 1);
  assert.equal(stats.retention.points[0], scheduler.model.forgettingCurve(memory, 3));
  assert.equal(stats.retention.points[7], scheduler.model.forgettingCurve(memory, 10));
  assert.deepEqual(stats.quality[0].recall, { yes: 3, total: 4 });
  assert.deepEqual(stats.quality[1].recall, { yes: 4, total: 5 });
  assert.ok(stats.quality.every(window => !Object.hasOwn(window, 'judgment')));
  assert.equal(stats.recentWeek, 7, 'legacy judgments still count in the activity history');
  console.log('Review desk: heatmap, schedules and measured versus model-based metrics passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
