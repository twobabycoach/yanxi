// SPDX-License-Identifier: MPL-2.0
const { Notice, MarkdownRenderer, setIcon } = require('obsidian');

async function render(plugin, text, el, file) {
  await MarkdownRenderer.render(plugin.app, text, el, file, plugin);
}

function iconLabel(element, icon, text) {
  element.empty();
  setIcon(element.createEl('span', { cls: 'pfr-ui-icon', attr: { 'aria-hidden': 'true' } }), icon);
  return element.createEl('span', { text });
}

function button(parent, text, action, primary = false, icon) {
  const control = parent.createEl('button', { text, cls: primary ? 'mod-cta' : '', attr: { type: 'button' } });
  if (icon) iconLabel(control, icon, text);
  control.addEventListener('click', async () => {
    try { await action(); } catch (error) { new Notice(error.message); }
  });
  return control;
}

function registerModalShortcut(modal, modifiers, key, action) {
  modal.scope.register(modifiers, key, event => {
    if (modal.closed || event.isComposing) return;
    if (!event.repeat) action();
    return false;
  });
}

function clean(plugin, file, disk) {
  for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
    if (leaf.view.file?.path === file.path && leaf.view.editor && leaf.view.getMode?.() !== 'preview'
      && leaf.view.editor.getValue() !== disk) {
      throw Error('笔记还有未保存编辑，请保存后重试。');
    }
  }
}

function noteLeaf(workspace, file, preferred) {
  const leaves = workspace.getLeavesOfType('markdown').filter(leaf => leaf.view?.file === file);
  return leaves.includes(preferred) ? preferred : leaves[0];
}

function noteText(plugin, file, preferred) {
  const { workspace, vault } = plugin.app;
  const view = noteLeaf(workspace, file, preferred)?.view;
  return view?.getMode?.() !== 'preview' && view?.editor ? view.editor.getValue() : vault.cachedRead(file);
}

module.exports = { render, button, clean, iconLabel, noteLeaf, noteText, registerModalShortcut };
