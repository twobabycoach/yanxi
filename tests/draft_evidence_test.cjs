// SPDX-License-Identifier: MPL-2.0
const assert = require('node:assert/strict');
const { captureDraftSelection, locateDraftSelection, rankExcerpts, evidenceMatches,
  evidenceBlock, evidenceInsertion, draftUsages, readDraftEvidence } = require('../src/draft-evidence.cjs');
const { LocalReviewAssist } = require('../src/local-review-assist.cjs');
const { draftOverview, draftPriority, pendingPosition, appliedFollowUps, followUpApplied, withdrawEvidence } = require('../src/draft-overview.cjs');
const { randomUUID } = require('crypto');
const { validFollowUp } = require('../src/research-record.cjs');

const claim = '统一评分量表能提高跨地区研究的评分一致性。';
const doc = (left, right) => left + '\n' + claim + '\n' + right;
const original = doc('前一段的论证', '后一段的分析');
const from = original.indexOf(claim);
const fakeEditor = {
  getValue: () => original,
  getCursor: where => where === 'to' ? from + claim.length : from,
  posToOffset: offset => offset
};
const anchor = captureDraftSelection(fakeEditor);
assert.equal(anchor.claim, claim);
assert.deepEqual(locateDraftSelection(original, anchor), { start: from, end: from + claim.length });
const edited = doc('前一段有改动并多了一行\n材料说明', '后一段的分析');
assert.equal(locateDraftSelection(edited, anchor).start, edited.indexOf(claim));
assert.equal(locateDraftSelection(doc('新段落', '另一个新的段落') + '\n' + claim, anchor), null);
assert.equal(locateDraftSelection(original.replace(claim, '另一个判断。'), anchor), null);
const priorityItem = randomUUID(), priorityNote = randomUUID(), adjacentNote = randomUUID();
const ready = { when: 'note', material: { source: { kind: 'pfr', id: randomUUID() } } };
const future = { ...ready, when: 'date', day: '2030-12-01' };
const otherNote = randomUUID();
const now = new Date('2026-11-23T10:00:00+08:00');
const soon = +now / 1000;
const priority = draftPriority([
  { start: 0, used: [{ item: priorityItem, note: priorityNote }], pending: [future, ready] },
  { start: null, used: [], pending: [{ ...ready, material: { source: { item: otherNote, id: otherNote } } }] }
], [
  { item: priorityItem, note: adjacentNote, date: soon - 100 },
  { item: priorityItem.toUpperCase(), note: priorityNote, date: soon - 10 },
  { item: priorityItem, note: randomUUID(), date: soon + 10 },
  { item: otherNote, note: otherNote, date: soon - 1000 }
], now);
assert.deepEqual(priority.pending, [ready]);
assert.deepEqual(priority.reading.map(row => row.note), [priorityNote]);
assert.equal(locateDraftSelection(doc('两侧文字都已经不同', '改过的后文'), anchor, { requireContext: true }), null);
assert.equal(locateDraftSelection(edited, anchor, { requireContext: true }).start, edited.indexOf(claim));

const returnURL = 'wanderread://read?item=example&note=example';
const expected = { evidence: 'ticket', draft: 'draft', item: 'item', note: 'note', url: returnURL };
const packet = { version: 1, id: 'ticket', draft: 'draft', item: 'item', note: 'note',
  quote: '评分一致性由 0.64 升至 0.81。\n第二行写了 [图 1]。', title: '跨地区研究',
  location: 'PDF 第 2–3 页 · 版面 42–43', citekey: 'Test2026', citationLocator: 'pp. 42–43' };
