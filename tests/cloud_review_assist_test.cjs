// SPDX-License-Identifier: MPL-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const { assistMode, assistRoute, sameAssistRoute, cloudEndpoint, cloudAssistOptions, cloudConfiguration, cloudProfilePatch, CloudReviewAssist } = require('../src/cloud-review-assist.cjs');

test('cloud routing is explicit and a changed destination invalidates an open editor route', () => {
  assert.equal(assistMode({ localAssist: { enabled: false } }), 'off');
  assert.equal(assistMode({ localAssist: { enabled: true } }), 'local');
  assert.equal(assistMode({ assistMode: 'cloud', localAssist: { enabled: true } }), 'cloud');
  for (const url of ['http://example.com', 'https://account:token@example.com/v1', 'https://example.com/v1?key=key', 'https://example.com#fragment'])
    assert.equal(cloudEndpoint(url), '');
  assert.equal(cloudEndpoint('https://api.openai.com/chat/completions/'), 'https://api.openai.com/v1');
  assert.equal(cloudEndpoint('https://gateway.example/v1/chat/completions'), 'https://gateway.example/v1');
  assert.equal(cloudEndpoint('https://api.anthropic.com/messages', 'claude'), 'https://api.anthropic.com/v1');
  assert.equal(cloudEndpoint('https://generativelanguage.googleapis.com/v1beta/models/demo:generateContent/', 'gemini'), 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(cloudAssistOptions({ provider: 'gemini', model: 'models/../other' }).model, '');
  const ui = { plugin: { settings: { assistMode: 'cloud', cloudAssist: { endpoint: 'https://first.example/v1', model: 'demo-model', secret: 'key-label' } } } };
  const route = assistRoute(ui);
  assert.equal(route.host, 'first.example');
  ui.plugin.settings.cloudAssist.endpoint = 'https://other.example/v1';
  assert.equal(sameAssistRoute(route, assistRoute(ui)), false);
  assert.deepEqual(cloudAssistOptions({ ...route.options, key: 'credential' }), route.options);
});

test('profiles retain older cloud configuration and keep the active service separate', () => {
  const legacy = { endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'older-model', secret: 'gateway-ref' };
  const settings = { assistMode: 'cloud', localAssist: { enabled: true, model: 'local-model' }, cloudAssist: legacy };
  const ui = { plugin: { settings } };
  const before = assistRoute(ui);
  assert.equal(before.options.provider, 'custom');
  assert.equal(before.options.protocol, 'openai');
  assert.equal(before.options.jsonMode, true);
  assert.equal(before.options.endpoint, legacy.endpoint);
  const claude = { provider: 'claude', model: 'sample-claude', secret: 'claude-ref' };
  Object.assign(settings, cloudProfilePatch(settings, claude));
  const gemini = { provider: 'gemini', model: 'models/sample-gemini', secret: 'gemini-ref' };
  Object.assign(settings, cloudProfilePatch(settings, gemini));
  const { provider, profiles } = cloudConfiguration(settings);
  assert.equal(provider, 'gemini');
  assert.equal(assistRoute(ui).name, 'Gemini');
  assert.equal(profiles.gemini.model, 'sample-gemini');
  assert.equal(profiles.claude.secret, 'claude-ref');
  assert.equal(profiles.custom.secret, 'gateway-ref');
  assert.equal(settings.localAssist.model, 'local-model');
  assert.equal(sameAssistRoute(before, assistRoute(ui)), false);
  Object.assign(settings, cloudProfilePatch(settings, profiles.custom));
  assert.equal(sameAssistRoute(before, assistRoute(ui)), true);
});

test('cloud probes send only a canned message, and model tasks share bounded inputs and grounded JSON validation', async () => {
  const requests = [];
  let response = { ok: true };
  const api = new CloudReviewAssist(id => id === 'demo-key' ? 'simulated-credential' : null, async (url, parameters) => {
    requests.push({ url, ...parameters });
    return url.endsWith('/models') ? { data: [{ id: 'text-model' }, { id: 'text-model' }, { id: '不合规范' }] }
      : { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response) } }] };
  });
  const config = { endpoint: 'https://gateway.example/v1', model: 'text-model', secret: 'demo-key' };
  assert.deepEqual(await api.models({ ...config, model: '' }), ['text-model']);
  assert.equal(await api.probe(config), config.model);
  const simulatedProbe = requests.at(-1);
  assert.equal(simulatedProbe.url, 'https://gateway.example/v1/chat/completions');
  assert.deepEqual(simulatedProbe.headers, { Authorization: 'Bearer simulated-credential' });
  assert.ok(simulatedProbe.body.max_tokens > 0);
  assert.deepEqual(JSON.parse(simulatedProbe.body.messages[1].content), { test: true });
  assert.ok(!JSON.stringify(simulatedProbe.body).includes('simulated-credential'));
  response = { hint: '比较两组用来衡量结果的指标。' };
  const result = await api.suggestHint({ ...config, endpoint: 'https://api.openai.com/v1' }, {
    question: '条件怎么确定？', answer: '选取统一的样本。', materials: ['摘'.repeat(5000)], path: '/secret'
  });
  assert.equal(result.hint, response.hint);
  const prepared = requests.at(-1);
  assert.ok(prepared.body.max_completion_tokens > 0 && !('max_tokens' in prepared.body));
  assert.equal(JSON.parse(prepared.body.messages[1].content).材料[0].length, 520);
  assert.ok(!JSON.stringify(prepared.body).includes('/secret'));
  response = { hint: '选取统一的样本。' };
  await assert.rejects(api.suggestHint(config, { question: '条件怎么确定？', answer: '选取统一的样本。' }), /合适的线索/);
  const sent = requests.length;
  await assert.rejects(api.probe({ ...config, secret: 'missing' }), /选择有效/);
  assert.equal(requests.length, sent);
});

