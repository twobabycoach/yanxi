// SPDX-License-Identifier: MPL-2.0
// Real official FSRS7 scheduler; isolated storage, never a personal vault.
const assert = require('node:assert/strict');
const { ReviewEngine, parseCards, cardBlock, Rating } = require('../src/review-engine.cjs');
const { DefaultScheduler } = require('../src/vendor/node_modules/ts-fsrs/dist/index.umd.js');
const { validFollowUp, followUpReady } = require('../src/research-record.cjs');
let checks = 0;
function check(value, message) { checks++; assert.ok(value, message); }
async function rejects(work, message) { checks++; await assert.rejects(work, undefined, message); }
const json = value => JSON.parse(JSON.stringify(value));
const now = new Date('2026-01-01T12:00:00Z');
const text = cardBlock({ question: '什么是主动回忆？', answer: '先尝试回想，再核对答案。\n\n[@source, p. 12]', created: now.toISOString() });
const card = parseCards(text, '文献/研究.md')[0];
function storage() { return { value: null, writes: 0, fail: false, async read() { return this.value; }, async write(value) { if (this.fail) throw Error('disk unavailable'); this.writes++; this.value = value; } }; }
(async () => {
  check(card.question === '什么是主动回忆？' && card.answer.includes('p. 12'), 'card text and provenance round trip');
  check(parseCards('````markdown\n' + text + '\n````', 'example.md').length === 0, 'example inside longer fence is not a real card');
  check(parseCards('```pfr-card\n{}', 'bad.md').length === 0, 'unclosed card never scheduled');
  check(parseCards(text.replace(card.id, '-'.repeat(36)), 'bad.md').length === 0, 'malformed IDs never scheduled');
  for (const grade of [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy]) {
    const disk = storage(), engine = await new ReviewEngine(disk).init();
    await engine.synchronize([card], now);
    const official = await DefaultScheduler({ version: 'FSRS-7', desiredRetention: .9, enableFuzz: false });
    const initial = official.newCard({ now }); initial.cardId = card.id;
    check('stabilityFast' in initial, 'FSRS7 fast memory state is present');
    const before = disk.value, previews = engine.preview(card, now);
    check(previews.length === 4 && disk.value === before, 'four grade previews do not write or count a review');
    const expected = official.review({ card: initial, grade, now });
    const actual = await engine.rate(card, grade, 0, now);
    check(JSON.stringify(json(actual)) === JSON.stringify(json(expected)), `grade ${grade} matches official FSRS7 exactly`);
    check(engine.data.logs.length === 1 && engine.data.cards[card.id].revision === 1, 'exactly one complete audit record saved');
    await rejects(() => engine.rate(card, grade, 0, now), 'stale duplicate rating refused');
    const restored = await new ReviewEngine(disk).init();
    check(JSON.stringify(restored.data) === JSON.stringify(engine.data), 'reload preserves schedule, fast memory and logs');
    const later = new Date(now.getTime() + 30 * 60000);
    const nextExpected = official.review({ card: expected.card, grade: Rating.Good, now: later });
    const nextActual = await restored.rate(card, Rating.Good, 1, later);
    check(JSON.stringify(json(nextActual)) === JSON.stringify(json(nextExpected)), 'fractional same-day review matches official scheduler');
    await rejects(() => restored.rate(card, Rating.Good, 2, now), 'clock moving backwards cannot create a review');
  }
  const disk = storage(), engine = await new ReviewEngine(disk).init();
  await engine.synchronize([card], now);
  check(engine.due([card], now).length === 1, 'new card is due');
  const unchanged = disk.value; await engine.synchronize([card], now);
  check(disk.value === unchanged && engine.data.logs.length === 0, 'passive indexing produces no review record');
  await engine.synchronize([{ ...card, file: '改名后.md' }], now);
  check(engine.data.cards[card.id].file === '改名后.md' && engine.data.cards[card.id].revision === 0, 'rename preserves stable card identity');
  const conflict = await engine.synchronize([card, { ...card, file: '复制.md' }], now);
  check(conflict.cards.length === 0 && conflict.conflicts.length === 1, 'duplicated IDs excluded instead of merging unrelated cards');
  const concurrent = await Promise.allSettled([engine.rate(card, Rating.Good, 0, now), engine.rate(card, Rating.Easy, 0, now)]);
  check(concurrent.filter(r => r.status === 'fulfilled').length === 1 && engine.data.logs.length === 1, 'concurrent double click commits once');
  await engine.suspend(card, true);
  const dueAt = engine.data.cards[card.id].state.dueAt;
  check(engine.due([card], new Date('2030-01-01')).length === 0, 'suspended card is not offered');
  await rejects(() => engine.rate(card, Rating.Good, 2, now), 'suspended card cannot be rated');
  await engine.suspend(card, false);
  check(engine.data.cards[card.id].state.dueAt === dueAt, 'resume preserves due date');
  const edited = parseCards(text.replace('主动回忆？', '间隔复习？'), card.file)[0];
  check(engine.status(edited).changed && engine.due([edited], new Date('2030-01-01')).length === 0, 'changed content waits for an explicit history decision');
  await rejects(() => engine.rate(edited, Rating.Good, 3, now), 'changed content cannot use old schedule silently');
  await engine.acceptEdit(edited, false);
  check(!engine.status(edited).changed && engine.data.cards[card.id].state.dueAt === dueAt, 'wording correction can keep history');
  await engine.acceptEdit(card, true);
  check(engine.data.cards[card.id].state.reps === 0 && engine.data.logs.some(l => l.kind === 'reset-after-edit'), 'reset starts a new state while keeping old audit history');
  const dueBeforeRetention = engine.data.cards[card.id].state.dueAt;
  await engine.retention(.85);
  check(engine.data.retention === .85 && +new Date(engine.data.cards[card.id].state.dueAt) === +new Date(dueBeforeRetention), 'retention changes only future answers');
  await rejects(() => engine.retention(.99), 'out of range retention refused');
  const snapshot = JSON.stringify(engine.data), saved = disk.value;
  disk.fail = true;
  await rejects(() => engine.rate(card, Rating.Good, engine.status(card).revision, new Date()), 'failed save reports an error');
  check(JSON.stringify(engine.data) === snapshot && disk.value === saved, 'failed write rolls memory and history back');
  disk.fail = false;
  await engine.rate(card, Rating.Good, engine.status(card).revision, new Date());
  check(engine.data.logs.length === JSON.parse(snapshot).logs.length + 1, 'one failed operation does not poison the queue');
  for (const mutate of [d => d.model = 'FSRS-6', d => delete d.cards[card.id].state.stabilityFast, d => d.cards[card.id].state.dueAt = 'bad', d => delete d.cards[card.id].state.dueAt]) {
    const corrupted = json(engine.data); mutate(corrupted); const bad = storage(); bad.value = JSON.stringify(corrupted);
    await rejects(() => new ReviewEngine(bad).init(), 'incompatible or corrupt state stops initialization');
    check(bad.writes === 0, 'corrupt original is never overwritten');
  }
  const uncertain = storage(), protectedEngine = await new ReviewEngine(uncertain).init();
  await protectedEngine.synchronize([card], now);
  uncertain.write = async () => { const e = Error('read-back failed'); e.uncertain = true; throw e; };
  await rejects(() => protectedEngine.rate(card, Rating.Good, 0, now), 'uncertain storage result is reported');
  uncertain.write = async value => uncertain.value = value;
  await rejects(() => protectedEngine.rate(card, Rating.Good, 0, now), 'uncertain storage blocks further writes until reload');
  const agendaDisk = storage(), agenda = await new ReviewEngine(agendaDisk).init();
  await agenda.synchronize([card], now);
  const previous = json(agenda.data.cards[card.id].state);
  const seed = { id: '98f1e800-20e3-4b86-bf44-166e41c4e620', file: '论文/初稿.md', claim: '从横截面推断因果。',
    question: '比较组的基线是否一致？', when: 'date', day: '2026-12-01' };
  check(validFollowUp(seed) && !validFollowUp({ ...seed, day: '2026-11-31' }), 'a revisit date must be a real calendar date');
  check(!followUpReady(seed, true, '2026-11-30') && followUpReady(seed, false, '2026-12-01')
    && followUpReady({ ...seed, when: 'note' }, true) && !followUpReady({ ...seed, when: 'manual' }, true),
    'chosen date, note context and manual follow-ups stay distinct');
  await agenda.saveFollowUp(seed);
  check(!agenda.data.cards[seed.id] && agenda.data.logs.length === 0, 'a work question creates neither a scheduled card nor a rating');
  const loaded = await new ReviewEngine(agendaDisk).init();
  await loaded.moveFollowUps('论文', '稿件');
  check(loaded.followUps[0].file === '稿件/初稿.md' && loaded.followUps[0].question === seed.question,
    'unfinished work survives restart and follows a folder move');
  const link = { ...seed, id: card.id, linked: true, file: card.file };
  await loaded.saveFollowUp(link, 0);
  check(loaded.status(card).suspended && loaded.followUps.length === 2 && loaded.data.logs.length === 0
    && JSON.stringify(loaded.data.cards[card.id].state) === JSON.stringify(previous), 'planning a practice revisit pauses without grading');
  await rejects(() => loaded.saveFollowUp(link, 0), 'a stale follow-up form cannot override the current plan');
  await loaded.suspend(card, false);
  check(!loaded.status(card).suspended && loaded.followUps.length === 1
    && JSON.stringify(loaded.data.cards[card.id].state) === JSON.stringify(previous), 'restoring a judgment clears its revisit and retains its FSRS due date');
  console.log(`FSRS7 engine: ${checks} checks passed.`);
})().catch(e => { console.error(e); process.exit(1); });
