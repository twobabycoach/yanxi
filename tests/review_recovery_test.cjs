// SPDX-License-Identifier: MPL-2.0
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { ReviewEngine, Rating, cardBlock, parseCards, hash } = require('../src/review-engine.cjs');
const { previewRecovery } = require('../src/review-recovery.cjs');

const at = (hours = 0, minutes = 0) => new Date(Date.UTC(2026, 3, 1, hours, minutes));
const snapshot = engine => JSON.stringify(engine.data);
const normalized = value => JSON.parse(JSON.stringify(value));
const cli = path.resolve(__dirname, '../scripts/recover-reviews.cjs');

async function engineFor(raw = null) {
  return new ReviewEngine({ read: async () => raw, write: async value => { raw = value; } }).init();
}

function note(question, file) {
  const markdown = cardBlock({ question, answer: '合成的答案内容', created: at().toISOString() });
  return { markdown, card: parseCards(markdown, file)[0] };
}

async function fixture() {
  const a = note('如何识别因果机制？', 'a.md');
  const b = note('如何构造对照组？', 'b.md');
  const c = note('如何解释估计误差？', 'c.md');
  const engine = await engineFor();
  await engine.synchronize([a.card, b.card, c.card], at());
  const base = snapshot(engine);
  return { a, b, c, base };
}

async function branch(base, work) {
  const engine = await engineFor(base);
  await work(engine);
  return snapshot(engine);
}

async function rate(engine, card, grade, now) {
  return engine.rate(card, grade, engine.status(card).revision, now);
}

const device = (label, snapshot, options = {}) => ({ label, snapshot, ...options });
const issue = (result, code) => {
  assert.equal(result.recovery, null);
  assert.equal(result.report.status, 'blocked');
  assert.ok(result.report.issues.some(entry => entry.code === code), JSON.stringify(result.report.issues));
};

test('three independent devices merge disjoint histories and replay an FSRS fork', async () => {
  const { a, b, c, base: emptyBase } = await fixture();
  const base = await branch(emptyBase, async e => rate(e, a.card, Rating.Good, at(1)));
  const [mac, phone, tablet] = await Promise.all([
    branch(base, async e => {
      await rate(e, a.card, Rating.Hard, at(4));
      await rate(e, b.card, Rating.Easy, at(5));
    }),
    branch(base, async e => rate(e, a.card, Rating.Again, at(8))),
    branch(base, async e => rate(e, c.card, Rating.Good, at(6))),
  ]);
  const devices = [device('Mac', mac), device('iPhone', phone), device('iPad', tablet)];
  const { recovery, report } = await previewRecovery({ base, devices });
  assert.equal(report.status, 'ready', JSON.stringify(report.issues));
  assert.deepEqual(report.summary, { appendedEvents: 4, duplicateEvents: 0, replayedCards: 1 });
  assert.deepEqual(recovery.logs[0], JSON.parse(base).logs[0]);
  const original = new Map(devices.flatMap(d => JSON.parse(d.snapshot).logs.slice(1)).map(log => [log.id, log]));
  assert.equal(new Set(recovery.logs.map(log => log.id)).size, 5);
  assert.ok(recovery.logs.slice(1).every(log => original.has(log.id)));
  assert.deepEqual(recovery.logs.find(log => log.cardID === b.card.id), JSON.parse(mac).logs[2]);

  const expected = await engineFor(base);
  await rate(expected, a.card, Rating.Hard, at(4));
  await rate(expected, a.card, Rating.Again, at(8));
  await rate(expected, b.card, Rating.Easy, at(5));
  await rate(expected, c.card, Rating.Good, at(6));
  assert.deepEqual(recovery.cards, normalized(expected.data.cards));
  const [, hard, again] = recovery.logs.filter(log => log.cardID === a.card.id);
  assert.deepEqual(again.before, hard.after);
  assert.deepEqual(again.after, recovery.cards[a.card.id].state);
  await engineFor(JSON.stringify(recovery));
  assert.deepEqual(await previewRecovery({ base, devices: [...devices].reverse() }), { recovery, report });
});

