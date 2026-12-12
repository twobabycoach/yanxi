// SPDX-License-Identifier: MPL-2.0
const { isMobile } = require('./runtime.cjs');
const { ReviewAssist, localAssistOptions } = require('./local-review-assist.cjs');

const assistModes = { off: '关闭', ...(!isMobile && { local: '本机 Ollama' }), cloud: '云端 API' };
const cloudProviders = {
  openai: { name: 'OpenAI', protocol: 'openai', endpoint: 'https://api.openai.com/v1' },
  claude: { name: 'Claude', protocol: 'claude', endpoint: 'https://api.anthropic.com/v1' },
  gemini: { name: 'Gemini', protocol: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta' },
  deepseek: { name: 'DeepSeek', protocol: 'openai', endpoint: 'https://api.deepseek.com' },
  custom: { name: '自定义 API', protocol: 'openai', endpoint: '' }
};
const cloudProtocols = { openai: 'OpenAI 兼容', claude: 'Claude Messages', gemini: 'Gemini generateContent' };
const workspacePattern = /^wrkspc_[A-Za-z0-9]{1,120}$/;
const modelPattern = /^[\w][\w.:/@-]{0,179}$/;
const geminiModelPattern = /^[A-Za-z0-9][\w.-]{0,179}$/;
const operationSuffix = {
  openai: /\/chat\/completions$/,
  claude: /\/messages$/,
  gemini: /\/models\/[^/]+:generateContent$/
};

function cloudEndpoint(value, protocol = 'openai') {
  if (typeof value !== 'string' || value.length > 480 || /[\x00-\x20\\]/.test(value.trim())) return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) return '';
    let path = url.pathname.replace(/\/+$/, '').replace(operationSuffix[protocol], '');
    const known = cloudProviders[protocol]?.endpoint;
    if (!path && known && url.origin === new URL(known).origin) path = new URL(known).pathname;
    return url.origin + path;
  } catch (_) { return ''; }
}

function legacyProvider(value) {
  const endpoint = cloudEndpoint(value?.endpoint ?? cloudProviders.openai.endpoint);
  const origin = endpoint ? new URL(endpoint).origin : '';
  if (origin === 'https://api.openai.com') return 'openai';
  if (origin === cloudProviders.deepseek.endpoint) return 'deepseek';
  return 'custom';
}

