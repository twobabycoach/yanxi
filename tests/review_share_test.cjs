// SPDX-License-Identifier: MPL-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const { combinedCloze } = require('../src/review-pool.cjs');
const { shareText, shareContent, shareSource, shareSourceFields, shareCardFields, shareFooter } = require('../src/review-share.cjs');
const { templates, layoutShareCard, wrapCardText } = require('../src/review-share-layout.cjs');

test('share content keeps authored ideas and omits hidden comments, link targets and hints', () => {
  const content = shareContent({ version: 1, question: '**为什么**要核查[出处](https://example.com/record)？',
    answer: '比较 [[私有/工作笔记|原段]] 和正文。\n<!-- 内部回链 -->\n公式 a*b*c。', hint: '提示' });
  assert.deepEqual(content, { question: '为什么要核查出处？', answer: '比较 原段 和正文。\n\n公式 a*b*c。' });
  assert.equal(shareText('%% 配对信息 %%文字 ![说明](https://example.com/x.png)'), '文字 说明');
  const cloze = combinedCloze('保持原句，检查条件。', [{ start: 0, end: 2, hint: '别分享' }, { start: 7, end: 9, hint: '' }]);
  assert.deepEqual(shareContent(cloze), { cloze: true, question: '〔1〕原句，检查〔2〕。', answer: '〔1〕 保持\n〔2〕 条件' });
});

test('research share attaches only the chosen basis and its recorded source', async () => {
  const material = { source: { id: 'basis', kind: 'wanderread', item: 'paper' }, text: '样本只覆盖同一类文献。' };
  const card = { version: 2, claim: '这个效应适用于所有文献。', materials: [{ source: { id: 'seed', kind: 'pfr' }, text: '无关材料' }, material],
    answer: { material: 1, decision: 'narrow', reason: '把结论限于该样本。', followUp: '私人待核笔记' }, poolId: 'seed', file: '研习/加工池.md' };
  const ui = { engine: { data: { pool: {
    seed: { title: '私人聊天' }, basis: { kind: 'wanderread', item: 'paper', title: '实验材料', locator: 'PDF 第 3 页', citekey: 'Trial2025' }
  } } } };
  assert.deepEqual(shareContent(card), { prompt: '这句话该怎么写？', question: '这个效应适用于所有文献。', decision: '写得更窄',
    answer: '把结论限于该样本。', basis: material.text });
  assert.deepEqual(await shareSourceFields(ui, card), [
    ['source', '出处名称', '实验材料'], ['locator', '页码或位置', 'PDF 第 3 页'], ['citekey', '引文键', '@Trial2025']
  ]);
});

test('older note sources and optional data use recorded values without exposing paths or scheduler parameters', async () => {
  const entry = { file: { path: '私人目录/文献笔记.md' }, text: 'PDF 第 39 页\n\n> 摘录\n\n[@Oakley2025, p. 39]', originURL: 'obsidian://private' };
  assert.deepEqual(shareSource(entry), [
    ['source', '笔记名称', '文献笔记'], ['locator', '页码或位置', 'PDF 第 39 页'], ['citekey', '引文键', '@Oakley2025']
  ]);
  assert.deepEqual(shareSource({ title: '网页原文', originURL: 'https://example.org/original?a=1' }), [
    ['source', '出处名称', '网页原文'], ['url', '原文网址', 'https://example.org/original?a=1']
  ]);
  const ui = { engine: { data: {} }, sources: { resolve: async ref => ({ entry: ref.id === 'legacy' ? entry : null }) } };
  assert.deepEqual(await shareSourceFields(ui, { version: 1, excerptID: 'legacy', file: '其他/改名.md' }), shareSource(entry));
  assert.deepEqual(shareCardFields({ version: 1, created: null }, { state: { reps: 0, difficulty: 3, dueAt: '2027-01-01' } }),
    [['kind', '题型', '短问答'], ['reviews', '作答次数', '已作答 0 次']]);
  const fields = [...shareSource(entry), ...shareCardFields({ version: 1 }, { state: { reps: 1 } })];
  assert.ok(Object.values(shareFooter(fields, new Set())).every(value => !value));
  assert.deepEqual(shareFooter(fields, new Set(['locator', 'citekey', 'kind'])), { source: undefined, locator: 'PDF 第 39 页',
    citekey: '@Oakley2025', url: undefined, cardInfo: '短问答' });
});

test('Chinese titles prefer a clause boundary and keep paired punctuation with the adjacent text', () => {
  const ctx = { measureText: text => ({ width: [...text].length * 20 }) };
  assert.deepEqual(wrapCardText(ctx, '当样本只来自三所高校，结论可以推广到所有研究者吗？', 340, true),
    ['当样本只来自三所高校，', '结论可以推广到所有研究者吗？']);
  const line = '如果研究对象是高校（校内样本），哪些条件允许它的结论外推？';
  const wrapped = wrapCardText(ctx, line, 220, true);
  assert.equal(wrapped.join(''), line);
  assert.ok(wrapped.every(part => !/^[），。？]/.test(part) && !/（$/.test(part)));
  assert.deepEqual(wrapCardText(ctx, '先把结论限定在研究实际覆盖的人群和情境。若要推广到其他研究者，需要补充证据，说明影响结果的条件在那里也成立。', 456),
    ['先把结论限定在研究实际覆盖的人群和情境。', '若要推广到其他研究者，需要补充证据，', '说明影响结果的条件在那里也成立。']);
  const mixed = wrapCardText(ctx, '先核对 FSRS-7 与 @Methods2026，再看实际区间。', 260, true);
  assert.ok(mixed.some(line => line.includes('FSRS-7')) && mixed.some(line => line.includes('@Methods2026，')));
  const citekey = '@Fieldwork_ServiceAccess_StudyDesign_RecordedCoverage';
  const citationLines = wrapCardText(ctx, citekey, 360);
  assert.equal(citationLines.join(''), citekey);
  assert.ok(citationLines.slice(0, -1).every(line => line.endsWith('_')));
});

