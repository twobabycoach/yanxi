// SPDX-License-Identifier: MPL-2.0
const { Plugin, Notice, TFile, PluginSettingTab, Setting } = require('obsidian');
const { isMobile, randomUUID } = require('./runtime.cjs');
const { researchOptions, reviewLengths, reviewPrompts } = require('./research-record.cjs');
const { localAssistOptions } = require('./local-review-assist.cjs');
const { assistMode, assistModes, cloudProfilePatch } = require('./cloud-review-assist.cjs');
const { displayCloudSettings } = require('./review-cloud-settings.cjs');
const { button, iconLabel } = require('./review-view.cjs');
const { PoolReceiver, mobileInbox } = require('./review-pool.cjs');
const { reviewTopics } = require('./review-round.cjs');
const { reviewPalettes, normalizeReviewPalette, keycapPalettes, keycapPalette } = require('./review-theme.cjs');
const { gamepadBindings } = require('./review-gamepad.cjs');

class ResearchBridge extends Plugin {
  async onload() {
    this.settings = Object.assign({ token: randomUUID(), enabled: false }, await this.loadData());
    this.settings.research = researchOptions(this.settings.research);
    this.settings.localAssist = localAssistOptions(this.settings.localAssist);
    delete this.settings.reviewGalleryId;
    if (Object.hasOwn(this.settings, 'palette')) this.settings.palette = this.palette;
    // Opening a synced vault on a phone should not rewrite desktop pairing data.
    if (!isMobile) await this.saveData(this.settings);
    this.startAppearance();
    this.busy = false;
    this.checking = false;
    this.pool = new PoolReceiver(this);
    this.addSettingTab(new BridgeSettings(this.app, this));
    if (!isMobile) this.registerInterval(window.setInterval(() => {
      this.respondToConnectionTests();
      if (this.settings.enabled) this.receive(false);
      if (this.reviewUI) this.receivePool();
    }, 2000));
    try { const { ReviewUI } = require('./review-ui.cjs'); this.reviewUI = await new ReviewUI(this).init(); }
    catch (error) { this.reviewError = String(error.message || error); new Notice('FSRS7 复习未能开启：' + this.reviewError + (isMobile ? '' : '。研贴摘录接收仍可使用。')); }
    if (isMobile && this.reviewUI) this.startMobileIntake();
    this.register?.(() => {
      for (const pad of this.reviewUI?.reviewPads || []) pad.stop();
      this.reviewUI?.reviewPads?.clear();
      require('./review-gamepad-settings.cjs').closeGamepadBindings(this);
    });
  }
  get palette() { return normalizeReviewPalette(this.settings.palette); }
  startAppearance() {
    if (typeof document === 'undefined') return;
    const { workspace } = this.app;
    this.paletteBodies = new Set();
    const track = body => {
      if (!body) return;
      this.paletteBodies.add(body);
      body.dataset.pfrPalette = this.palette;
    };
    track(document.body);
    workspace.iterateAllLeaves?.(leaf => track(leaf.view?.containerEl?.ownerDocument.body));
    this.registerEvent(workspace.on('window-open', (_, win) => track(win.document.body)));
    this.registerEvent(workspace.on('window-close', (_, win) => this.paletteBodies.delete(win.document.body)));
    this.register(() => {
      for (const body of this.paletteBodies) delete body.dataset.pfrPalette;
    });
  }
  startMobileIntake() {
    const { workspace, vault } = this.app;
    let disposed = false, timer, hiddenSession, hiddenAt;
    const refresh = async () => {
      if (disposed || globalThis.document?.hidden) return;
      try {
        if (!this.reviewUI.researchSession && await this.reviewUI.engine.refreshFromDisk()) {
          this.reviewUI.refreshDesk();
        }
        if (!disposed) await this.receivePool();
      } catch (error) { new Notice(error.message); }
    };
    // iOS suspends timers. Wake on foreground and file changes instead of
    // polling a paired Mac's inbox in the background.
    const schedule = () => {
      if (disposed || globalThis.document?.hidden) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 400);
    };
    const intake = file => {
      if (file.path.startsWith(mobileInbox + '/') && !file.path.slice(mobileInbox.length + 1).includes('/')
        && /\.(md|txt)$/i.test(file.path)) schedule();
    };
    if (vault.on) for (const event of ['create', 'modify', 'rename']) this.registerEvent(vault.on(event, intake));
    if (typeof document !== 'undefined') this.registerDomEvent(document, 'visibilitychange', () => {
      const session = this.reviewUI.researchSession;
      if (document.hidden) {
        hiddenSession = session && !session.closed && session.externalSince == null ? session : null;
        hiddenAt = Date.now();
        return;
      }
      if (hiddenSession && hiddenSession === session && !session.closed) session.started += Date.now() - hiddenAt;
      hiddenSession = null;
      schedule();
    });
    this.register(() => { disposed = true; window.clearTimeout(timer); });
    if (workspace.onLayoutReady) workspace.onLayoutReady(schedule);
    else schedule();
    this.addCommand({ id: 'refresh-review-data', name: '重新读取复习记录与手机收件', icon: 'refresh-cw',
      callback: async () => {
        if (this.reviewUI.researchSession) { new Notice('请先结束当前复习，再重新读取。'); return; }
        try {
          await this.reviewUI.engine.refreshFromDisk();
          await this.receivePool();
          this.reviewUI.refreshDesk();
          new Notice(this.poolError || '复习记录和手机收件已刷新。');
        } catch (error) { new Notice(error.message); }
      } });
  }
  async receivePool() {
    try { await this.pool.receive(); this.poolError = null; }
    catch (error) { this.poolError = String(error.message || error); }
  }
  updateSettings(patch) {
    const pending = (this.settingsTail || Promise.resolve()).then(async () => {
      const { cloudProfile, ...values } = patch;
      // Both devices may have the same settings file open. Preserve options
      // changed on the other device since this instance was started.
      const previous = { ...this.settings, ...await this.loadData?.() };
      const next = { ...previous, ...values, ...(cloudProfile && cloudProfilePatch(previous, cloudProfile)) };
      if (patch.research) next.research = researchOptions({ ...previous.research, ...patch.research });
      if (patch.localAssist) next.localAssist = localAssistOptions({ ...previous.localAssist, ...patch.localAssist });
      if (patch.reviewTopics) next.reviewTopics = reviewTopics(patch.reviewTopics);
      if (patch.reviewGamepadBindings) next.reviewGamepadBindings = gamepadBindings(patch.reviewGamepadBindings);
      await this.saveData(next);
      this.settings = next;
      if (Object.hasOwn(patch, 'palette'))
        for (const body of this.paletteBodies || []) body.dataset.pfrPalette = this.palette;
    });
    this.settingsTail = pending.catch(() => {});
    return pending;
  }
  validPath(path) {
    return typeof path === 'string' && path.length <= 500 && path.endsWith('.md') &&
      path.split('/').every(p => p && p !== '.' && p !== '..' && !p.startsWith('.') && !/[\\:\r\n\0]/.test(p));
  }
  async folders(path) {
    let parent = '';
    for (const part of path.split('/').slice(0, -1)) {
      parent = parent ? parent + '/' + part : part;
      if (!this.app.vault.getAbstractFileByPath(parent)) {
        try { await this.app.vault.createFolder(parent); }
        catch (e) { if (!this.app.vault.getAbstractFileByPath(parent)) throw e; }
      }
    }
  }
  async append(request) {
    if (request.version !== 1 || !/^[a-f0-9-]{36}$/.test(request.id) || request.token !== this.settings.token || !this.validPath(request.file) ||
      typeof request.sourceID !== 'string' || !/^[a-f0-9]{64}$/.test(request.sourceID) || typeof request.perSource !== 'boolean' || typeof request.note !== 'string' || typeof request.content !== 'string' || request.note.length + request.content.length > 500000) throw new Error('Invalid or unpaired request');
    // A dirty open editor is never updated behind the user's back. Retry once saved.
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (view.file?.path === request.file && view.editor) {
        const disk = await this.app.vault.read(view.file);
        if (view.editor.getValue() !== disk) throw new Error('笔记仍有未保存编辑，请保存后重试。');
      }
    }
    const marker = `<!-- pfr:${request.id}:start -->`;
    const block = `\n\n${marker}\n${request.content}\n<!-- pfr:${request.id}:end -->\n`;
    let file = this.app.vault.getAbstractFileByPath(request.file);
    if (!file) {
      await this.folders(request.file);
      try { file = await this.app.vault.create(request.file, request.note + (request.perSource ? `\n\n<!-- pfr-source:${request.sourceID} -->` : '') + block); }
      catch (e) { file = this.app.vault.getAbstractFileByPath(request.file); if (!(file instanceof TFile)) throw e; }
    }
    if (!(file instanceof TFile)) throw new Error('目标不是 Markdown 文件。');
    await this.app.vault.process(file, data => {
      for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
        if (leaf.view.file?.path === request.file && leaf.view.editor && leaf.view.editor.getValue() !== data)
          throw new Error('笔记在接收期间有未保存编辑，请保存后重试。');
      }
      const existingSource = /^<!-- pfr-source:([a-f0-9]{64}) -->$/m.exec(data);
      if (request.perSource && existingSource && existingSource[1] !== request.sourceID)
        throw new Error('目标文献笔记已绑定另一篇文献，请更换文件路径。');
      if (data.includes(marker)) return data; // Retry after crash: never duplicate this ID.
      // Never append inside an unclosed ZotLit / Integration / Markdown region.
      if ((data.match(/%%zt-managed%%/g) || []).length !== (data.match(/%%\/zt-managed%%/g) || []).length)
        throw new Error('ZotLit 管理区域尚未闭合，请先检查笔记。');
      const fences = data.split('\n').filter(l => /^\s*(```|~~~)/.test(l));
      if (fences.length % 2) throw new Error('笔记末尾有未闭合代码块，请先检查笔记。');
      return data + (request.perSource && !existingSource ? `\n\n<!-- pfr-source:${request.sourceID} -->` : '') + block;
    });
    // Read-back through Vault before acknowledging; launch/delivery is not success.
    if (!(await this.app.vault.read(file)).includes(marker)) throw new Error('保存后未找到摘录标记，请重试。');
  }
  async respondToConnectionTests() {
    if (this.checking) return;
    this.checking = true;
    const base = `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const adapter = this.app.vault.adapter;
    try {
      if (!(await adapter.exists(base + '/checks'))) return;
      if (!(await adapter.exists(base + '/check-receipts'))) await adapter.mkdir(base + '/check-receipts');
      const { files } = await adapter.list(base + '/checks');
      for (const path of files.slice(0, 50)) {
        const filename = path.split('/').pop();
        if (!/^[a-f0-9-]{36}\.json$/.test(filename)) continue;
        const stat = await adapter.stat(path);
        if (!stat || stat.size > 16000) continue;
        let request;
        try { request = JSON.parse(await adapter.read(path)); } catch (_) { continue; }
        if (request.version !== 1 || request.kind !== 'connection-test' || request.token !== this.settings.token || filename !== request.id + '.json' || !Number.isFinite(request.created)) continue;
        const age = Date.now() / 1000 - request.created;
        if (age > 120 || age < -10) { await adapter.remove(path); continue; }
        // Only the paired app's explicit auto-send choice enables receiving.
        // A normal connection test never changes this preference.
        if (request.receiveAutomatically === true) {
          await this.updateSettings({ enabled: true });
        }
        await adapter.write(`${base}/check-receipts/${filename}`, JSON.stringify({ version: 1, kind: 'connection-test', id: request.id, token: request.token, ok: true, receiving: this.settings.enabled === true, bridgeVersion: this.manifest.version || '1.2.0' }));
        await adapter.remove(path);
      }
    } catch (_) {
      // The app reports a bounded timeout with recovery steps. No interval rejects,
      // no note writes, and no changes to the user's automatic receiving choice.
    } finally { this.checking = false; }
  }
  async receive(manual, selected) {
    if (this.busy) { if (manual) new Notice('正在接收研贴摘录，请稍候。'); return; }
    this.busy = true;
    const base = `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const adapter = this.app.vault.adapter;
    let count = 0, failed = false;
    try {
      if (!(await adapter.exists(base + '/inbox'))) { if (manual) new Notice('没有待接收的研贴摘录。'); return; }
      if (!(await adapter.exists(base + '/receipts'))) await adapter.mkdir(base + '/receipts');
      const { files } = await adapter.list(base + '/inbox');
      const ordered = [];
      for (const path of files) {
        if (selected && path.split('/').pop() !== selected.id + '.json') continue;
        if (!/^[a-f0-9-]{36}\.json$/.test(path.split('/').pop())) continue;
        const stat = await adapter.stat(path);
        if (!stat || stat.size > 1000000) continue;
        let created = Number(stat.mtime) || 0;
        try { const body = JSON.parse(await adapter.read(path)); if (Number.isFinite(body.created) && body.created > 0) created = body.created * 1000; } catch (_) {}
        ordered.push({ path, created });
      }
      ordered.sort((a, b) => a.created - b.created || a.path.localeCompare(b.path));
      for (const { path } of ordered) {
        const filename = path.split('/').pop();
        if (!/^[a-f0-9-]{36}\.json$/.test(filename)) continue;
        let request;
        try {
          const stat = await adapter.stat(path);
          if (!stat || stat.size > 1000000) continue;
          request = JSON.parse(await adapter.read(path));
          if (request.token !== this.settings.token || filename !== request.id + '.json' || (selected && request.file !== selected.file)) continue;
          await this.append(request);
          const noteURL = 'obsidian://pfr-excerpt?vault=' + encodeURIComponent(this.app.vault.getName?.() || '') + '&file=' + encodeURIComponent(request.file) + '&id=' + encodeURIComponent(request.id);
          await adapter.write(`${base}/receipts/${filename}`, JSON.stringify({ id: request.id, token: request.token, file: request.file, ok: true, noteURL }));
          await adapter.remove(path);
          count++;
        } catch (error) {
          failed = true;
          // Pause even if a read-only/cloud-blocked directory prevents an error receipt.
          this.settings.enabled = false;
          try { await this.updateSettings({ enabled: false }); } catch (_) {}
          if (request?.token === this.settings.token && /^[a-f0-9-]{36}$/.test(request.id)) {
            try { await adapter.write(`${base}/receipts/${filename}`, JSON.stringify({ id: request.id, token: request.token, file: request.file, ok: false, error: String(error.message || error) })); } catch (_) {}
          }
          new Notice('研贴接收失败：' + String(error.message || error));
          break;
        }
      }
      if (manual && !failed) new Notice(count ? `已接收并保存 ${count} 条研贴摘录。` : '没有待接收的研贴摘录。');
    } catch (error) {
      this.settings.enabled = false;
      try { await this.updateSettings({ enabled: false }); } catch (_) {}
      new Notice('研贴队列暂不可读，请检查笔记库权限：' + String(error.message || error));
    } finally { this.busy = false; }
  }
  async receiveForIntake(id, file) {
    for (let attempt = 0; this.busy && attempt < 30; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    await this.receive(false, { id, file });
    const base = `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    const read = await this.app.vault.adapter.read(base + '/receipts/' + id + '.json').catch(() => '');
    let receipt;
    try { receipt = JSON.parse(read); } catch (_) {}
    if (receipt?.id !== id || receipt.token !== this.settings.token || receipt.file !== file || receipt.ok !== true) {
      throw Error('这条研贴摘录还未收到保存回执。可以检查接收状态，再点一次「留待核」。');
    }
  }
}
class BridgeSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    this.cancelCloud?.();
    this.containerEl.empty();
    this.panel = this.containerEl.createDiv({ cls: 'pfr-settings' });
    const review = this.section('复习', 'book-open');
    const ui = this.plugin.reviewUI;
    if (ui) {
      const jump = async open => {
        try { this.app.setting?.close?.(); await open(); }
        catch (error) { new Notice(error.message); }
      };
      new Setting(review).setName('复习台').addButton(b => b.setButtonText('打开复习台')
        .onClick(() => jump(() => ui.openDesk())));
      const options = researchOptions(this.plugin.settings.research);
      const persist = (key, dropdown, displayed = value => value) => async value => {
        try { await this.plugin.updateSettings({ research: { [key]: value } }); }
        catch (error) { dropdown.setValue(displayed(researchOptions(this.plugin.settings.research)[key])); new Notice(error.message); }
      };
      const reminderScope = value => value === 'note' ? 'note' : 'priority';
      new Setting(review).setName('待核提醒范围')
        .setDesc('决定复习台的「接着查」是否只提示与当前笔记有关的问题。')
        .addDropdown(d => d.addOptions({ priority: '全库，当前笔记优先', note: '仅当前笔记' })
          .setValue(reminderScope(options.scope)).onChange(persist('scope', d, reminderScope)));
      new Setting(review).setName('每轮长度').setDesc('到达上限时收尾，可以先答完眼前这道。')
        .addDropdown(d => d.addOptions(Object.fromEntries(Object.entries(reviewLengths).map(([key, plan]) => [key, plan.label])))
          .setValue(options.length).onChange(persist('length', d)));
      new Setting(review).setName('材料呈现').setDesc('可以先想什么样的证据会改变写法，随时点开材料。')
        .addDropdown(d => d.addOptions(reviewPrompts).setValue(options.prompt).onChange(persist('prompt', d)));
      new Setting(review).setName('目标保留率').setDesc('提高保留率通常会增加复习次数。从下次作答起生效。')
        .addSlider(s => s.setLimits(70, 97, 1).setValue(Math.round(ui.engine.data.retention * 100)).setDynamicTooltip()
          .onChange(async value => { try { await ui.engine.retention(value / 100); } catch (e) { new Notice(e.message); } }));
      const save = (key, control, read) => async value => {
        try { await this.plugin.updateSettings({ [key]: value }); }
        catch (error) { control.setValue(read()); new Notice(error.message); }
      };
      const skin = () => this.plugin.settings.reviewButtonStyle === 'simple' ? 'simple' : 'gamepad';
      const feedback = () => this.plugin.settings.reviewFeedback !== false;
      const gamepadSetting = isMobile ? 'mobileReviewGamepad' : 'reviewGamepad';
      const gamepad = () => this.plugin.settings[gamepadSetting] === true;
      new Setting(review).setName('评分按键样式').addDropdown(d => d.addOptions({ gamepad: '手柄按键', simple: '简洁' })
        .setValue(skin()).onChange(save('reviewButtonStyle', d, skin)));
      const keyColors = () => keycapPalette(this.plugin.settings.reviewKeycapPalette);
      new Setting(review).setName('按键配色').setDesc('用于手柄样式的评分按键和卡片工具。')
        .addDropdown(d => d.addOptions(keycapPalettes).setValue(keyColors()).onChange(save('reviewKeycapPalette', d, keyColors)));
      new Setting(review).setName('作答反馈').setDesc('评分保存后，在复习窗口内显示动效和回应。')
        .addToggle(t => t.setValue(feedback()).onChange(save('reviewFeedback', t, feedback)));
      new Setting(review).setName('手柄复习').setDesc(isMobile
        ? '移动端单独开启。系统支持手柄时，配对后在复习窗口按一下手柄即可连接。'
        : '配对后，在复习窗口按一下手柄。使用默认映射，也可自行绑定。')
        .addButton(b => b.setButtonText('按键映射').onClick(() => jump(() => require('./review-gamepad-settings.cjs').openGamepadBindings(this.plugin))))
        .addToggle(t => t.setValue(gamepad()).onChange(save(gamepadSetting, t, gamepad)));
      this.displayAssist(ui);
    } else review.createEl('p', { text: this.plugin.reviewError || '正在准备复习。' });

    const receiver = this.section('摘录接收', 'inbox');
    if (!isMobile) {
      new Setting(receiver).setName('自动接收研贴')
        .setDesc('接收已配对研贴发送的摘录。接收中断时，待发送内容留在队列。')
        .addToggle(t => t.setValue(this.plugin.settings.enabled).onChange(async value => {
          try { await this.plugin.updateSettings({ enabled: value }); }
          catch (error) { t.setValue(this.plugin.settings.enabled); new Notice(error.message); }
        }));
      new Setting(receiver).setName('研贴待发送摘录').addButton(b => b.setButtonText('立即接收').onClick(() => this.plugin.receive(true)));
    }
    new Setting(receiver).setName('手机收件')
      .setDesc('让 iPhone 的「送入加工池」快捷指令保存到此库的 ' + mobileInbox + '。文件同步到本机后自动入池。')
      .addButton(b => b.setButtonText('准备收件夹').onClick(async () => {
        try {
          await this.plugin.folders(mobileInbox + '/capture.md');
          new Notice('手机收件夹就绪');
        } catch (error) { new Notice(error.message); }
      }));
    new Setting(receiver).setName('加工池').setDesc(isMobile ? '在编辑模式选中文字，运行「摘录到加工池」。也可以接收快捷指令保存的摘录。'
        : '在漫读或研贴开启「摘录直入加工池」后，摘录会送到这里。')
      .addButton(b => b.setButtonText('打开加工池').onClick(async () => {
        if (!ui) return;
        try { this.app.setting?.close?.(); await ui.openPool(); }
        catch (error) { new Notice(error.message); }
      }));
    this.displayAppearance();
  }
  section(title, icon) {
    const section = this.panel.createEl('section');
    iconLabel(section.createEl('h2', { cls: 'pfr-setting-heading' }), icon, title);
    return section.createDiv({ cls: 'pfr-setting-rows' });
  }
  displayAppearance() {
    const rows = this.section('外观', 'palette');
    const appearance = rows.createDiv({ cls: 'pfr-appearance' });
    appearance.createEl('p', { cls: 'setting-item-description', text: '配色适用于复习台、加工池和证据窗口。切换后立即生效，并随浅色或深色模式调整。' });
    const grid = appearance.createDiv({ cls: 'pfr-palette-grid', attr: { role: 'group', 'aria-label': '研习配色' } });
    const controls = new Map();
    const sync = () => {
      for (const [key, control] of controls) control.setAttribute('aria-pressed', String(key === this.plugin.palette));
    };
    for (const [key, title] of Object.entries(reviewPalettes)) {
      const control = button(grid, title, async () => {
        try { await this.plugin.updateSettings({ palette: key }); sync(); }
        catch (_) { new Notice('暂时无法保存研习外观，请再试一次。'); }
      });
      control.addClass('pfr-palette-choice');
      control.setAttribute('data-choice', key);
      control.createSpan({ cls: 'pfr-palette-swatch', attr: { 'aria-hidden': 'true' } });
      controls.set(key, control);
    }
    sync();
  }
  hide() { this.cancelCloud?.(); }
  displayAssist(ui) {
    const section = this.section('AI 协助', 'sparkles');
    const mode = new Setting(section).setName('使用方式')
      .setDesc(isMobile ? '移动端默认关闭。本机 Ollama 仅限桌面端。云端只在点按相应功能时发送内容。'
        : '本机与云端各自保存配置。云端由当前操作发起。');
    const detail = section.createDiv({ cls: 'pfr-assist-settings' });
    const cloud = { drafts: {} };
    const render = () => {
      this.cancelCloud?.();
      this.cancelCloud = null;
      detail.empty();
      const active = assistMode(this.plugin.settings);
      if (active === 'local') this.displayLocalAssist(ui, detail);
      if (active === 'cloud') displayCloudSettings(this, ui, detail, cloud);
    };
    mode.addDropdown(d => d.addOptions(assistModes).setValue(assistMode(this.plugin.settings)).onChange(async value => {
      d.setDisabled(true);
      try {
        await this.plugin.updateSettings(isMobile ? { mobileAssistMode: value } : { assistMode: value, ...(value === 'local' && { localAssist: { enabled: true } }) });
        render();
      } catch (error) { d.setValue(assistMode(this.plugin.settings)); new Notice(error.message); }
      finally { d.setDisabled(false); }
    }));
    render();
  }
  displayLocalAssist(ui, modelSettings) {
    const options = localAssistOptions(this.plugin.settings.localAssist);
    const save = patch => this.plugin.updateSettings({ localAssist: patch });
    let portControl, modelControl;
    const connection = new Setting(modelSettings).setName('本机 Ollama 端口')
      .setDesc('默认使用漫读已配置的 11593。')
      .addText(text => {
        portControl = text.setValue(String(options.port));
        text.inputEl.setAttribute('aria-label', '本机 Ollama 端口');
        text.inputEl.setAttribute('inputmode', 'numeric');
        text.onChange(async value => {
          const port = readPort(value);
          if (port == null) return;
          try { await save({ port, model: '' }); fillModels([]); }
          catch (error) { text.setValue(String(this.plugin.settings.localAssist.port)); new Notice(error.message); }
        });
      })
      .addButton(control => control.setButtonText('检查连接').onClick(async () => {
        const port = readPort(portControl.getValue());
        if (port == null) { connection.setDesc('请输入 1 到 65535 之间的端口。'); return; }
        control.setDisabled(true);
        connection.setDesc('正在查找可用的本机文本模型…');
        try {
          const names = await ui.localAssist.models(port);
          if (port !== readPort(portControl.getValue())) return;
          fillModels(names);
          connection.setDesc(names.length ? '已连接。可以选一个模型，或用自动选用。' : '这个端口没有找到可用的本机文本模型。');
        } catch (error) { connection.setDesc(error.message); }
        finally { control.setDisabled(false); }
      }));
    new Setting(modelSettings).setName('用于拟问题和提示的模型')
      .addDropdown(d => { modelControl = d.onChange(async model => {
        try { await save({ model }); }
        catch (error) { d.setValue(this.plugin.settings.localAssist.model); new Notice(error.message); }
      }); });
    function readPort(value) {
      if (!/^\d{1,5}$/.test(value)) return null;
      const port = Number(value);
      return port > 0 && port < 65536 ? port : null;
    }
    const fillModels = names => {
      const selected = this.plugin.settings.localAssist.model;
      const choices = Object.fromEntries([['', '自动选用'], ...[...new Set([...names, selected].filter(Boolean))].map(name => [name, name])]);
      modelControl.selectEl.empty();
      modelControl.addOptions(choices).setValue(selected);
    };
    fillModels([]);
  }
}
module.exports = ResearchBridge;