const evidence = evidenceBlock(packet, expected);
assert.equal(evidence, '> 评分一致性由 0.64 升至 0.81。\n> 第二行写了 \\[图 1\\]。\n>\n> PDF 第 2–3 页 · 版面 42–43 · [@Test2026, pp. 42–43] · [漫读原文](' + returnURL + ')');
assert.throws(() => evidenceBlock({ ...packet, note: 'other' }, expected), /不一致/);
assert.throws(() => evidenceBlock({ ...packet, id: 'other' }, expected), /不一致/);
assert.match(evidenceBlock({ ...packet, citekey: '', citationLocator: '' }, expected), /跨地区研究 · PDF 第 2–3 页/);
assert.match(evidenceBlock({ ...packet, citekey: '', citationLocator: '' }, { ...expected, savedCitekey: 'Prior2026' }), /\[@Prior2026\]/);
assert.doesNotMatch(evidenceBlock({ ...packet, citationLocator: 'p. 42]\n改写' }, expected), /改写|p\. 42/);

for (const nl of ['\n', '\r\n']) {
  const prefix = ['# 论证', '', '需要交代前提。' + claim + '解释局限。', '同一段还没结束。'].join(nl);
  const tail = nl + nl + '后面的段落。' + nl;
  const source = prefix + tail;
  const range = { start: source.indexOf(claim), end: source.indexOf(claim) + claim.length };
  const { offset, inserted } = evidenceInsertion(source, range, evidence);
  assert.equal(offset, prefix.length);
  const updated = source.slice(0, offset) + inserted + source.slice(offset);
  assert.equal(updated, prefix + nl + nl + evidence.replace(/\n/g, nl) + tail);
  assert.deepEqual(evidenceInsertion(updated, range, evidence), { offset, inserted: '' });
}
const fenced = '\x60\x60\x60text\n' + claim + '\n\x60\x60\x60';
assert.equal(evidenceInsertion(fenced, { start: fenced.indexOf(claim), end: fenced.indexOf(claim) + claim.length }, evidence), null);

const itemID = '21dab3e6-0eed-489e-9a9a-c890ef759d4e';
const noteID = '78b532ee-70f7-4fec-a4c3-992be4f8c99c';
const usageID = 'ef506199-1573-4f7e-9b20-465cb51ef531';
const usageLink = 'wanderread://read?item=' + itemID + '&note=' + noteID;
const quoted = evidence.replace(returnURL, usageLink);
const paper = '# 老标题\n\n## 研究设计\n\n前句。' + claim + '后句。\n下一行也属于这一段。\n\n其他段落。';
const selected = { start: paper.indexOf(claim), end: paper.indexOf(claim) + claim.length };
const add = evidenceInsertion(paper, selected, quoted, usageID);
const saved = paper.slice(0, add.offset) + add.inserted + paper.slice(add.offset);
assert.deepEqual(evidenceInsertion(saved, selected, quoted, usageID), { offset: add.offset, inserted: '' });
const [use] = draftUsages(saved);
assert.equal(use.id, usageID + ':1');
assert.equal(use.item, itemID);
assert.equal(use.note, noteID);
assert.equal(use.section, '研究设计');
assert.equal(use.paragraph, '前句。' + claim + '后句。 下一行也属于这一段。');
assert.equal(saved.slice(use.start, use.end), use.paragraph.replace(' 下一行', '\n下一行'));
const renamed = saved.replace('老标题', '全新标题').replace('前句。', '正文也有过修改。');
assert.equal(draftUsages(renamed)[0].id, use.id);
assert.equal(draftUsages(saved.replace(/ <!-- pfr-draft-use:[^>]+>/, ''))[0].paragraph, use.paragraph);
assert.equal(draftUsages(saved.replace(/ \[漫读原文\].+/, '')).length, 0);
const twoUses = saved.replace('\n\n其他段落。', '\n\n' + quoted + '\n\n其他段落。');
assert.equal(draftUsages(twoUses).length, 2);
assert.equal(draftUsages(twoUses)[1].paragraph, use.paragraph);
const differentUses = saved + '\n\n## 另一节\n\n这是另一处引用所在的正文。\n\n' + quoted;
assert.deepEqual(draftUsages(differentUses).map(row => row.paragraph), [use.paragraph, '这是另一处引用所在的正文。']);
assert.equal(draftUsages('\x60\x60\x60md\n' + saved + '\n\x60\x60\x60').length, 0);
assert.equal(draftUsages('<!-- wanderread-document:' + itemID + ' -->\n\n' + quoted +
  '\n\n<!-- wanderread-note:' + noteID + ' -->').length, 0);

