// SPDX-License-Identifier: MPL-2.0
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
const { reviewStats } = require('../src/review-stats.cjs');
const { ReviewEngine, Rating } = require('../src/review-engine.cjs');
const { clozeCard, combinedCloze, validCloze, markCloze, shiftClozes, poolEntry, clipboardFingerprint, mobileInbox, PoolReceiver } = require('../src/review-pool.cjs');
const { studyRows, scopeRows, dueRows, pickInterleaved } = require('../src/review-round.cjs');

async function run() {
  let raw = null, rejectWrite = false;
  const storage = { read: async () => raw, write: async value => {
    if (rejectWrite) throw Error('测试：保存失败');
    raw = value;
  } };
  const engine = await new ReviewEngine(storage).init();
  const base = '.obsidian/plugins/paste-for-research-bridge';
  const files = new Map();
  const dirs = new Set([base + '/pool-inbox']);
  const adapter = {
    exists: async path => dirs.has(path) || files.has(path), mkdir: async path => dirs.add(path),
    list: async dir => ({ files: [...files.keys()].filter(path => path.startsWith(dir + '/')) }),
    stat: async path => files.has(path) && { size: files.get(path).length },
    read: async path => files.get(path), write: async (path, data) => files.set(path, data), remove: async path => files.delete(path)
  };
  const plugin = {
    settings: { token: 'paired', enabled: false }, app: { vault: { adapter, configDir: '.obsidian' } },
    manifest: { id: 'paste-for-research-bridge' }, reviewUI: { engine, refreshDesk() {} }
  };
  const receiver = new PoolReceiver(plugin);
  const request = { version: 1, kind: 'review-pool-excerpt', id: randomUUID(), token: 'paired',
    source: 'pfr', title: '重复测量', text: '同一被试先后接受多次测量，称为重复测量。' };
  const photo = { ...request, id: randomUUID(), item: randomUUID(), source: 'wanderread', image: true, text: '' };
  const unpaired = { ...request, id: randomUUID(), token: 'foreign' };
  const inbox = id => base + '/pool-inbox/' + id + '.json';
  const receipt = id => base + '/pool-receipts/' + id + '.json';
  for (const body of [request, photo, unpaired]) files.set(inbox(body.id), JSON.stringify(body));
  await Promise.all([receiver.receive(), receiver.receive()]);
  assert.equal(engine.pool.length, 2);
  assert.equal(engine.poolCards.length, 0);
  assert.equal(engine.data.logs.length, 0);
  assert.equal(JSON.parse(files.get(receipt(request.id))).hasText, true);
  assert.equal(JSON.parse(files.get(receipt(photo.id))).hasText, false);
  assert.equal(files.has(inbox(unpaired.id)), true);
  assert.equal(plugin.settings.enabled, false);

  const web = {...request, id:randomUUID(), text:'  已整理的网页段落\n', clipboardApp:'Chrome',
    title:'example.org', originURL:'https://example.org/reading#two'};
  const chat = {...request,id:randomUUID(),text:'甲：稍后讨论。\n乙：好。',clipboardApp:'微信',
    title:'微信',originURL:'file:///tmp/untrusted'};
  const webEntry = poolEntry(web), chatEntry = poolEntry(chat);
  assert.equal(webEntry.text, web.text);
  assert.equal(webEntry.originURL, web.originURL);
  assert.equal(chatEntry.clipboardApp, '微信');
  assert.ok(!chatEntry.originURL && !Object.hasOwn(chatEntry,'locationUnverified'));
  const samePage = poolEntry({...web,id:randomUUID(),originURL:'https://example.org/reading#three'});
  const webRows = studyRows([webEntry,samePage,chatEntry].map(row => ({
    id:randomUUID(),kind:'short-qa',version:1,file:'加工池.md',poolId:row.id
  })),[webEntry,samePage,chatEntry]);
  assert.equal(webRows[0].documentKey,webRows[1].documentKey);
  assert.notEqual(webRows[0].documentKey,webRows[2].documentKey);

  const confirmed = { ...photo, text: '图摘确认后的文字。' };
  files.set(inbox(photo.id), JSON.stringify(confirmed));
  files.set(inbox(request.id), JSON.stringify(request));
  await receiver.receive();
  assert.equal(engine.pool.length, 2);
  assert.equal(engine.pool.find(row => row.id === photo.id).text, confirmed.text);
  const withTranslation = { ...confirmed, version: 2, referenceTranslation: { text: 'Translated reference [1].', checkReferences: true } };
  files.set(inbox(photo.id), JSON.stringify(withTranslation));
  await receiver.receive();
  assert.deepEqual(engine.data.pool[photo.id].referenceTranslation, withTranslation.referenceTranslation);
  assert.equal(engine.data.pool[photo.id].text, confirmed.text);
  assert.equal(JSON.parse(files.get(receipt(photo.id))).hasReference, true);
  const changedQuote = { ...withTranslation, text: '不同的原文' };
  files.set(inbox(photo.id), JSON.stringify(changedQuote));
  await receiver.receive();
  assert.equal(JSON.parse(files.get(receipt(photo.id))).ok, false);
  assert.deepEqual(engine.data.pool[photo.id].referenceTranslation, withTranslation.referenceTranslation);
  await engine.parkPool(request.id, true);
  assert.equal(engine.data.pool[request.id].parked, true);
  await engine.parkPool(request.id, false);
  assert.equal(engine.data.pool[request.id].parked, undefined);
  const collision = poolEntry({ ...request, source: 'wanderread', item: randomUUID() });
  assert.ok((await engine.importPool([collision])).rejected[request.id]);

  const start = request.text.lastIndexOf('重复测量');
  const cloze = clozeCard(request.text, start, start + 4);
  assert.equal(cloze.answer, '重复测量');
  assert.ok(!cloze.question.includes('重复测量'));
  assert.throws(() => clozeCard('全部隐藏', 0, 4), /上下文/);
  await Promise.all([engine.savePoolCard(request.id, cloze), engine.savePoolCard(request.id, cloze)]);
  const card = engine.poolCards[0];
  assert.equal(card.poolId, request.id);
  assert.equal(engine.due([card]).length, 1);
  assert.equal(engine.data.logs.length, 0);
  await engine.rate(card, Rating.Good, engine.status(card).revision);
  const reopened = await new ReviewEngine(storage).init();
  assert.equal(reopened.poolCards.length, 1);
  assert.equal(reopened.due(reopened.poolCards).length, 0);
  assert.equal(reviewStats(reopened.poolCards, reopened.data, new Date(), true).recentWeek, 1);
  assert.equal(reviewStats(reopened.poolCards, reopened.data).recentWeek, 0);

  const paragraph = '随机分组控制选择偏差，盲法减少测量偏差。';
  const first = markCloze(paragraph, [], 0, 4);
  const second = markCloze(paragraph, [first], 11, 13);
  assert.equal(markCloze(paragraph, [first, second], 0, 4), first);
  assert.throws(() => markCloze(paragraph, [first, second], 2, 6), /重叠/);
  const changed = '在实验中，' + paragraph;
  assert.deepEqual(shiftClozes(paragraph, changed, [first, second]).map(range => changed.slice(range.start, range.end)), ['随机分组', '盲法']);
  assert.deepEqual(shiftClozes(paragraph, paragraph.replace('盲法', '遮蔽'), [first, second]), [first]);
  const groupId = randomUUID();
  const group = [first, second].map(range => ({ ...clozeCard(paragraph, range.start, range.end, '', range.id), groupId }));
  const collisionCard = { ...cloze, question: '同一编号的另一道题' };
  await assert.rejects(reopened.savePoolCards(request.id, [group[0], collisionCard]), /编号已存在/);
  assert.equal(reopened.poolCards.length, 1);
  await Promise.all([reopened.savePoolCards(request.id, group), reopened.savePoolCards(request.id, group)]);
  const reviewed = await new ReviewEngine(storage).init();
  const newCards = reviewed.poolCards.filter(row => row.groupId === groupId);
  assert.equal(newCards.length, 2);
  assert.equal(reviewed.due(newCards).length, 2);
  assert.deepEqual(newCards.map(row => row.answer), ['随机分组', '盲法']);
  assert.ok(newCards[0].question.includes('盲法') && newCards[1].question.includes('随机分组'));
  assert.equal(reviewed.data.logs.length, 1);

  const combined = combinedCloze(paragraph, [first, { ...second, hint: '研究方法' }]);
  assert.match(combined.question, /〔1〕控制选择偏差，〔2〕减少测量偏差/);
  assert.match(combined.question, /〔2〕研究方法/);
  assert.equal(combined.answer, '〔1〕 随机分组\n〔2〕 盲法');
  assert.equal(validCloze({ ...combined.cloze, blanks: [first, { ...second, start: first.end - 1 }] }), false);
  await reviewed.savePoolCard(request.id, combined);
  assert.equal(reviewed.poolCards.find(row => row.id === combined.id).cloze.blanks.length, 2);
  assert.equal(reviewed.data.logs.length, 1);

  const item = randomUUID(), acrossApps = randomUUID(), peer = randomUUID(), other = randomUUID();
  const pool = [
    { id: request.id, kind: 'wanderread', item, citekey: '', title: '方法学' },
    { id: acrossApps, kind: 'pfr', citekey: 'method:2026', title: '方法学' },
    { id: peer, kind: 'wanderread', item, citekey: 'method:2026', title: '方法学' },
    { id: other, kind: 'pfr', citekey: 'another', title: '社会调查' }
  ];
  const siblings = studyRows([newCards[0], newCards[1], { ...combined, poolId: acrossApps },
    { id: randomUUID(), kind: 'short-qa', version: 1, file: '其他.md', poolId: other }], pool);
  assert.ok(siblings.slice(0, 3).every(row => row.documentKey === siblings[0].documentKey));
  assert.equal(scopeRows(siblings, { documentKey: siblings[0].documentKey }).length, 3);
  assert.equal(scopeRows(siblings, { provider: '研贴' }).length, 2);
  assert.equal(pickInterleaved(siblings.slice(1), siblings[0]), siblings[3]);
  assert.equal(pickInterleaved(siblings.slice(1, 3), siblings[0]), siblings[2]);
  const today = new Date();
  const remaining = dueRows(siblings, { [siblings[3].card.id]: { state: { dueAt: new Date(+today + 3600000) } } }, today, () => .5);
  assert.equal(remaining.length, 3);
  assert.ok(remaining.every(row => row.card.id !== siblings[3].card.id));

  const one = { ...request, id: randomUUID(), text: '一条可批量管理的摘录。' };
  const two = { ...request, id: randomUUID(), text: '另一条可批量管理的摘录。' };
  const edits = [one.id, two.id];
  await reviewed.importPool([poolEntry(one), poolEntry(two)]);
  await reviewed.managePool(edits, 'park');
  assert.ok(edits.every(id => reviewed.data.pool[id].parked));
  await reviewed.managePool([one.id], 'unpark');
  const beforeTrash = raw;
  await assert.rejects(reviewed.managePool([one.id, request.id], 'trash'), /已制卡/);
  assert.equal(raw, beforeTrash);
  assert.ok(!reviewed.data.pool[one.id].trashedAt);
  rejectWrite = true;
  await assert.rejects(reviewed.managePool(edits, 'trash'), /保存失败/);
  assert.ok(edits.every(id => !reviewed.data.pool[id].trashedAt));
  assert.equal(raw, beforeTrash);
  rejectWrite = false;
  await reviewed.managePool(edits, 'trash');
  assert.ok(!reviewed.pool.some(row => edits.includes(row.id)));
  await assert.rejects(reviewed.savePoolCard(one.id, clozeCard(one.text, 0, 2)), /不在加工池/);
  const trashReopened = await new ReviewEngine(storage).init();
  assert.deepEqual(trashReopened.poolTrash.map(row => row.id).sort(), edits.toSorted());
  await trashReopened.managePool(edits, 'restore');
  assert.equal(trashReopened.data.pool[one.id].parked, undefined);
  assert.equal(trashReopened.data.pool[two.id].parked, true);
  assert.equal(trashReopened.data.pool[two.id].text, two.text);
  await trashReopened.managePool(edits, 'trash');
  await trashReopened.managePool(edits, 'purge');
  assert.equal(trashReopened.poolTrash.length, 0);
  assert.deepEqual(JSON.parse(raw).pool[one.id], { id: one.id, kind: 'pfr', discarded: true });
  plugin.reviewUI.engine = trashReopened;
  files.set(inbox(one.id), JSON.stringify(one));
  await receiver.receive();
  assert.equal(JSON.parse(files.get(receipt(one.id))).hasText, true);
  assert.ok(!trashReopened.pool.some(row => row.id === one.id));
  assert.equal(trashReopened.data.logs.length, 1);
  assert.equal(trashReopened.poolCards.length, reviewed.poolCards.length);

  const parent = poolEntry({ ...request, id: randomUUID(), clipboardApp: '信息', originURL: 'https://example.com/source#evidence',
    text: '先前的讨论\r\n评分依赖同一口径。\r\n另有材料。' });
  await trashReopened.importPool([parent]);
  const fragment = '评分依赖同一口径。';
  const from = parent.text.replace(/\r\n/g, '\n').indexOf(fragment);
  const narrow = () => trashReopened.narrowClipboardExcerpt(parent.id, parent.text, from, from + fragment.length);
  const [childId, retried] = await Promise.all([narrow(), narrow()]);
  assert.equal(childId, retried);
  const child = trashReopened.data.pool[childId];
  assert.equal(child.text, fragment);
  assert.equal(child.originURL, parent.originURL);
  assert.equal(child.parentId, parent.id);
  assert.equal(clipboardFingerprint(child), clipboardFingerprint(parent));
  assert.equal(trashReopened.data.pool[parent.id].text, parent.text);
  await assert.rejects(trashReopened.narrowClipboardExcerpt(parent.id, '原文变了', from, from + 3), /已改动/);

  const research = { version: 2, id: randomUUID(), created: new Date().toISOString(), claim: '统一口径足以提高一致性。',
    materials: [{ text: fragment }, { text: '部分地区采用统一口径后仍存在差异。' }],
    answer: { material: 1, decision: 'narrow', reason: '还应说明适用条件。' } };
  await trashReopened.savePoolCard(childId, research);
  const baseline = trashReopened.poolCards.find(card => card.id === research.id);
  await trashReopened.rate(baseline, Rating.Good, 0);
  const before = JSON.stringify(trashReopened.data.cards[research.id].state);
  const expected = { id: baseline.id, hash: baseline.hash, revision: 1 };
  const narrowed = { ...research, claim: '统一口径适用于哪些地区？' };
  const split = { ...research, id: randomUUID(), claim: '同一口径下还有哪些差异？' };
  rejectWrite = true;
  await assert.rejects(trashReopened.savePoolCards(childId, [narrowed, split], new Date(), expected), /保存失败/);
  rejectWrite = false;
  assert.equal(trashReopened.data.poolCards[research.id].claim, research.claim);
  assert.equal(trashReopened.data.poolCards[split.id], undefined);
  await trashReopened.savePoolCards(childId, [narrowed, split], new Date(), expected);
  assert.equal(trashReopened.data.poolCards[research.id].claim, narrowed.claim);
  assert.equal(trashReopened.data.poolCards[split.id].claim, split.claim);
  assert.equal(JSON.stringify(trashReopened.data.cards[research.id].state), before);
  assert.equal(trashReopened.data.cards[split.id].state.reps, 0);
  await assert.rejects(trashReopened.savePoolCards(childId, [narrowed], new Date(), expected), /改动/);

  console.log('Review pool: receipts, cloze and scopes, atomic batch changes, trash restore, and retry deduplication passed.');
}