function modelId(value, protocol) {
  const model = typeof value === 'string' ? value.trim() : '';
  const id = protocol === 'gemini' ? model.replace(/^models\//, '') : model;
  return (protocol === 'gemini' ? geminiModelPattern : modelPattern).test(id) ? id : '';
}

function cloudAssistOptions(value, provider = value?.provider) {
  const legacy = !Object.hasOwn(cloudProviders, provider);
  if (legacy) provider = legacyProvider(value);
  const preset = cloudProviders[provider];
  const protocol = provider === 'custom' && Object.hasOwn(cloudProtocols, value?.protocol) ? value.protocol : preset.protocol;
  const endpoint = cloudEndpoint(value?.endpoint ?? preset.endpoint, protocol);
  const secret = typeof value?.secret === 'string' ? value.secret.trim() : '';
  const workspaceId = typeof value?.workspaceId === 'string' ? value.workspaceId.trim() : '';
  return {
    provider, protocol, endpoint, model: modelId(value?.model, protocol),
    secret: secret.length <= 128 && !/[\r\n\0]/.test(secret) ? secret : '',
    ...(protocol === 'claude' && { workspaceId: workspacePattern.test(workspaceId) ? workspaceId : '' }),
    ...(provider === 'custom' && protocol === 'openai' && { jsonMode: value?.jsonMode === true || (value?.jsonMode == null && legacy) })
  };
}

function cloudConfiguration(settings) {
  const profiles = {};
  const legacy = settings?.cloudAssist && cloudAssistOptions(settings.cloudAssist);
  if (legacy) profiles[legacy.provider] = legacy;
  for (const id of Object.keys(cloudProviders)) {
    const profile = settings?.cloudAssistProfiles?.[id];
    if (profile) profiles[id] = cloudAssistOptions(profile, id);
  }
  const provider = Object.hasOwn(cloudProviders, settings?.cloudAssistProvider) ? settings.cloudAssistProvider : legacy?.provider || 'openai';
  return { provider, profiles };
}

function cloudProfilePatch(settings, profile) {
  const { profiles } = cloudConfiguration(settings);
  const options = cloudAssistOptions(profile);
  return { cloudAssistProvider: options.provider, cloudAssistProfiles: { ...profiles, [options.provider]: options } };
}

function cloudReady(options) {
  return Boolean(options.endpoint && options.model && options.secret);
}

function assistMode(settings) {
  if (isMobile) return settings?.mobileAssistMode === 'cloud' ? 'cloud' : 'off';
  return Object.hasOwn(assistModes, settings?.assistMode) ? settings.assistMode
    : localAssistOptions(settings?.localAssist).enabled ? 'local' : 'off';
}

function assistRoute(ui) {
  const settings = ui.plugin.settings;
  const mode = assistMode(settings);
  if (mode === 'cloud') {
    const { provider, profiles } = cloudConfiguration(settings);
    const options = profiles[provider] ?? cloudAssistOptions(null, provider);
    return { mode, options, client: ui.cloudAssist, ready: cloudReady(options), name: cloudProviders[provider].name,
      host: options.endpoint ? new URL(options.endpoint).host : '' };
  }
  return { mode, options: settings?.localAssist, client: ui.localAssist, ready: mode === 'local' };
}

function sameAssistRoute(previous, current) {
  return previous.mode === current.mode && JSON.stringify(previous.options) === JSON.stringify(current.options);
}

function cloudError(status) {
  if (status === 401 || status === 403) return '云端拒绝访问。请核对 API 密钥和模型权限。';
  if (status === 402) return '云端账户余额不足。';
  if (status === 404) return '云端找不到接口或模型。请核对 API 地址和模型 ID。';
  if (status === 429) return '云端达到调用频率或额度限制。';
  if (status >= 300 && status < 400) return '接口返回了重定向。请直接填写服务商的 HTTPS API 地址。';
  if (status === 400 || status === 422) return '服务未接受请求。请核对 API 格式、模型 ID 和服务商要求。';
  return '云端请求暂时失败（HTTP ' + status + '）。';
}

async function mobileReply(url, options, standard, signal, limit) {
  // The host does not expose redirect controls. Only use its network layer for
  // exact preset endpoints. Never retry a credentialed request via another path.
  let response;
  try {
    response = standard
      ? await require('obsidian').requestUrl({ url, ...options, throw: false })
      : await fetch(url, { ...options, signal, redirect: 'error',
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch (_) {
    throw Error(standard ? '暂时连不上指定的云端 API。' : '自定义 API 连接失败。请确认地址无需重定向，且允许移动端跨域访问。');
  }
  if (signal.aborted) return;
  if (response.status < 200 || response.status >= 300) throw Error(cloudError(response.status));
  if (standard) {
    if (response.arrayBuffer.byteLength > limit) throw Error('云端返回内容过长。');
    return response.text;
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error('云端未返回可用的 JSON 数据。');
  const decoder = new TextDecoder();
  let size = 0, text = '';
  while (true) {
    const { value, done } = await reader.read().catch(() => { throw Error('云端连接中断。'); });
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) throw Error('云端返回内容过长。');
    text += decoder.decode(value, { stream: true });
  }
}

async function mobileJSON(url, { auth, body, signal, timeout, limit, standard }) {
  if (signal?.aborted) throw Error('已停止云端请求。');
  const headers = { ...auth, Accept: 'application/json' };
  const options = { headers, method: body ? 'POST' : 'GET' };
  if (body) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const controller = new AbortController();
  // requestUrl cannot be cancelled in flight. Stop waiting immediately and
  // discard any late response without parsing or displaying its contents.
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => {
      reject(Error(signal?.aborted ? '已停止云端请求。' : '云端等得有点久，可以稍后再试。'));
      controller.abort();
    };
  });
  const deadline = setTimeout(cancel, timeout);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const text = await Promise.race([stopped, mobileReply(url, options, standard, controller.signal, limit)]);
    try { return JSON.parse(text); }
    catch (_) { throw Error('云端未返回可用的 JSON 数据。'); }
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', cancel);
    controller.abort();
  }
}

function cloudJSON(endpoint, { headers: auth, body, signal, timeout = 15000, limit = 1_000_000, standard }) {
  if (isMobile) return mobileJSON(endpoint, { auth, body, signal, timeout, limit, standard });
  const { request } = require('https');
  const { Buffer } = require('buffer');
  return new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const headers = { ...auth, Accept: 'application/json' };
    if (bytes) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': bytes.length });
    const req = request(endpoint, { agent: false, signal, method: bytes ? 'POST' : 'GET', headers }, response => {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        req.destroy();
        reject(Error(cloudError(response.statusCode)));
        return;
      }
      const chunks = [];
      let length = 0;
      response.on('data', chunk => {
        length += chunk.length;
        if (length > limit) { req.destroy(); reject(Error('云端返回内容过长。')); }
        else chunks.push(chunk);
      });
      response.once('error', () => reject(Error('云端连接中断。')));
      response.once('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (_) { reject(Error('云端未返回可用的 JSON 数据。')); }
      });
    });
    const deadline = setTimeout(() => { req.destroy(); reject(Error('云端等得有点久，可以稍后再试。')); }, timeout);
    req.once('close', () => clearTimeout(deadline));
    req.once('error', () => reject(Error(signal?.aborted ? '已停止云端请求。' : '暂时连不上指定的云端 API。')));
    req.end(bytes);
  });
}