const clipURL = 'pfr://excerpt?note=' + noteID + '&vault=%E8%AF%95%E9%AA%8C';
const web = 'https://example.org/research/(methods)?edition=2#sample';
const clipPacket = { version: 1, id: 'ticket', draft: 'draft', note: noteID, quote: '甲：保留这条。\n乙：看原链接。', title: '网页案例' };
const clipExpected = { evidence: 'ticket', draft: 'draft', note: noteID, url: clipURL, kind: 'pfr', clipboardApp: 'Chrome', originURL: web };
const clip = evidenceBlock(clipPacket, clipExpected);
assert.equal(clip, '> 甲：保留这条。\n> 乙：看原链接。\n>\n> 网页案例 · Chrome · [原出处](<' + web + '>) · [研贴摘录](' + clipURL + ')');
const chat = evidenceBlock({ ...clipPacket, title: '微信' }, { ...clipExpected, clipboardApp: '微信', originURL: 'file:///tmp/not-a-source' });
assert.equal(chat.split('\n').at(-1), '> 微信 · [研贴摘录](' + clipURL + ')');
const clipInsert = evidenceInsertion(paper, selected, clip, usageID);
const withClip = paper.slice(0, clipInsert.offset) + clipInsert.inserted + paper.slice(clipInsert.offset);
assert.equal(draftUsages(withClip)[0].item, null);
assert.equal(draftUsages(withClip)[0].note, noteID);
assert.equal(draftUsages(withClip)[0].paragraph, use.paragraph);
assert.equal(draftUsages(withClip.replace('老标题', '已移动的稿件'))[0].id, usageID + ':1');

const draftPath = '稿件/评分实验.md';
const mixed = saved.replace('\n\n其他段落。', '\n\n' + clip + '\n\n其他段落。 ^check-limit');
const waitForSource = { file: draftPath, claim, draft: { excerpt: claim }, question: '两地训练时长相同吗？' };
const anchored = { file: draftPath, draft: { block: 'check-limit', excerpt: '已改写的句子' }, question: '补一个反例' };
const lost = { file: draftPath, draft: { excerpt: '已从稿件删去的句子' }, question: '检查限定条件' };
const elsewhere = { ...waitForSource, file: '其他稿件.md' };
const overview = draftOverview(mixed, draftPath, [lost, waitForSource, anchored, elsewhere]);
assert.equal(overview.length, 3);
assert.equal(overview[0].paragraph, use.paragraph);
assert.deepEqual(overview[0].used.map(item => item.item), [itemID, null]);
assert.match(overview[0].used[0].excerpt, /\[图 1\]/);
assert.equal(overview[0].used[1].originURL, web);
assert.equal(overview[0].used[1].reference, '网页案例 · Chrome');
assert.deepEqual(overview[0].pending, [waitForSource]);
assert.equal(overview[1].paragraph, '其他段落。');
assert.deepEqual(overview[1].pending, [anchored]);
assert.equal(overview[2].start, null);
assert.deepEqual(overview[2].pending, [lost]);
assert.equal(pendingPosition(mixed + '\n\n' + claim, waitForSource), null);
assert.equal(draftOverview(mixed.replace(web, 'javascript:alert(1)'), draftPath, [])[0].used[1].originURL, '');
assert.deepEqual(draftOverview('未曾带回证据的空稿件。', draftPath, []), []);