test('shared suffix event is counted once and full-payload UUID collisions block export', async () => {
  const { a, b, c, base } = await fixture();
  const shared = await branch(base, async e => rate(e, a.card, Rating.Good, at(1)));
  const [left, right, third] = await Promise.all([
    branch(shared, async e => rate(e, a.card, Rating.Hard, at(4))),
    branch(shared, async e => rate(e, a.card, Rating.Again, at(8))),
    branch(base, async e => {
      await rate(e, b.card, Rating.Easy, at(3));
      await rate(e, c.card, Rating.Good, at(4));
    }),
  ]);
  const devices = [device('Mac', left), device('iPhone', right), device('iPad', third)];
  const { recovery, report } = await previewRecovery({ base, devices });
  assert.equal(report.status, 'ready', JSON.stringify(report.issues));
  assert.equal(report.summary.duplicateEvents, 1);
  assert.equal(recovery.logs.filter(log => log.id === JSON.parse(shared).logs[0].id).length, 1);
  assert.equal(recovery.cards[a.card.id].revision, 3);

  const corrupted = JSON.parse(right);
  corrupted.logs[0].selfRated = true;
  issue(await previewRecovery({ base, devices: [devices[0], device('iPhone', JSON.stringify(corrupted)), devices[2]] }),
    'event-id-collision');
  issue(await previewRecovery({ base: shared, devices: [devices[0], devices[2]] }), 'base-mismatch');
});

test('clock uncertainty blocks guesses, while a supplied offset can verify the FSRS order', async () => {
  const { a, b, base } = await fixture();
  const [mac, phone, tablet] = await Promise.all([
    branch(base, async e => rate(e, a.card, Rating.Good, at(3))),
    branch(base, async e => rate(e, a.card, Rating.Again, at(3, 1))),
    branch(base, async e => rate(e, b.card, Rating.Good, at(2))),
  ]);
  const devices = [device('Mac', mac), device('iPhone', phone), device('iPad', tablet)];
  issue(await previewRecovery({ base, devices }), 'clock-ambiguity');
  const calibrated = [devices[0], { ...devices[1], clockOffsetMs: 61 * 60_000 }, devices[2]];
  const { recovery, report } = await previewRecovery({ base, devices: calibrated });
  assert.equal(report.status, 'ready', JSON.stringify(report.issues));
  assert.deepEqual(recovery.logs.filter(log => log.cardID === a.card.id).map(log => log.created),
    [at(2).toISOString(), at(3).toISOString()]);
  const expected = await engineFor(base);
  await rate(expected, a.card, Rating.Again, at(2));
  await rate(expected, a.card, Rating.Good, at(3));
  assert.deepEqual(recovery.cards[a.card.id], normalized(expected.data.cards[a.card.id]));
  issue(await previewRecovery({ base, devices: [devices[0], { ...devices[1], clockOffsetMs: 4 * 3_600_000 }, devices[2]] }),
    'clock-order');
  issue(await previewRecovery({ base, clockToleranceMs: 0,
    devices: [devices[0], { ...devices[1], clockOffsetMs: 60_000 }, devices[2]] }), 'clock-ambiguity');
});

test('an accepted unilateral edit survives, but a divergent edit, missing card or retention change blocks', async () => {
  const { a, base } = await fixture();
  const edited = parseCards(a.markdown.replace(a.card.question, '修改后的问题'), a.card.file)[0];
  const [edit, reset, rated] = await Promise.all([
    branch(base, async e => e.acceptEdit(edited, false)),
    branch(base, async e => e.acceptEdit(edited, true)),
    branch(base, async e => rate(e, a.card, Rating.Good, at(4))),
  ]);
  for (const raw of [edit, reset]) {
    const { recovery, report } = await previewRecovery({ base, devices: [device('Mac', raw), device('iPad', base)] });
    assert.equal(report.status, 'ready', JSON.stringify(report.issues));
    assert.deepEqual(recovery.cards[a.card.id], JSON.parse(raw).cards[a.card.id]);
    issue(await previewRecovery({ base, devices: [device('Mac', raw), device('iPad', rated)] }), 'card-lineage');
  }
  const missing = JSON.parse(base);
  delete missing.cards[a.card.id];
  issue(await previewRecovery({ base, devices: [device('Mac', rated), device('iPad', JSON.stringify(missing))] }),
    'card-state-missing');

  const retention = await branch(base, async e => {
    await e.retention(.82);
    await rate(e, a.card, Rating.Again, at(8));
  });
  issue(await previewRecovery({ base, devices: [device('Mac', retention), device('iPad', rated)] }), 'retention-conflict');
});