test('Claude, Gemini, DeepSeek and custom protocols use their native endpoints, payloads and headers', async () => {
  const requests = [];
  const api = new CloudReviewAssist(ref => ref + '-simulated', async (url, params) => {
    requests.push({ url, ...params });
    if (url.endsWith('/messages')) return { content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn' };
    if (url.endsWith(':generateContent')) return {
      candidates: [{ content: { parts: [{ thought: true, text: 'private' }, { text: '{"ok":true}' }] }, finishReason: 'STOP' }]
    };
    return { choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] };
  });
  assert.equal(await api.probe({ provider: 'claude', model: 'claude-sample', secret: 'claude', workspaceId: 'wrkspc_01AbC' }), 'claude-sample');
  const claude = requests.at(-1);
  assert.equal(claude.url, 'https://api.anthropic.com/v1/messages');
  assert.deepEqual(claude.headers, {
    Authorization: 'Bearer claude-simulated', 'anthropic-version': '2026-10-21', 'anthropic-workspace-id': 'wrkspc_01AbC'
  });
  assert.match(claude.body.system, /JSON/);
  assert.deepEqual(JSON.parse(claude.body.messages[0].content), { test: true });
  assert.equal(await api.probe({ provider: 'gemini', model: 'models/gemini-sample', secret: 'gemini' }), 'gemini-sample');
  const gemini = requests.at(-1);
  assert.equal(gemini.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-sample:generateContent');
  assert.deepEqual(gemini.headers, { 'x-goog-api-key': 'gemini-simulated' });
  assert.equal(gemini.body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(JSON.parse(gemini.body.contents[0].parts[0].text), { test: true });
  await api.probe({ provider: 'deepseek', model: 'deepseek-sample', secret: 'deepseek' });
  const deepseek = requests.at(-1);
  assert.equal(deepseek.url, 'https://api.deepseek.com/chat/completions');
  assert.deepEqual(deepseek.headers, { Authorization: 'Bearer deepseek-simulated' });
  assert.deepEqual(deepseek.body.thinking, { type: 'disabled' });
  assert.deepEqual(deepseek.body.response_format, { type: 'json_object' });
  await api.probe({ provider: 'custom', protocol: 'claude', endpoint: 'https://gateway.example/internal/v1/messages', model: 'proxy-claude', secret: 'custom' });
  assert.equal(requests.at(-1).url, 'https://gateway.example/internal/v1/messages');
  assert.deepEqual(requests.at(-1).headers, { 'x-api-key': 'custom-simulated', 'anthropic-version': '2023-06-01' });
  await api.probe({ provider: 'custom', protocol: 'gemini', endpoint: 'https://gateway.example/v1beta', model: 'proxy-gemini', secret: 'custom' });
  assert.equal(requests.at(-1).url, 'https://gateway.example/v1beta/models/proxy-gemini:generateContent');
  const custom = { provider: 'custom', endpoint: 'https://gateway.example/v1', model: 'org/custom-model', secret: 'custom' };
  await api.probe(custom);
  assert.equal(requests.at(-1).body.response_format, undefined);
  await api.probe({ ...custom, jsonMode: true });
  assert.deepEqual(requests.at(-1).body.response_format, { type: 'json_object' });
  for (const { url, body } of requests) assert.doesNotMatch(url + JSON.stringify(body), /-simulated/);
});

test('native model lists normalize text-capable IDs and handle paginated responses', async () => {
  const urls = [];
  const api = new CloudReviewAssist(() => 'test-credential', async url => {
    urls.push(url);
    if (url.includes('api.anthropic.com')) return url.includes('after_id=')
      ? { data: [{ id: 'claude-b' }] }
      : { data: [{ id: 'claude-a' }], has_more: true, last_id: 'claude-a' };
    if (url.includes('pageToken=')) return { models: [{ name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] }] };
    return { nextPageToken: 'next&where', models: [
      { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embeddings', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/../bad', supportedGenerationMethods: ['generateContent'] }
    ] };
  });
  assert.deepEqual(await api.models({ provider: 'claude', secret: 'claude' }), ['claude-a', 'claude-b']);
  assert.deepEqual(await api.models({ provider: 'gemini', secret: 'gemini' }), ['gemini-a', 'gemini-b']);
  assert.equal(urls[1], 'https://api.anthropic.com/v1/models?after_id=claude-a');
  assert.equal(urls[3], 'https://generativelanguage.googleapis.com/v1beta/models?pageToken=next%26where');
});

test('native responses with exhausted token budgets or malformed content cannot be used', async () => {
  const api = new CloudReviewAssist(() => 'test-credential', async url => url.endsWith('/messages')
    ? { content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'max_tokens' }
    : { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ thought: true, text: '{"ok":true}' }] } }] });
  await assert.rejects(api.probe({ provider: 'claude', model: 'demo', secret: 'test' }), /未通过/);
  await assert.rejects(api.probe({ provider: 'gemini', model: 'demo', secret: 'test' }), /未通过/);
  const malformed = new CloudReviewAssist(() => 'test-credential', async () => ({ content: 'unexpected' }));
  await assert.rejects(malformed.probe({ provider: 'claude', model: 'demo', secret: 'test' }), /没有返回可用文本/);
});