test('all card layouts keep the full answer, independent citation fields and optional evidence', () => {
  const ctx = { measureText: text => ({ width: [...text].length * 16 }) };
  const content = { question: '条件为什么重要？', decision: '写得更窄', answer: '研究设计可比较。'.repeat(55) + 'X'.repeat(90), basis: '原始判据。' };
  for (const kind of Object.keys(templates)) {
    const alone = layoutShareCard(ctx, content, {}, kind, false);
    const rich = layoutShareCard(ctx, content, { source: '示例文献', locator: 'PDF 第 39 页', citekey: '@Example2026' }, kind, true);
    const lines = alone.blocks.flatMap(block => block.lines);
    assert.equal(lines.slice(lines.indexOf('写得更窄') + 1).join(''), content.answer);
    assert.ok(alone.blocks.every(block => block.lines.every(line => !/^[。，、？]/.test(line)
      && ctx.measureText(line).width <= 720 - block.x - templates[kind].right)));
    assert.ok(alone.height < rich.height && rich.areas.basis && !alone.areas.footer);
    assert.equal(rich.blocks.find(block => block.role === 'title').lines.join(''), '示例文献');
    assert.equal(rich.blocks.at(-1).lines.join(''), 'PDF 第 39 页  ·  @Example2026');
  }
  const paragraph = '把结论限定在研究覆盖的人群和情境。若要推广到其他群体，需要额外证据说明这些条件依然成立。';
  const short = layoutShareCard({ measureText: text => ({ width: [...text].length * 25 }) }, { question: '问题', answer: paragraph }, {}, 'paper', false);
  const answer = short.blocks.at(-1).lines;
  assert.equal(answer.join(''), paragraph);
  assert.ok(answer.at(-1).length > 5, 'a short last line is redistributed without dropping words');
});

test('portrait layouts use a 4:5 starting height and align both sheets on a shared body axis', () => {
  const ctx = { measureText: text => ({ width: [...text].length * 21 }) };
  const card = { question: '这条结论可推广到哪里？', answer: '先查样本和适用条件。' };
  for (const style of Object.keys(templates)) {
    const portrait = layoutShareCard(ctx, card, { source: '方法讲义', citekey: '@Demo2026' }, style, false, 'portrait');
    assert.equal(portrait.height * 4, portrait.width * 5);
    assert.ok(portrait.areas.question.end < portrait.areas.question.fold
      && portrait.areas.question.fold < portrait.areas.answer.top);
    assert.ok(portrait.areas.footer.top > portrait.areas.answer.end && portrait.areas.footer.end < portrait.height);
    const aligned = portrait.blocks.filter(block => ['question', 'answer', 'title', 'detail'].includes(block.role));
    assert.ok(aligned.every(block => block.x === templates[style].inset));
  }
  const info = layoutShareCard(ctx, card, { cardInfo: '短问答' }, 'index', false, 'portrait');
  const rail = info.blocks.find(block => block.role === 'label' && block.section === 'footer');
  assert.ok(rail.x + ctx.measureText(rail.lines.join('')).width < templates.index.inset);
  const notes = layoutShareCard(ctx, { ...card, answer: card.answer.repeat(160) }, {}, 'notes', false, 'portrait');
  assert.ok(notes.height > 900);
  assert.equal(notes.blocks.find(block => block.role === 'question').x, notes.blocks.find(block => block.role === 'answer').x);
});

test('short portrait questions have room to lead while their citations stay at the foot', () => {
  const ctx = {
    font: '',
    measureText(text) { return { width: [...text].length * Number(this.font.match(/(\d+)px/u)?.[1] || 20) }; }
  };
  const footer = { source: '方法笔记', locator: 'PDF 第 3 页', citekey: '@Study2026' };
  const short = layoutShareCard(ctx, { question: '如何外推？', answer: '换一个情境再核对。' }, footer, 'paper', false, 'portrait');
  const medium = layoutShareCard(ctx, { question: '如何外推？', answer: '换一个情境再核对。'.repeat(6) }, footer, 'paper', false, 'portrait');
  const title = short.blocks.find(block => block.role === 'question');
  assert.ok(Number(title.font.match(/(\d+)px/u)?.[1]) > templates.paper.questionSize);
  assert.match(short.blocks.find(block => block.role === 'answer').font, /^400 32px /u);
  assert.equal(short.height, medium.height);
  assert.ok(Math.abs(short.areas.footer.end - medium.areas.footer.end) <= 15);
  assert.ok(short.height - short.areas.footer.end <= templates.paper.end + 15);
});