test('a synced prefix followed by an accepted edit is preserved without replaying the shared rating', async () => {
  const { a, base } = await fixture();
  const rated = await branch(base, async e => rate(e, a.card, Rating.Good, at(4)));
  const edited = parseCards(a.markdown.replace(a.card.question, '同步后改题'), a.card.file)[0];
  const accepted = await branch(rated, async e => e.acceptEdit(edited, true));
  const { report, recovery } = await previewRecovery({ base,
    devices: [device('Mac', rated), device('iPhone', accepted, { clockOffsetMs: 60_000 }), device('iPad', base)] });
  assert.equal(report.status, 'ready', JSON.stringify(report.issues));
  assert.deepEqual(recovery.logs, JSON.parse(accepted).logs);
  assert.deepEqual(recovery.cards[a.card.id], JSON.parse(accepted).cards[a.card.id]);
  assert.equal(report.summary.duplicateEvents, 1);
  assert.equal(report.summary.replayedCards, 0);
});

test('a structurally valid but unreproducible schedule and malformed pool card both block', async () => {
  const { a, base } = await fixture();
  const rated = await branch(base, async e => rate(e, a.card, Rating.Easy, at(5)));
  const counterfeit = JSON.parse(rated);
  counterfeit.cards[a.card.id].state.dueAt = at(200).toISOString();
  counterfeit.logs[0].after.dueAt = at(200).toISOString();
  issue(await previewRecovery({ base, devices: [device('Mac', JSON.stringify(counterfeit)), device('iPad', base)] }),
    'schedule-chain');
  const pool = JSON.parse(base);
  const id = randomUUID();
  pool.poolCards = { [id]: { id, version: 2, poolId: 'bad-pool' } };
  pool.pool = { 'bad-pool': { id: 'bad-pool', kind: 'clipboard' } };
  issue(await previewRecovery({ base, devices: [device('Mac', JSON.stringify(pool)), device('iPad', base)] }),
    'pool-card-mismatch');
});

test('confirmation of note-card deletion uses inventories, with delete versus review blocked', async () => {
  const { a, b, c, base } = await fixture();
  const rated = await branch(base, async e => rate(e, a.card, Rating.Good, at(4)));
  const notes = [a.card, b.card, c.card];
  const deleted = [b.card, c.card];
  const mac = device('Mac', base, { noteCards: deleted });
  const ipad = device('iPad', base, { noteCards: notes });
  const safe = await previewRecovery({ base, baseNoteCards: notes, devices: [mac, ipad] });
  assert.equal(safe.report.status, 'ready', JSON.stringify(safe.report.issues));
  assert.deepEqual(safe.report.noteChanges, [{ cardID: a.card.id, action: 'removed', devices: ['Mac'], scheduleNeedsReview: false }]);
  assert.deepEqual(safe.recovery.cards, JSON.parse(base).cards);

  issue(await previewRecovery({ base, baseNoteCards: notes, devices: [mac, { ...ipad, snapshot: rated }] }),
    'note-card-schedule-conflict');
  const altered = [{ ...a.card, hash: hash({ ...a.card, answer: '新答案' }) }, b.card, c.card];
  issue(await previewRecovery({ base, baseNoteCards: notes, devices: [mac, { ...ipad, noteCards: altered }] }),
    'note-card-conflict');
  issue(await previewRecovery({ base, baseNoteCards: notes, devices: [mac, { ...ipad, noteCards: [...notes, a.card] }] }),
    'note-card-duplicate');
});

test('pool tombstones and follow-up deletions survive without resurrecting rows', async () => {
  const { a, base: seed } = await fixture();
  const poolId = 'clipboard-fixture-1';
  const row = { id: poolId, kind: 'clipboard', item: 'fixture', text: '独立测试摘录' };
  const followUp = { id: randomUUID(), file: 'pending.md', claim: '需核对的方法', question: '资料能回答到哪里？', when: 'manual' };
  const base = await branch(seed, async e => {
    await e.importPool([row]);
    await e.saveFollowUp(followUp);
  });
  const [deleted, madeCard, editedFollowUp] = await Promise.all([
    branch(base, async e => {
      await e.managePool([poolId], 'trash');
      await e.managePool([poolId], 'purge');
      await e.removeFollowUp(followUp.id);
    }),
    branch(base, async e => e.savePoolCards(poolId, [{ ...a.card, id: randomUUID() }], at(2))),
    branch(base, async e => e.saveFollowUp({ ...followUp, question: '是否有反例？' })),
  ]);
  const mac = device('Mac', deleted);
  const ready = await previewRecovery({ base, devices: [mac, device('iPad', base)] });
  assert.equal(ready.report.status, 'ready', JSON.stringify(ready.report.issues));
  assert.deepEqual(ready.recovery.pool[poolId], { id: poolId, item: 'fixture', kind: 'clipboard', discarded: true });
  assert.equal(Object.hasOwn(ready.recovery.followUps, followUp.id), false);
  const cardOnly = await previewRecovery({ base, devices: [device('Mac', madeCard), device('iPad', base)] });
  assert.equal(cardOnly.report.status, 'ready', JSON.stringify(cardOnly.report.issues));
  issue(await previewRecovery({ base, devices: [mac, device('iPad', madeCard)] }), 'pool-parent-unavailable');
  issue(await previewRecovery({ base, devices: [mac, device('iPad', editedFollowUp)] }), 'collection-conflict');
  issue(await previewRecovery({ base: deleted, devices: [mac, device('iPad', base)] }), 'pool-identity-conflict');
});

