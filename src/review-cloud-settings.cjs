// SPDX-License-Identifier: MPL-2.0
const { Setting, SecretComponent, FuzzySuggestModal } = require('obsidian');
const { isMobile } = require('./runtime.cjs');
const { cloudProviders, cloudProtocols, cloudAssistOptions, cloudConfiguration, cloudEndpoint, cloudReady } = require('./cloud-review-assist.cjs');

const providerNames = Object.fromEntries(Object.entries(cloudProviders).map(([id, preset]) => [id, preset.name]));

function apiEntry(control, label, inputMode = 'text') {
  const input = control.inputEl;
  input.addClass('pfr-cloud-entry');
  input.setAttribute('aria-label', label);
  input.setAttribute('inputmode', inputMode);
  input.setAttribute('autocapitalize', 'none');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('spellcheck', 'false');
}

function openModelPicker(app, names, select) {
  const picker = new class extends FuzzySuggestModal {
    getItems() { return names; }
    getItemText(name) { return name; }
    onChooseItem(name) { select(name); }
  }(app);
  picker.setPlaceholder('搜索模型 ID');
  picker.open();
  return picker;
}

function displayCloudSettings(tab, ui, section, state) {
  const { app, plugin } = tab;
  if (typeof SecretComponent !== 'function' || typeof app.secretStorage?.getSecret !== 'function') {
    section.createEl('p', { text: '请用支持密钥链的 Obsidian 版本配置云端 API。', cls: 'pfr-context pfr-assist-status' });
    return;
  }
  const stored = () => cloudConfiguration(plugin.settings);
  state.provider ??= stored().provider;
  let providerSelect, closeProfile;
  const pickerRow = new Setting(section).setName('服务商').addDropdown(select => {
    providerSelect = select.addOptions(providerNames).setValue(state.provider).onChange(provider => {
      state.provider = provider;
      render();
    });
    select.selectEl.setAttribute('aria-label', '云端服务商');
  });
  const profile = section.createDiv({ cls: 'pfr-cloud-profile' });
  const updateCurrent = () => {
    const { provider, profiles } = stored();
    const current = profiles[provider];
    pickerRow.setDesc(current && cloudReady(current) ? '当前使用 ' + providerNames[provider] + ' · ' + current.model : '尚未启用云端服务');
  };
  tab.cancelCloud = () => closeProfile?.();

  function render() {
    closeProfile?.();
    profile.empty();
    updateCurrent();
    const id = state.provider;
    const draft = state.drafts[id] ??= { ...(stored().profiles[id] ?? cloudAssistOptions(null, id)) };
    const preset = cloudProviders[id];
    const configuration = () => cloudAssistOptions(draft, id);
    const saved = () => JSON.stringify(configuration()) === JSON.stringify(stored().profiles[id]);
    const active = () => saved() && stored().provider === id;
    let address, model, secret, workspace, modelButton, testButton, saveButton, job, picker;
    let saving = false;
    let closed = false;
    const abortJob = () => { job?.abort(); job = null; };
    closeProfile = () => { closed = true; abortJob(); picker?.close(); };
    const validWorkspace = options => options.protocol !== 'claude' || !draft.workspaceId?.trim() || Boolean(options.workspaceId);
    const update = () => {
      const options = configuration();
      const complete = cloudReady(options) && validWorkspace(options);
      modelButton.setDisabled(saving || Boolean(job) || !options.endpoint || !options.secret || !validWorkspace(options));
      testButton.setDisabled(saving || Boolean(job) || !complete);
      saveButton.setButtonText(active() ? '正在使用' : saved() ? '使用此配置' : '保存并使用');
      saveButton.setDisabled(saving || Boolean(job) || !complete || active());
    };
    const defaultStatus = () => {
      const options = configuration();
      if (!options.endpoint) return '请填写有效的 HTTPS 地址。';
      if (!options.secret) return '请选择该地址对应的密钥。';
      if (!validWorkspace(options)) return '工作区 ID 应以 wrkspc_ 开头。';
      if (!options.model) return '可查找可用模型，也可直接填写模型 ID。';
      return saved() ? '' : '配置尚未保存。';
    };
    const setStatus = message => { status.setText(message); status.hidden = !message; };
    const change = () => {
      abortJob();
      picker?.close();
      setStatus(defaultStatus());
      update();
    };
    const run = async (message, work) => {
      if (job || saving) return;
      const controller = job = new AbortController();
      update();
      setStatus(message);
      try {
        const result = await work(configuration(), controller.signal);
        if (job === controller) setStatus(result);
      } catch (error) { if (job === controller) setStatus(error.message); }
      finally { if (job === controller) { job = null; update(); } }
    };

    if (id === 'custom') new Setting(profile).setName('API 格式')
      .addDropdown(select => {
        select.addOptions(cloudProtocols).setValue(draft.protocol).onChange(protocol => {
          if (protocol === draft.protocol) return;
          draft.endpoint = cloudEndpoint(draft.endpoint, draft.protocol) || draft.endpoint;
          Object.assign(draft, { protocol, secret: '', workspaceId: '' });
          render();
        });
        select.selectEl.setAttribute('aria-label', '自定义 API 格式');
      });
    new Setting(profile).setName('API 地址').setDesc(cloudProtocols[draft.protocol] + ' · HTTPS'
      + (isMobile && id === 'custom' ? '。请使用允许跨域访问、无需重定向的地址。' : ''))
      .addText(control => {
        address = control.setPlaceholder(preset.endpoint || 'https://…').setValue(draft.endpoint);
        apiEntry(control, '云端 API 地址', 'url');
        control.onChange(value => {
          const changed = cloudEndpoint(value, draft.protocol) !== configuration().endpoint;
          draft.endpoint = value;
          if (changed) {
            draft.secret = '';
            secret.setValue('');
            if (workspace) { draft.workspaceId = ''; workspace.setValue(''); }
          }
          change();
        });
      });
    new Setting(profile).setName('API 密钥').setDesc('在 Obsidian 密钥链中选择或创建。')
      .addComponent(el => {
        secret = new SecretComponent(app, el).setValue(draft.secret).onChange(value => { draft.secret = value; change(); });
        return secret;
      });
    if (draft.protocol === 'claude') new Setting(profile).setName('工作区 ID').setDesc('组织通用密钥需要填写，工作区专用密钥可留空。')
      .addText(control => {
        workspace = control.setPlaceholder('wrkspc_…').setValue(draft.workspaceId ?? '');
        apiEntry(control, 'Claude 工作区 ID');
        control.onChange(value => { draft.workspaceId = value; change(); });
      });
    new Setting(profile).setName('模型 ID')
      .addText(control => {
        model = control.setPlaceholder('填写模型 ID').setValue(draft.model);
        apiEntry(control, '云端模型 ID');
        control.onChange(value => { draft.model = value; change(); });
      }).addButton(button => {
        modelButton = button.setButtonText('查找模型').onClick(() => run('正在获取模型列表…', async (options, signal) => {
          const names = await ui.cloudAssist.models(options, signal);
          if (signal.aborted || closed) return '';
          if (!names.length) return '服务未列出模型，可以直接填写模型 ID。';
          picker = openModelPicker(app, names, name => {
            if (closed) return;
            picker = null;
            draft.model = name;
            model.setValue(name);
            change();
          });
          return defaultStatus();
        }));
      });
    if (id === 'custom' && draft.protocol === 'openai') new Setting(profile).setName('JSON 模式')
      .setDesc('服务支持 JSON 模式时可开启。')
      .addToggle(control => control.setValue(configuration().jsonMode).onChange(value => { draft.jsonMode = value; change(); }));

    const footer = new Setting(profile).setName('连接与启用').setDesc('测试连接只发送固定示例。');
    footer.addButton(button => {
      testButton = button.setButtonText('测试连接').onClick(() => run('正在测试模型…', async (options, signal) =>
        '连接正常 · ' + await ui.cloudAssist.probe(options, signal)));
    });
    footer.addButton(button => {
      saveButton = button.setButtonText('保存并使用').setClass('pfr-cloud-commit').onClick(async () => {
        const options = configuration();
        if (saving || job || !cloudReady(options) || !validWorkspace(options)) return;
        saving = true;
        providerSelect.setDisabled(true);
        profile.inert = true;
        update();
        try {
          await plugin.updateSettings({ cloudProfile: options });
          Object.assign(draft, options);
          address.setValue(options.endpoint);
          model.setValue(options.model);
          workspace?.setValue(options.workspaceId);
          updateCurrent();
          setStatus('已启用 ' + preset.name + ' · ' + new URL(options.endpoint).host);
        } catch (error) { setStatus(error.message); }
        finally {
          saving = false;
          profile.inert = false;
          providerSelect.setDisabled(false);
          update();
        }
      });
    });
    const status = profile.createEl('p', { cls: 'pfr-context pfr-assist-status', attr: { role: 'status' } });
    setStatus(defaultStatus());
    update();
  }
  render();
}

module.exports = { displayCloudSettings };
