// SPDX-License-Identifier: MPL-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// No process, Buffer, or Node modules in the simulated mobile plugin.
function mobileAssist({ requestUrl, fetch } = {}) {
  const modules = {
    obsidian: { requestUrl, Platform: { isIosApp: true, isMobile: true } },
    './draft-evidence.cjs': {}, './research-record.cjs': {}
  };
  const load = name => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected mobile dependency: ' + name);
    return modules[name];
  };
  for (const name of ['./runtime.cjs', './local-review-assist.cjs', './cloud-review-assist.cjs']) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src', name), 'utf8'), {
      module, require: load, URL, AbortController, setTimeout, clearTimeout, fetch, TextDecoder
    }, { filename: name });
    modules[name] = module.exports;
  }
  const cloud = load('./cloud-review-assist.cjs');
  const client = new cloud.CloudReviewAssist(id => id === 'demo-key' ? 'test-credential' : null);
  return { ...load('./local-review-assist.cjs'), ...cloud, client };
}

const settings = { provider: 'openai', model: 'demo', secret: 'demo-key' };
const reply = { choices: [{ message: { content: '{"ok":true}' } }] };
const nativeReply = text => ({ status: 200, text, arrayBuffer: new TextEncoder().encode(text).buffer });

test('mobile is off by default even with a synced desktop profile, and never starts Ollama', async () => {
  const { assistMode, assistModes, assistRoute, LocalReviewAssist } = mobileAssist();
  assert.deepEqual(Object.keys(assistModes), ['off', 'cloud']);
  const synced = Object.freeze({ assistMode: 'local', localAssist: { enabled: true, port: 11593 } });
  assert.equal(assistRoute({ plugin: { settings: synced } }).mode, 'off');
  assert.equal(assistMode({ assistMode: 'cloud' }), 'off');
  assert.equal(assistMode({ ...synced, mobileAssistMode: 'cloud' }), 'cloud');
  assert.equal(assistMode({ mobileAssistMode: 'local' }), 'off');
  await assert.rejects(new LocalReviewAssist().models(11593), /桌面端/);
});

test('mobile preset transport sends a bounded test message and sanitizes failures', async () => {
  const calls = [];
  let answer = nativeReply(JSON.stringify(reply));
  const { client } = mobileAssist({ requestUrl: async params => { calls.push(params); return answer; } });
  await assert.rejects(client.probe({ ...settings, secret: '' }), /密钥/);
  assert.equal(calls.length, 0);
  assert.equal(await client.probe(settings), 'demo');
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer test-credential');
  assert.doesNotMatch(calls[0].url + calls[0].body, /test-credential/);
  assert.deepEqual(JSON.parse(JSON.parse(calls[0].body).messages[1].content), { test: true });
  answer = nativeReply('{"data":[{"id":"model-a"}]}');
  assert.equal((await client.models(settings)).join(), 'model-a');
  assert.equal(calls.at(-1).method, 'GET');
  for (const [status, message] of [[302, /重定向/], [401, /密钥/], [429, /频率/]]) {
    answer = { status, text: 'sensitive server output' };
    await assert.rejects(client.probe(settings), error => message.test(error.message) && !/sensitive/.test(error.message));
  }
  answer = nativeReply('甲'.repeat(54_000));
  await assert.rejects(client.probe(settings), /过长/);
  answer = nativeReply('invalid');
  await assert.rejects(client.probe(settings), /JSON/);
});

test('queued or late native results cannot take effect after stop or timeout', async () => {
  let finish, calls = 0, readLate = false;
  const { client } = mobileAssist({ requestUrl: () => new Promise(resolve => { calls++; finish = resolve; }) });
  const controller = new AbortController();
  const pending = client.probe(settings, controller.signal);
  await assert.rejects(client.probe(settings), /另一项/);
  controller.abort();
  await assert.rejects(pending, /停止/);
  await assert.rejects(client.probe(settings, controller.signal), /停止/);
  assert.equal(calls, 1);
  finish({ status: 200, arrayBuffer: new ArrayBuffer(0), get text() { readLate = true; return '{}'; } });
  await assert.rejects(client.jsonChat(settings, { input: {}, instructions: '', tokens: 1, timeout: 1 }), /有点久/);
  assert.equal(readLate, false);
  assert.equal(client.busy, false);
});

test('custom and modified presets forbid credential redirects and limit streamed response bytes', async () => {
  let body = JSON.stringify(reply), calls = 0, params;
  const { client } = mobileAssist({ fetch: async (_, options) => { calls++; params = options; return new Response(body); } });
  const custom = { ...settings, provider: 'custom', endpoint: 'https://gateway.example/api' };
  assert.equal(await client.probe(custom), 'demo');
  assert.equal(params.redirect, 'error');
  assert.equal(params.credentials, 'omit');
  assert.equal(params.headers.Authorization, 'Bearer test-credential');
  body = '乙'.repeat(54_000);
  await assert.rejects(client.probe({ ...settings, endpoint: custom.endpoint }), /过长/);
  assert.equal(calls, 2);
});