const followUpID = 'd50921a1-5da9-4ae6-b217-165855e1cc65';
const pendingClip = { ...waitForSource, id: followUpID, material: { source: { kind: 'pfr', id: noteID } } };
const insertAt = (text, change) => text.slice(0, change.offset) + change.inserted + text.slice(change.offset);
for (const nl of ['\n', '\r\n']) {
  const body = paper.replace(/\n/g, nl);
  const range = pendingPosition(body, pendingClip);
  const inserted = evidenceInsertion(body, range, clip, usageID, followUpID);
  const applied = insertAt(body, inserted);
  assert.equal(applied.slice(0, inserted.offset) + applied.slice(inserted.offset + inserted.inserted.length), body);
  assert.equal(followUpApplied(appliedFollowUps(draftUsages(applied)), pendingClip), true);
  assert.equal(followUpApplied(appliedFollowUps(draftUsages(applied)), { ...pendingClip,
    material: { source: { kind: 'pfr', id: itemID } } }), false);
  assert.equal(draftOverview(applied, draftPath, [pendingClip])[0].pending.length, 0);
  assert.equal(draftOverview(body, draftPath, [pendingClip])[0].pending.length, 1);
  assert.deepEqual(draftOverview(body, draftPath, [{ ...pendingClip, dismissed: true }]), []);
  assert.equal(evidenceInsertion(applied, range, clip, usageID, followUpID).inserted, '');
}
const reused = evidenceInsertion(mixed, pendingPosition(mixed, pendingClip), clip, usageID, followUpID);
assert.match(reused.inserted, /^ <!-- pfr-follow-up:/);
const reusedText = insertAt(mixed, reused);
assert.deepEqual(draftUsages(reusedText).map(row => row.id), draftUsages(mixed).map(row => row.id));
assert.equal(draftUsages(reusedText).length, 2);
assert.equal(followUpApplied(appliedFollowUps(draftUsages(reusedText)), pendingClip), true);
const archivedPath = '材料/旧摘录 (二).md';
const archiveLink = 'obsidian://pfr-excerpt?vault=Test&file=' + encodeURIComponent(archivedPath).replace('(', '%28').replace(')', '%29') + '&id=' + noteID;
const archiveBlock = clip.replace(clipURL, archiveLink);
const archivedDraft = insertAt(paper, evidenceInsertion(paper, selected, archiveBlock, usageID, followUpID));
assert.equal(draftUsages(archivedDraft, { details: true })[0].archivedPath, archivedPath);
assert.equal(followUpApplied(appliedFollowUps(draftUsages(archivedDraft)), pendingClip), true);

const clipSource = { kind: 'pfr', id: noteID, path: '摘录.md' };
for (const newline of ['\n', '\r\n']) {
  const originalDraft = ['# 证据', '', claim, '', clip, '', clip, '', '邻段和手写引文保留。', '', '> 我的材料札记。']
    .join('\n').replace(/\n/g, newline);
  const index = readDraftEvidence(originalDraft, { details: true });
  const removed = withdrawEvidence(originalDraft, index, index.uses[0], draftPath, [], clipSource);
  const editedDraft = originalDraft.slice(0, removed.from) + removed.replacement + originalDraft.slice(removed.to);
  const pending = removed.records[0];
  assert.equal(validFollowUp(pending), true);
  assert.equal(pending.recheck.block, clip);
  assert.equal(pending.recheck.originURL, web);
  assert.equal(draftUsages(editedDraft).length, 1);
  assert.equal(editedDraft.split(newline).filter(line => !line.startsWith('>') && !line.startsWith('<!--')).join(newline),
    originalDraft.split(newline).filter(line => !line.startsWith('>')).join(newline));
  assert.equal(pendingPosition(editedDraft, pending).text, claim);
  assert.equal(pendingPosition(editedDraft.replace(claim, '修改后的原段。'), pending).text, '修改后的原段。');
  assert.equal(draftOverview(editedDraft, draftPath, [pending])[0].pending.length, 1);
  assert.equal(draftOverview(originalDraft, draftPath, [pending])[0].pending.length, 0);
  const reinstated = insertAt(editedDraft, evidenceInsertion(editedDraft, pendingPosition(editedDraft, pending), clip, usageID, pending.id));
  assert.equal(draftOverview(reinstated, draftPath, [pending])[0].pending.length, 0);
}
const attached = { ...pendingClip, material: { source: clipSource, text: '以前留下的摘录' } };
const linkedIndex = readDraftEvidence(reusedText, { details: true });
const withdrawn = withdrawEvidence(reusedText, linkedIndex, linkedIndex.uses[1], draftPath, [attached], clipSource);
assert.equal(withdrawn.records[0].id, attached.id);
assert.equal(withdrawn.records[0].question, attached.question);
const changedFooter = reusedText.replace(clipURL + ')', clipURL + ') 我的附注');
const changedIndex = readDraftEvidence(changedFooter, { details: true });
assert.throws(() => withdrawEvidence(changedFooter, changedIndex, changedIndex.uses[1], draftPath, [attached], clipSource), /其他文字/);