function authHeaders(options, key) {
  if (options.protocol === 'gemini') return { 'x-goog-api-key': key };
  if (options.protocol === 'claude') {
    const official = new URL(options.endpoint).origin === 'https://api.anthropic.com';
    return {
      ...(official ? { Authorization: 'Bearer ' + key } : { 'x-api-key': key }),
      'anthropic-version': official ? '2026-10-21' : '2023-06-01',
      ...(options.workspaceId && { 'anthropic-workspace-id': options.workspaceId })
    };
  }
  return { Authorization: 'Bearer ' + key };
}

function chatRequest({ endpoint, protocol, model, provider, jsonMode }, system, input, tokens) {
  const user = JSON.stringify(input);
  if (protocol === 'claude') return {
    url: endpoint + '/messages',
    body: { model, max_tokens: tokens, system, messages: [{ role: 'user', content: user }] }
  };
  if (protocol === 'gemini') return {
    url: endpoint + '/models/' + model + ':generateContent',
    body: {
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: Math.max(2048, tokens * 4) }
    }
  };
  const origin = new URL(endpoint).origin;
  const cap = origin === 'https://api.openai.com' ? { max_completion_tokens: Math.max(490, tokens * 3) } : { max_tokens: tokens };
  return {
    url: endpoint + '/chat/completions',
    body: {
      model, ...cap, stream: false,
      ...((provider !== 'custom' || jsonMode) && { response_format: { type: 'json_object' } }),
      ...(origin === cloudProviders.deepseek.endpoint && { thinking: { type: 'disabled' } }),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    }
  };
}

function chatReply(protocol, response) {
  let text, finish;
  if (protocol === 'claude') {
    const blocks = response?.content;
    if (Array.isArray(blocks)) text = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('');
    finish = response?.stop_reason === 'max_tokens' ? 'length' : response?.stop_reason;
  } else if (protocol === 'gemini') {
    const candidate = response?.candidates?.[0];
    const parts = candidate?.content?.parts;
    if (Array.isArray(parts)) text = parts.filter(part => !part?.thought && typeof part?.text === 'string').map(part => part.text).join('');
    finish = candidate?.finishReason === 'MAX_TOKENS' ? 'length' : candidate?.finishReason;
  } else {
    const choice = response?.choices?.[0];
    text = choice?.message?.content;
    finish = choice?.finish_reason;
  }
  if ((!text || typeof text !== 'string') && finish !== 'length') throw Error('云端模型没有返回可用文本。');
  const content = typeof text === 'string' ? text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1') : '';
  return { message: { content }, done_reason: finish };
}