test('CLI reads only copies, previews three devices, and exports one exclusive fresh file', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yanxi-recovery-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { a, b, c, base } = await fixture();
  const snapshots = [base, ...await Promise.all([
    branch(base, async e => rate(e, a.card, Rating.Easy, at(4))),
    branch(base, async e => rate(e, b.card, Rating.Good, at(4))),
    branch(base, async e => rate(e, c.card, Rating.Again, at(4))),
  ])];
  const files = ['base.bak', 'mac.json', 'phone.json', 'tablet.json'].map(file => path.join(directory, file));
  await Promise.all(files.map((file, index) => fs.writeFile(file, snapshots[index])));
  const args = ['--base', files[0], '--device', 'Mac', files[1],
    '--device', 'iPhone', files[2], '--device', 'iPad', files[3]];
  const run = (...extra) => spawnSync(process.execPath, [cli, ...args, ...extra], { encoding: 'utf8' });
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr || preview.stdout);
  assert.equal(JSON.parse(preview.stdout).summary.appendedEvents, 3);
  assert.equal((await fs.readdir(directory)).length, 4);
  const target = path.join(directory, 'recovered.json');
  const exported = run('--out', target);
  assert.equal(exported.status, 0, exported.stderr);
  const raw = await fs.readFile(target, 'utf8');
  assert.equal((await engineFor(raw)).data.logs.length, 3);
  assert.equal(run('--out', target).status, 1);
  assert.equal(await fs.readFile(target, 'utf8'), raw);
  assert.equal(run('--out', path.join(directory, 'review-state.json')).status, 1);
  const link = path.join(directory, 'destination-link.json');
  await fs.symlink(files[0], link);
  assert.equal(run('--out', link).status, 1);
  assert.deepEqual(await Promise.all(files.map(file => fs.readFile(file, 'utf8'))), snapshots);

  const noteDirs = await Promise.all(snapshots.map(() => fs.mkdtemp(path.join(directory, 'notes-'))));
  await Promise.all(noteDirs.flatMap((dir, index) => [a, b, c].filter(note => index !== 1 || note !== b)
    .map(note => fs.writeFile(path.join(dir, note.card.file), note.markdown))));
  const blockedPath = path.join(directory, 'blocked.json');
  const blocked = run('--base-notes', noteDirs[0], '--device-notes', 'Mac', noteDirs[1],
    '--device-notes', 'iPhone', noteDirs[2], '--device-notes', 'iPad', noteDirs[3], '--out', blockedPath);
  assert.equal(blocked.status, 2, blocked.stderr || blocked.stdout);
  assert.ok(JSON.parse(blocked.stdout).issues.some(entry => entry.code === 'note-card-schedule-conflict'));
  await assert.rejects(fs.stat(blockedPath), { code: 'ENOENT' });

  await fs.writeFile(path.join(noteDirs[1], b.card.file), b.markdown);
  const hint = c.markdown.replace('"version": 1,', '"version": 1,\n  "hint": "可以先想一个例子",');
  await fs.writeFile(path.join(noteDirs[1], c.card.file), hint);
  const noteEdit = run('--base-notes', noteDirs[0], '--device-notes', 'Mac', noteDirs[1],
    '--device-notes', 'iPhone', noteDirs[2], '--device-notes', 'iPad', noteDirs[3]);
  assert.equal(noteEdit.status, 2, noteEdit.stderr || noteEdit.stdout);
  assert.ok(JSON.parse(noteEdit.stdout).noteChanges.some(entry => entry.cardID === c.card.id && entry.action === 'edited'));
  assert.ok(!noteEdit.stdout.includes('可以先想一个例子'));
});
