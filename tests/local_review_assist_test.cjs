// SPDX-License-Identifier: MPL-2.0
const assert = require('node:assert/strict');
const { LocalReviewAssist, localAssistOptions } = require('../src/local-review-assist.cjs');

const call = (name, size = 17_000_000_000) => ({ name, size });
const details = { capabilities: ['completion'], details: { format: 'gguf' }, modelfile: 'FROM /tmp/local-weights\n' };
let checks = 0;
function check(value, name) { checks++; assert.ok(value, name); }
async function rejects(work, match, name) { await assert.rejects(work, match, name); checks++; }

(async () => {
  const requests = [];
  let next = { message: { content: '{"question":"对照组在后测中使用了同一种评分量表吗？"}' }, done_reason: 'stop' };
  const client = new LocalReviewAssist(async (port, route, options) => {
    requests.push({ port, route, options });
    if (route === '/api/tags') return { models: [
      call('an-alias-cloud:latest'), call('fake-remote:latest'), call('index-translate-9b:q8_0'),
      call('bge-m3:latest'), call('qwen3.8:27b')
    ] };
    if (route === '/api/show') {
      const name = options.body.model;
      if (name.startsWith('bge-')) return { ...details, capabilities: ['embedding'] };
      if (name.startsWith('fake')) return { ...details, remote_host: 'example.invalid' };
      return details;
    }
    if (route === '/api/chat') return next;
    throw Error('Unexpected route');
  });

  const clean = localAssistOptions({ port: 600_000, enabled: false, model: 'large-cloud:latest' });
  check(clean.port === 11593 && clean.model === '' && !clean.enabled, 'invalid port and cloud names cannot become a request destination');
  const names = await client.models(11593);
  check(names.join() === 'index-translate-9b:q8_0,qwen3.8:27b' &&
    !requests.some(x => x.options.body?.model.startsWith('an-alias')), 'only installed local completion weights appear in model selection');
  const observed = await client.suggest({}, { claim: '使用写作工具提高独立能力。', materials: ['甲'.repeat(1000)], hidden: 'never include this' });
  const request = requests.find(x => x.route === '/api/chat');
  const payload = JSON.parse(request.options.body.messages[1].content);
  check(observed.model === 'qwen3.8:27b' && request.port === 11593
    && payload.材料[0].length === 460 && !JSON.stringify(payload).includes('never include this'),
    'auto mode prefers a general model, with only bounded, selected input');
  check(observed.question === '对照组在后测中使用了同一种评分量表吗？' && request.options.body.think === false,
    'one formatted candidate is returned for user review');
  const used = requests.length;
  await rejects(() => client.suggest({ enabled: false }, { claim: '原句' }), /关闭/, 'disabled mode never starts a request');
  await rejects(() => client.suggest({}, {}), /先选/, 'empty context is handled in the editor');
  check(requests.length === used, 'read-only metadata is not requested for disabled or empty input');

  next = { message: { content: '{"question":"这个结论正确。"}' } };
  await rejects(() => client.suggest({}, { claim: '原句' }), /直接核对的问题/, 'conclusions cannot pass as questions');
  next = { message: { content: '{"question":"这个判断是否成立？","grade":4}' } };
  await rejects(() => client.suggest({}, { claim: '原句' }), /直接核对的问题/, 'unexpected model-supplied grades are rejected');
  await rejects(() => client.suggest({ model: 'gone:latest' }, { claim: '原句' }), /已选模型/, 'an explicitly selected missing model is surfaced');
  const frame = { frame: 'outline', materials: ['论文比较了同一制度在不同城市的执行。'], answer: '自己写下的秘密回答' };
  next = { message: { content: '{"question":"比较城市政策时，为什么要先交代可比口径？"}' } };
  const study = await client.suggestReviewQuestion({}, frame);
  const studyPayload = JSON.parse(requests.findLast(entry => entry.route === '/api/chat').options.body.messages[1].content);
  check(study.question.includes('可比口径') && studyPayload.练习 === '论文大纲' && !JSON.stringify(studyPayload).includes(frame.answer),
    'frame question drafting uses selected source and purpose without reading the answer field');
  next = { message: { content: '{"question":"为什么需要这个口径？","answer":"意外附上的答案"}' } };
  await rejects(() => client.suggestReviewQuestion({}, frame), /直接核对的问题/, 'the question output cannot include an authored answer');
  const judgment = { kind: 'research', question: '结果适用于所有学科。', answer: '样本只包括历史学研究者。',
    materials: ['材料中的观测只来自历史学。', '全文假设了跨学科的相同条件。'], decision: '写得更窄' };
  const materialQuestion = '只纳入历史学研究者的观测，能把结论推广到哪些学科？';
  next = { message: { content: JSON.stringify({ question: materialQuestion + '请说明判断依据。' }) }, done_reason: 'stop' };
  const question = await client.suggestReviewQuestion({}, judgment);
  const questionRequest = requests.findLast(entry => entry.route === '/api/chat').options.body;
  const questionPayload = JSON.parse(questionRequest.messages[1].content);
  check(question.question === materialQuestion && questionPayload.摘录.join() === judgment.materials.join()
    && !JSON.stringify(questionPayload).includes(judgment.answer) && questionRequest.format.properties.question.maxLength === 120,
    'a material-based question survives a redundant trailing instruction without sending the authored answer');
  next = { message: { content: JSON.stringify({ question: materialQuestion + '还有哪些研究可以比较？' }) }, done_reason: 'stop' };
  await rejects(() => client.suggestReviewQuestion({}, judgment), /直接核对的问题/, 'multiple questions are still rejected');
  next = { message: { content: JSON.stringify({ question: materialQuestion + '结果只能用于历史学。' }) }, done_reason: 'stop' };
  await rejects(() => client.suggestReviewQuestion({}, judgment), /直接核对的问题/, 'an appended answer is still rejected');
  next = { message: { content: '{"hint":"先比一比研究对象与原句的覆盖范围。"}' } };
  const cue = await client.suggestHint({}, judgment);
  const hintRequest = requests.findLast(entry => entry.route === '/api/chat');
  check(cue.hint === '先比一比研究对象与原句的覆盖范围。'
    && JSON.parse(hintRequest.options.body.messages[1].content).材料.length === 2,
    'a cue uses only the current judgment and its evidence');
  next = { message: { content: '{"hint":"想象两个人比身高，脚下的地面有多高？"}' } };
  check((await client.suggestHint({}, { ...frame, question: study.question })).hint.includes('身高'),
    'a short hypothetical example can give a cue without supplying the answer');
  next = { message: { content: '{"hint":"先定共同的比较口径，再想其他环节。"}' } };
  await rejects(() => client.suggestHint({}, { ...frame, question: study.question, answer: '先定共同的比较口径。再比较制度执行。' }),
    /合适的线索/, 'a cue cannot repeat a step from a longer authored answer');
  next = { message: { content: '{"hint":"看材料 2。"}' } };
  await rejects(() => client.suggestHint({}, judgment), /合适的线索/, 'the answer material cannot be exposed as a cue');
  next = { message: { content: '{"hint":"想想答案是科学解释。"}' } };
  await rejects(() => client.suggestHint({}, { kind: 'short-qa', question: '结果是什么？', answer: '科学解释' }),
    /合适的线索/, 'short cues may not repeat the answer');
  await rejects(() => client.suggestHint({}, { kind: 'short-qa', question: '少了什么？' }), /先写好/,
    'incomplete questions are handled before opening a connection');
  const cloze = { kind: 'cloze', question: '公地管理有时倚靠〔…〕。', answer: '社区规则', blankId: 'internal-only' };
  next = { message: { content: '{"hint":"想想公用空间里谁来约定用法。"}' } };
  check((await client.suggestHint({}, cloze)).hint.includes('公用空间'), 'a masked passage can request a blank-specific cue');
  const blankPayload = JSON.parse(requests.findLast(entry => entry.route === '/api/chat').options.body.messages[1].content);
  check(blankPayload.题型 === '挖空' && blankPayload.题干.includes('〔…〕') && !JSON.stringify(blankPayload).includes(cloze.blankId),
    'the model sees the selected blank and its context without receiving the internal ID');
  next = { message: { content: '{"hint":"这些约定就是社区规则。"}' } };
  await rejects(() => client.suggestHint({}, cloze), /合适的线索/, 'cloze assistance rejects a cue that repeats the blank verbatim');
  const attempt = { question: '这一结论适用于哪里？', reference: '样本全来自历史学。', answer: '只观察了研究历史的人。' };
  next = { message: { content: '{"status":"aligned","note":"适用对象的意思一致。"}' } };
  check((await client.assessAnswer({}, attempt)).status === 'aligned', 'an equivalent paraphrase gets comparison feedback');
  next = { message: { content: '{"status":"partial","note":"少了条件。","rating":3}' } };
  await rejects(() => client.assessAnswer({}, attempt), /可用的对照/, 'invalid feedback carrying a scheduling grade is discarded');
  console.log(`Local review model: ${checks} checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