class CloudReviewAssist extends ReviewAssist {
  constructor(readSecret, send = cloudJSON) {
    super();
    this.readSecret = readSecret;
    this.send = send;
  }

  credentials(settings, requireModel = true) {
    const options = cloudAssistOptions(settings);
    if (!options.endpoint) throw Error('请填写服务商的 HTTPS API 地址。');
    if (requireModel && !options.model) throw Error('请在研习设置选好云端模型。');
    let value;
    try { value = options.secret && this.readSecret(options.secret); }
    catch (_) { throw Error('请在这台设备的 Obsidian 密钥链中确认 API 密钥。'); }
    const key = typeof value === 'string' ? value.trim() : '';
    if (!key || key.length > 2400 || /[^\x21-\x7e]/.test(key)) throw Error('请从 Obsidian 密钥链选择有效的 API 密钥。');
    return { options, headers: authHeaders(options, key), standard: options.endpoint === cloudProviders[options.provider].endpoint };
  }

  async models(settings, signal) {
    const { options: { endpoint, protocol }, headers, standard } = this.credentials(settings, false);
    const gemini = protocol === 'gemini';
    const models = new Set();
    const seen = new Set();
    let query = '';
    for (let page = 0; page < 5 && !signal?.aborted; page++) {
      const reply = await this.send(endpoint + '/models' + query, { headers, signal, standard });
      const items = gemini ? reply?.models : reply?.data;
      if (!Array.isArray(items)) throw Error('服务未提供可用的模型列表，可以填写模型 ID。');
      for (const item of items) {
        if (gemini && Array.isArray(item?.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) continue;
        const name = modelId(gemini ? item?.name : item?.id, protocol);
        if (name) models.add(name);
      }
      const next = gemini ? reply?.nextPageToken : protocol === 'claude' && reply.has_more ? reply.last_id : '';
      if (typeof next !== 'string' || !next || next.length > 1024 || seen.has(next)) break;
      seen.add(next);
      query = (gemini ? '?pageToken=' : '?after_id=') + encodeURIComponent(next);
    }
    return [...models].sort();
  }

  async probe(settings, signal) {
    const { reply, model } = await this.jsonChat(settings, {
      instructions: '用于测试连接。只返回 JSON 对象 {"ok":true}。', input: { test: true }, tokens: 128, timeout: 25000
    }, signal);
    let value;
    try { value = JSON.parse(reply?.message?.content); } catch (_) {}
    if (reply?.done_reason === 'length' || value?.ok !== true) throw Error('接口已响应，但该模型未通过 JSON 输出测试。');
    return model;
  }

  async jsonChat(settings, { input, instructions, tokens, format, timeout = 60000 }, signal) {
    const { options, headers, standard } = this.credentials(settings);
    if (this.busy) throw Error('云端模型正在处理另一项请求。');
    this.busy = true;
    try {
      const system = format ? instructions + '\n只返回符合此 JSON Schema 的对象。\n' + JSON.stringify(format) : instructions;
      const { url, body } = chatRequest(options, system, input, tokens);
      const response = await this.send(url, { headers, signal, timeout, limit: 160_000, body, standard });
      return { reply: chatReply(options.protocol, response), model: options.model };
    } finally { this.busy = false; }
  }
}

module.exports = { assistModes, cloudProviders, cloudProtocols, cloudAssistOptions, cloudConfiguration, cloudProfilePatch,
  cloudEndpoint, cloudReady, assistMode, assistRoute, sameAssistRoute, CloudReviewAssist };