async function testMobileInbox() {
  let raw = null, fail = false;
  const storage = {
    read: async () => raw,
    write: async data => { if (fail) throw Error('暂时无法保存'); raw = data; }
  };
  const folder = mobileInbox + '/已入池';
  const dirs = new Set([mobileInbox]);
  const files = new Map();
  const adapter = {
    exists: async path => dirs.has(path) || files.has(path), mkdir: async path => dirs.add(path),
    list: async dir => ({ files: [...files.keys()].filter(path => path.startsWith(dir + '/')) }),
    stat: async path => files.has(path) && { size: Buffer.byteLength(files.get(path)) },
    read: async path => files.get(path),
    rename: async (from, to) => {
      assert.ok(files.has(from) && !files.has(to));
      files.set(to, files.get(from));
      files.delete(from);
    }
  };
  const plugin = {
    app: { vault: { adapter, configDir: '.obsidian' } }, manifest: { id: 'test' },
    reviewUI: { engine: await new ReviewEngine(storage).init(), refreshDesk() {} }
  };
  const capture = (id, origin, text) =>
    ['---', 'yanxi_mobile: 1', 'capture: ' + id, 'captured_at: 2026-11-28T15:00:00+08:00', 'source: ' + origin, '---', text].join('\n');
  const origin = 'https://example.org/read?author=1#page-two';
  const text = '  原文 🌿\n\n    列表缩进\r\n  末行空格  \n';
  const original = capture('20261128150000-100-200', origin, text);
  files.set(mobileInbox + '/手机一.md', original);
  files.set(mobileInbox + '/只存链接.md', capture('20261128150001-100-200', origin, ''));
  const unrelated = mobileInbox + '/普通笔记.md';
  files.set(unrelated, '普通 Markdown 不参与收件。');
  const receiver = new PoolReceiver(plugin);
  fail = true;
  await assert.rejects(receiver.receive(), /暂时无法保存/);
  assert.equal(files.get(mobileInbox + '/手机一.md'), original);
  assert.equal(plugin.reviewUI.engine.pool.length, 0);
  fail = false;
  await Promise.all([receiver.receive(), receiver.receive()]);
  let entries = plugin.reviewUI.engine.pool;
  assert.equal(entries.length, 2);
  assert.equal(entries.find(entry => !entry.parked).text, text);
  assert.equal(entries.find(entry => !entry.parked).originURL, origin);
  assert.equal(entries.find(entry => !entry.parked).capturedAt, '2026-11-28T07:00:00.000Z');
  assert.equal(entries.find(entry => entry.parked).text, origin);
  assert.ok(entries.every(entry => entry.kind === 'mobile'));
  assert.equal(files.get(folder + '/手机一.md'), original);
  assert.ok(files.has(unrelated));
  // A late iCloud copy might have a different file name or return after restart.
  files.set(mobileInbox + '/手机一 - 副本.txt', original);
  files.set(mobileInbox + '/手机一.md', original);
  plugin.reviewUI.engine = await new ReviewEngine(storage).init();
  await new PoolReceiver(plugin).receive();
  entries = plugin.reviewUI.engine.pool;
  assert.equal(entries.length, 2);
  assert.equal([...files].filter(([path, value]) => path.startsWith(folder + '/') && value === original).length, 3);
  assert.ok(files.has(unrelated));
  console.log('Mobile inbox: original text and URL, link-only routing, failed save, archive and replay passed.');
}

run().then(testMobileInbox).catch(error => { console.error(error); process.exitCode = 1; });