const pool = { kind: 'wanderread', item: 'm', id: 'a', poolId: 'a', locator: 'PDF 第 2 页',
  file: { path: 'pool.md', basename: '评分实验' }, text: '统一评分量表组的评分一致性由 0.64 升至 0.81。' };
const archived = { kind: 'pfr', id: 'b', file: { path: '约束.md' },
  text: '## 摘录\n\n> 统一评分量表只有在评审员受同等训练时，才提高评分一致性。\n\n自己的注释不属于原摘录。' };
const counter = { kind: 'pfr', id: 'c', file: { path: '反例.md' },
  text: '> 统一评分量表组反而降低评分一致性。' };
const unrelated = { kind: 'pfr', id: 'd', file: { path: '历表.md' }, text: '将近小雪时节。' };
const self = { kind: 'pfr', id: 'e', file: { path: '稿件.md' }, text: claim, start: 0, end: original.length };
const candidates = rankExcerpts([pool, { ...pool, file: { path: '重复的归档.md' } }, archived, counter, unrelated, self],
  claim, { file: self.file, anchor });
assert.equal(candidates.length, 3);
assert.equal(candidates.find(c => c.entry === pool).locator, pool.locator);
assert.equal(candidates.find(c => c.entry === archived).passage, '统一评分量表只有在评审员受同等训练时，才提高评分一致性。');
assert.equal(rankExcerpts([archived], '标准化培训', null).length, 0);

const replyFor = rows => ({ message: { content: JSON.stringify({ matches: rows }) } });
const modelRows = [
  ...candidates.map((c, i) => ({ id: i + 1, role: c.entry === pool ? 'support' : c.entry === archived ? 'limit' : 'counter',
    quote: c.passage, why: '仍须核对原段。' })),
  { id: 42, role: 'support', quote: '不存在的出处', why: '虚构' }
];
assert.equal(evidenceMatches(replyFor(modelRows), candidates).size, 3);
assert.equal(evidenceMatches(replyFor([{ id: 1, role: 'support', quote: '编造一段够长的话' }]), candidates).size, 0);
assert.throws(() => evidenceMatches({ done_reason: 'length' }, candidates), /完整/);

(async () => {
  let input;
  const model = new LocalReviewAssist(async (port, route, { body }) => {
    assert.equal(port, 11593);
    if (route === '/api/tags') return { models: [{ model: 'local:latest', size: 100 }] };
    if (route === '/api/show') return { capabilities: ['completion'], details: { format: 'gguf' }, modelfile: 'FROM /tmp/weights' };
    input = JSON.parse(body.messages[1].content);
    return replyFor(modelRows);
  });
  const result = await model.classifyEvidence({}, claim, candidates);
  assert.equal(result.labels.size, 3);
  assert.equal(input.稿句, claim);
  assert.deepEqual(Object.keys(input.摘录[0]), ['id', '原文']);
  assert.doesNotMatch(JSON.stringify(input), /稿件\.md|pool\.md|自己的注释/);
  console.log('Draft evidence: retrieval, sentence anchors and grounded model labels passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
