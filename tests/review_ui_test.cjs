// SPDX-License-Identifier: MPL-2.0
// Desktop Obsidian API contract with the actual shipped UI and FSRS7 engine.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { isBuiltin } = require('node:module');
let checks = 0, currentModal, notices = [];
function check(value, message) { checks++; assert.ok(value, message); }
class Element {
  constructor(tag = 'div', options = {}) {
    this.tag = tag; this.cls = options.cls; this.text = options.text || ''; this.children = []; this.value = '';
    this.hidden = false; this.disabled = false; this.attributes = { ...options.attr };
    this.dataset = {}; this.ownerDocument = { getSelection: () => null }; this.scrollTop = 0;
    this.selectionStart = this.selectionEnd = 0;
  }
  createEl(tag, options) { const e = new Element(tag, options); e.parentElement = this; this.children.push(e); return e; }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  addClass() {} setText(text) { this.text = text; } empty() { this.textContent = ''; }
  setAttribute(name, value) { this.attributes[name] = value; } focus() { this.focused = true; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.text = value; this.children = []; }
  addEventListener(name, work) { this[name] = work; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  querySelectorAll(tag) { return this.children.flatMap(e => [...(e.tag === tag ? [e] : []), ...e.querySelectorAll(tag)]); }
  get childNodes() { return this.children; }
  remove() { this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
}
class Modal {
  constructor(app) {
    this.app = app;
    this.modalEl = new Element();
    this.contentEl = this.modalEl.createDiv();
    this.titleEl = new Element();
    this.shortcuts = [];
    this.scope = { register: (modifiers, key, run) => this.shortcuts.push({ modifiers, key, run }) };
  }
  open() { currentModal = this; this.ready = Promise.resolve(this.onOpen?.()); }
  close() { this.closed = true; this.onClose?.(); }
}
class SuggestModal extends Modal { setPlaceholder() {} }
class TFile { constructor(file) { this.path = file; this.extension = 'md'; this.stat = { size: 500 }; } }
class MarkdownView {}
class ItemView {}
const obsidian = { Modal, TFile, MarkdownView, ItemView, SuggestModal, setIcon() {}, Notice: class { constructor(text) { notices.push(text); } }, MarkdownRenderer: { render: async (_, text, el) => el.setText(text) } };
const bridgeRoot = path.resolve(__dirname, '../src');
const modules = new Map();
function loadUI(name) {
  if (name === 'obsidian') return obsidian;
  if (isBuiltin(name)) return require(name);
  if (!['./review-ui.cjs', './review-view.cjs', './research-ui.cjs', './research-sources.cjs', './review-assist-view.cjs', './review-desk.cjs', './review-pool-view.cjs', './review-batch.cjs', './review-note-groups.cjs', './review-round-view.cjs', './review-recall.cjs', './review-share-view.cjs', './draft-evidence-view.cjs', './draft-overview-view.cjs', './draft-usage.cjs', './review-feedback.cjs'].includes(name)) return require(path.resolve(bridgeRoot, name));
  if (!modules.has(name)) {
    const context = { module: { exports: {} }, require: loadUI, console, Date, Set, Map, process, AbortController };
    vm.runInNewContext(fs.readFileSync(path.join(bridgeRoot, name), 'utf8'), context);
    modules.set(name, context.module.exports);
  }
  return modules.get(name);
}
const { ReviewUI } = loadUI('./review-ui.cjs');
const { parseCards } = require('../src/review-engine.cjs');
const files = new Map(), disk = new Map(), folders = new Set(), commands = new Map(), protocols = new Map();
let active = new TFile('papers/原文.md'), dirty = null, failRename = false, selection = null, opened = null, positioned = null, markdownOpen = true;
const editor = {
  getValue: () => files.get(active.path),
  getSelection: () => selection || '',
  getCursor: where => ({ offset: where === 'to' ? (selection || '').length : 0 }),
  posToOffset: value => value.offset,
  offsetToPos: offset => ({ offset }),
  setCursor: position => { positioned = position.offset; },
  setSelection: position => { positioned = position.offset; },
  scrollIntoView() {}
};
const excerpt = '11111111-2222-3333-4444-555555555555';
const original = `# 研究\n\n<!-- pfr:${excerpt}:start -->\n原文与出处 [@source, p. 23]\n<!-- pfr:${excerpt}:end -->`;
files.set(active.path, original);
const adapter = { exists: async p => disk.has(p) || folders.has(p), read: async p => disk.get(p), write: async (p, text) => disk.set(p, text), rename: async (a,b) => { if (failRename) throw Error('disk unavailable'); disk.set(b,disk.get(a)); disk.delete(a); } };
const plugin = {
  manifest: { id: 'paste-for-research-bridge' }, validPath: p => typeof p === 'string' && !p.includes('..') && p.endsWith('.md'),
  addCommand: c => commands.set(c.id,c), registerObsidianProtocolHandler: (id,cb) => protocols.set(id,cb), registerMarkdownCodeBlockProcessor() {},
  app: { vault: { configDir: '.obsidian', adapter, getMarkdownFiles: () => [...files.keys()].map(p => new TFile(p)), getAbstractFileByPath: p => files.has(p) ? new TFile(p) : null, read: async f => files.get(f.path), cachedRead: async f => files.get(f.path), process: async (f,fn) => files.set(f.path, fn(files.get(f.path))),
    getName: () => '研究库', createFolder: async p => { folders.add(p); },
    create: async (p, text) => { assert.ok(!files.has(p)); files.set(p, text); return new TFile(p); }, delete: async f => { files.delete(f.path); } },
    fileManager: { generateMarkdownLink: file => `[[${file.path}|打开原笔记]]` },
    workspace: { getActiveFile: () => active, getActiveViewOfType: type => type === MarkdownView && markdownOpen
      ? { file: active, ...(selection === null ? { getMode: () => 'preview' } : { editor }) } : null,
      getLeavesOfType: () => dirty ? [{view:{file:active,editor:{getValue:()=>dirty}}}] : [],
      getLeaf: () => ({ openFile: async file => { active = file; opened = file.path; }, view: { editor } }),
      openLinkText: async () => {} } }
};
async function runNoteCommand(command) {
  assert.ok(command.checkCallback(true));
  command.checkCallback(false);
  await new Promise(resolve => setImmediate(resolve));
}
async function click(modal, text) { const b = modal.contentEl.querySelectorAll('button').find(e => !e.disabled && !e.hidden && e.textContent.startsWith(text)); assert.ok(b, `button ${text}`); await b.click(); }
async function saveWithShortcut(modal) {
  const binding = modal.shortcuts.find(shortcut => shortcut.key === 'Enter' && shortcut.modifiers.join('+') === 'Mod');
  assert.ok(binding, 'the save shortcut is registered on the modal');
  assert.equal(binding.run({}), false);
  await new Promise(resolve => setImmediate(resolve));
}
(async () => {
  const ui = await new ReviewUI(plugin).init();
  const retired = ['review-fsrs7', 'review-research', 'review-facts', 'resume-recall-cards', 'receive-excerpts'];
  check(ui.engine.data.model === 'FSRS-7' && retired.every(id => !commands.has(id)), 'the scheduler loads without retired standalone commands');
  check(commands.get('create-research-review').name === '制作科研判断' && commands.get('create-recall-card').checkCallback(true),
    'direct authoring is available in a note with clear names');
  markdownOpen = false;
  check(!commands.get('create-recall-card').checkCallback(true) && !commands.get('open-note-review-groups').checkCallback(true)
    && !commands.get('open-draft-overview').checkCallback(true), 'note-only commands are hidden outside notes');
  markdownOpen = true;
  check(commands.has('draft-evidence') && protocols.has('pfr-evidence-return') && protocols.has('pfr-draft-use'),
    'draft evidence and both directions of navigation are registered');
  let resumed = 0;
  const handoff = 'aaaabbbb-cccc-dddd-eeee-ffff00001111';
  ui.sourceReturns.set(handoff, () => { resumed++; });
  await protocols.get('pfr-source-return')({ id: handoff });
  await protocols.get('pfr-source-return')({ id: handoff });
  check(resumed === 1 && !ui.sourceReturns.has(handoff), 'an original-source return restores its captured context once');
  await ui.create();
  let modal = currentModal;
  const legacyAuthorFields = modal.contentEl.querySelectorAll('textarea');
  check(legacyAuthorFields[1].value === '', 'an excerpt never pre-fills the learner’s answer');
  legacyAuthorFields[0].value = '这个观点的适用条件是什么？';
  legacyAuthorFields[1].value = '先检查它适用的人群和时间。';
  modal.contentEl.children[0].input();
  await click(modal, '保存问答卡');
  check(files.get(active.path).startsWith(original) && files.get(active.path).includes('pfr-card'), 'explicit creation appends a card and preserves original excerpt');
  const indexed = await ui.index(), card = indexed.cards[0];
  check(indexed.cards.length === 1 && ui.engine.data.logs.length === 0, 'creating and indexing does not count a review');
  await protocols.get('pfr-review')({ file: active.path, id: excerpt }); modal = currentModal; await modal.ready;
  check(modal.round.ids.length === 1 && modal.round.ids[0] === card.id, 'an existing review link opens the unified round scoped to its note');
  check(!modal.contentEl.querySelectorAll('button').some(b => b.text.startsWith('想起来了')), 'rating unavailable before revealing answer');
  const share = modal.contentEl.querySelectorAll('button').find(b => b.textContent === '分享这张卡');
  check(share.hidden, 'share is kept off the question side during recall');
  const myAnswer = modal.contentEl.querySelectorAll('textarea')[0];
  myAnswer.value = '换一种方式回答。';
  ui.localAssist.assessAnswer = async (_, context) => {
    assert.equal(context.answer, myAnswer.value);
    assert.equal(context.reference, card.answer);
    return { status: 'aligned', note: '关键意思一致。' };
  };
  await click(modal, '对照答案');
  const scoreGroup = modal.contentEl.querySelectorAll('div').find(element => element.attributes['aria-label'] === '请选择本次回忆情况');
  check(scoreGroup?.focused && scoreGroup.querySelectorAll('button').every(control => !control.focused),
    'revealing focuses the neutral rating group without favoring or arming a rating');
  check(!share.hidden, 'share is available right after revealing an existing answer');
  const feedbackShown = () => modal.modalEl.children.some(element => element.cls === 'pfr-review-feedback');
  check(ui.engine.data.logs.length === 0 && !feedbackShown(), 'revealing answer gives no rating feedback or review');
  check(scoreGroup.querySelectorAll('button').every(control => control.attributes['data-key-tone'])
    && share.attributes['data-key-tone'], 'ratings and utility buttons get colored keycaps');
  await click(modal, '本地对照');
  check(myAnswer.readOnly && modal.contentEl.textContent.includes('关键意思一致') && ui.engine.data.logs.length === 0,
    'a typed answer is locked before comparison, and feedback does not affect scheduling');
  await click(modal, '想起来了');
  check(feedbackShown() && modal.modalEl.textContent.includes('这次是自己想起来的'), 'the save result is acknowledged inside the review modal');
  check(ui.engine.data.logs.length === 1 && ui.engine.data.cards[card.id].state.reps === 1, 'one explicit grade saves one official result');
  const statePath = '.obsidian/plugins/paste-for-research-bridge/review-state.json';
  check(disk.has(statePath + '.bak') && JSON.parse(disk.get(statePath)).cards[card.id].state.stabilityFast > 0, 'atomic storage and backup preserve FSRS7 fast memory');
  modal.end();
  const restored = await new ReviewUI(plugin).init();
  check(restored.engine.data.logs.length === 1, 'UI storage reloads actual review state');
  const renamed = 'papers/改名.md'; files.set(renamed, files.get(active.path)); files.delete(active.path); active = new TFile(renamed);
  check(await ui.resolveFile({file:'papers/原文.md',id:excerpt}) === renamed, 'excerpt deep link resolves after note rename');
  await ui.index();
  check(ui.engine.data.cards[card.id].file === renamed && ui.engine.data.cards[card.id].state.reps === 1, 'note rename retains schedule');
  const before = JSON.stringify(ui.engine.data);
  dirty = files.get(active.path) + '\nunsaved';
  await assert.rejects(() => ui.index()); checks++;
  check(JSON.stringify(ui.engine.data) === before, 'dirty editor does not alter scheduling'); dirty = null;
  const oldModal = currentModal; await protocols.get('pfr-review')({file:'missing.md',id:'bad'});
  check(currentModal === oldModal && notices.some(n => n.includes('没有找到')), 'broken scoped link cannot accidentally open all cards');
  failRename = true;
  await assert.rejects(() => ui.engine.suspend(card, true)); checks++;
  check(!ui.engine.status(card).suspended && JSON.parse(disk.get(statePath)).cards[card.id].suspended === false, 'failed atomic rename preserves both disk and memory');
  failRename = false;
  await ui.engine.suspend(card, true);
  await ui.noteGroups.open(active);
  await click(currentModal, '恢复复习');
  currentModal.close();
  check(!ui.engine.status(card).suspended && ui.engine.data.logs.length === 1, 'resume is separate from answering');
  const external = [], bundled = { module: { exports: {} }, Date, console, process, AbortController, window: { setInterval: () => 1 }, require: name => { external.push(name); if (name === 'obsidian') return {...obsidian, Plugin: class {}, PluginSettingTab: class {}, Setting: class {}}; if (isBuiltin(name)) return require(name); throw Error('Unexpected external module: ' + name); } };
  vm.runInNewContext(fs.readFileSync(path.resolve(bridgeRoot, '../main.js'), 'utf8'), bundled);
  const shipped = Object.assign(new bundled.module.exports(), plugin, { loadData: async () => null, saveData: async () => {}, addSettingTab() {}, registerInterval() {} });
  await shipped.onload();
  check(retired.every(id => !commands.has(id)), 'the installed bundle exposes no retired review or receiver commands');
  check(!shipped.reviewError && shipped.reviewUI.engine.data.model === 'FSRS-7', 'shipped single-file plugin boots FSRS7 without relative file loading');
  check(external.every(name => name === 'obsidian' || isBuiltin(name)), 'all runtime dependencies are bundled except Obsidian and Node built-ins');
  const outcomes = shipped.reviewUI.engine.preview(card);
  check(outcomes.length === 4 && outcomes.every(o => o.card.stabilityFast > 0), 'shipped official UMD actually computes four FSRS7 outcomes');

  // Run the new workflow through the same single-file bundle that gets installed.
  const create = commands.get('create-research-review'), research = { callback: () => shipped.reviewUI.openResearch() };
  const wander = '74e83252-c68d-4afc-9bbc-36b03f64a2d3', item = '532f017a-2025-403e-bd70-aa48d4587b01';
  const direct = 'papers/漫读.md';
  const directText = '# 《记忆悖论》\n\n<!-- wanderread-document:' + item + ' -->\n\n'
    + 'PDF 第 39 页\n\n> 撤掉 AI 之后的考试表现与练习时的表现有落差。\n\n'
    + '[@oakley2025, p. 39]\n\n[在漫读中回到原文](wanderread://read?item=' + item + '&note=' + wander + ')\n\n<!-- wanderread-note:' + wander + ' -->';
  files.set(direct, directText);
  active = new TFile(direct);
  await runNoteCommand(create);
  modal = currentModal;
  const directFields = modal.contentEl.querySelectorAll('textarea');
  check(directFields[1].value.includes('撤掉 AI'), 'Wander direct excerpt pre-fills the evidence in the real bundled entry');
  directFields[0].value = 'AI 提高了学习者的独立论证能力。';
  directFields[2].value = '要把写法收窄，先核对工具撤掉后的独立表现。';
  check(!modal.contentEl.querySelectorAll('select').length, 'the research author asks for a written judgment without choice fields');
  modal.close();
  await runNoteCommand(create);
  check(currentModal === modal && directFields[2].value === '要把写法收窄，先核对工具撤掉后的独立表现。'
    && files.get(direct) === directText,
    'closing and reopening a new judgment restores the form without writing a card');
  await click(modal, '保存练习');
  const directCard = parseCards(files.get(direct), direct)[0];
  check(directCard.materials.length === 1 && !('decision' in directCard.answer), 'one material plus an authored judgment is a complete card');
  check(directCard.materials[0].source.id === wander && directCard.materials[0].source.item === item, 'Wander ID and original page link inputs survive serialization');
  check(files.get(direct).startsWith(directText), 'creating from a Wander note preserves quote, page and citation');
  await runNoteCommand(commands.get('create-recall-card'));
  const wanderAuthor = currentModal;
  check(wanderAuthor.contentEl.textContent.includes('查看漫读摘录'), 'the same short-answer command accepts Wander Read notes');
  const [wanderQuestion, wanderAnswer] = wanderAuthor.contentEl.querySelectorAll('textarea');
  wanderQuestion.value = '什么时候能比较独立论证能力？';
  wanderAnswer.value = '把用工具和撤去工具后的结果分开看。';
  wanderAuthor.contentEl.children[0].input();
  await click(wanderAuthor, '保存问答卡');
  const wanderRecall = parseCards(files.get(direct), direct).find(candidate => candidate.version === 1);
  check(wanderRecall?.origin?.kind === 'wanderread' && wanderRecall.origin.item === item, 'a note short answer keeps its Wander Read identity');


  active = new TFile(renamed);
  await runNoteCommand(create);
  modal = currentModal;
  const pfrFields = modal.contentEl.querySelectorAll('textarea');
  check(pfrFields[1].value.includes('原文与出处'), 'same author command recognizes the previously saved PFR excerpt');
  pfrFields[0].value = '两项材料能支持同一结论。';
  await click(modal, '添加对照材料');
  modal.materials[1].input.value = '两项研究中的观测变量不同。';
  pfrFields[2].value = '回到两个研究对变量的界定。';
  await click(modal, '保存练习');
  const pfrCard = parseCards(files.get(renamed), renamed).find(candidate => candidate.version === 2);
  check(pfrCard.materials[0].source.id === excerpt && pfrCard.materials[0].source.kind === 'pfr', 'PFR identity and old flashcard are preserved');

  const manuscript = 'papers/综述初稿.md', paragraph = 'AI 辅助下写作表现有所提高。';
  const article = paragraph + '\n\n第二段保持原样。\n';
  active = new TFile(manuscript);
  files.set(manuscript, article);
  selection = paragraph;
  await runNoteCommand(create);
  modal = currentModal;
  const author = modal;
  check(author.contentEl.querySelectorAll('textarea')[0].value === paragraph, 'selection in the manuscript is used as the claim');
  await click(author, '带入摘录');
  const originalResults = currentModal.getSuggestions('漫读 撤掉 AI');
  check(originalResults.some(entry => entry.file.path === direct), 'the evidence finder searches both page title and excerpt text');
  await currentModal.onChooseSuggestion(originalResults.find(entry => entry.file.path === direct));
  check(author.contentEl.querySelectorAll('textarea')[1].value.includes('撤掉 AI'), 'evidence can be linked from another note');
  await click(author, '添加对照材料');
  const fields = author.contentEl.querySelectorAll('textarea');
  fields[2].value = '只比较了有辅助时交出的文章。';
  fields[3].value = '独立表现要用撤掉工具之后的材料来检验。';
  fields[4].value = '后测时是否还允许使用 AI？';
  author.close();
  const inserted = '## 新增节标题\n\n';
  files.set(manuscript, inserted + article);
  await runNoteCommand(create);
  check(currentModal === author && fields[1].value.includes('撤掉 AI') && fields[4].value === '后测时是否还允许使用 AI？',
    'linked materials and the manuscript annotation survive interruption');
  await click(author, '保存练习');
  selection = null;
  const draftCard = parseCards(files.get(manuscript), manuscript)[0];
  check(draftCard.draft.block && files.get(manuscript).startsWith(inserted + paragraph + ' ^' + draftCard.draft.block)
    && files.get(manuscript).includes('第二段保持原样。'), 'draft is anchored without replacing manuscript prose');

  // Source renames resolve by the original marker. Looking up a source leaves the schedule alone.
  const moved = 'papers/漫读重命名.md';
  files.set(moved, files.get(direct)); files.delete(direct);
  const initialReviews = shipped.reviewUI.engine.data.logs.length;
  shipped.settings.research.prompt = 'claim';
  research.callback(); modal = currentModal; await modal.ready;
  shipped.settings.research.prompt = 'materials';
  const materialPane = modal.contentEl.querySelectorAll('div').find(el => el.attributes['aria-label'] === '判断材料');
  check(materialPane.hidden && modal.contentEl.querySelectorAll('textarea')[0].attributes.placeholder.includes('用自己的话'),
    'initial unaided recall keeps the evidence collapsed');
  await click(modal, '看材料');
  check(!materialPane.hidden && shipped.reviewUI.engine.data.logs.length === initialReviews, 'revealing material is unscored');
  const paused = modal;
  modal.close();
  research.callback(); modal = currentModal; await modal.ready;
  check(modal === paused && !materialPane.hidden, 'closing the round keeps the evidence open on resume');
  await click(modal, '对照我的判断');
  check(shipped.reviewUI.engine.data.logs.length === initialReviews, 'looking at the authored judgment does not add a rating');
  await click(modal, '试一份新材料');
  const otherClippings = currentModal.getSuggestions('原文与出处');
  check(otherClippings.some(entry => entry.file.path === renamed) && !currentModal.getSuggestions('撤掉 AI').length,
    'variant practice uses a different real excerpt');
  await currentModal.onChooseSuggestion(otherClippings.find(entry => entry.file.path === renamed));
  check(modal.peekEl.textContent.includes('对照当时的判断') && shipped.reviewUI.engine.data.logs.length === initialReviews,
    'examining a new excerpt keeps the original rating pending');
  await click(modal, '返回判断');
  await click(modal, '查漫读出处');
  check(modal.peekEl.textContent.includes('已找回') && modal.peekEl.textContent.includes('漫读重命名.md'), 'the in-session source reader resolves renamed evidence');
  await click(modal, '返回判断');
  check(!modal.screen.hidden && modal.peekEl.hidden, 'closing preview restores the pending judgment');
  await click(modal, '查漫读出处');
  await click(modal, '在笔记中打开');
  check(opened === moved && positioned === files.get(moved).indexOf('PDF 第 39 页'), 'source navigation follows the stable Wander marker after a rename');
  check(shipped.reviewUI.engine.data.logs.length === initialReviews, 'source lookup does not create a rating');

  const continued = modal;
  research.callback(); modal = currentModal; await modal.ready;
  check(modal === continued && !modal.screen.hidden && modal.peekEl.hidden, 'opening research again resumes the same exercise and feedback');
  await click(modal, '带回稿件');
  const note = modal.peekEl.querySelectorAll('textarea')[0];
  const localQuestion = '后测材料里是否说明已撤掉写作工具？';
  const startingText = note.value;
  shipped.reviewUI.localAssist.suggest = async (_, context) => {
    assert.equal(context.question, startingText);
    assert.match(context.materials[0], /撤掉 AI/);
    return { question: localQuestion };
  };
  await click(modal, '本地拟一句');
  check(modal.peekEl.textContent.includes(localQuestion) && note.value === startingText
    && shipped.reviewUI.engine.data.logs.length === initialReviews, 'an optional local draft is visible but cannot fill a field or rate before acceptance');
  note.value = '后测时是否还允许使用 AI？请核对原表。';
  note.input();
  const apply = modal.peekEl.querySelectorAll('button').find(control => control.textContent === '采用这句');
  await apply.click();
  check(note.value.includes('请核对原表'), 'a late local suggestion cannot overwrite edits made while thinking');
  await click(modal, '带回批注');
  check(opened === manuscript && positioned === inserted.length && files.get(manuscript).includes('待核：后测时是否还允许使用 AI？请核对原表。')
    && files.get(manuscript).includes('第二段保持原样。'), 'feedback lands back at the exact section and appends the authored annotation');
  check(shipped.reviewUI.engine.data.logs.length === initialReviews, 'returning an annotation is independent of rating the exercise');
  research.callback(); modal = currentModal; await modal.ready;
  await click(modal, '想起来了');
  const rated = shipped.reviewUI.engine.data.logs.at(-1);
  check(rated.cardID === draftCard.id && rated.review.rating === 3 && rated.after.stabilityFast > 0 && rated.selfRated === true,
    'one deliberate self-rating commits one official FSRS-7 Good');
  check(shipped.reviewUI.engine.data.logs.length === initialReviews + 1, 'the restored attempt receives one rating');
  modal.end();

  active = new TFile(moved);
  research.callback(); modal = currentModal; await modal.ready;
  await click(modal, '对照我的判断');
  await click(modal, '没想起');
  const again = shipped.reviewUI.engine.data.logs.at(-1);
  check(again.cardID === directCard.id && again.review.rating === 1 && again.judgmentCorrect === undefined,
    'self-assessment schedules a lapse without inventing a correct or incorrect answer');
  modal.end();
  const lastCount = shipped.reviewUI.engine.data.logs.length;
  active = new TFile(renamed);
  research.callback(); modal = currentModal; await modal.ready;
  const ended = modal;
  await click(modal, '结束本轮');
  research.callback(); modal = currentModal; await modal.ready;
  check(ended !== modal && shipped.reviewUI.engine.data.logs.length === lastCount, 'explicit end starts a fresh round and does not rate the current judgment');
  await click(modal, '待核');
  check(shipped.reviewUI.engine.data.cards[pfrCard.id].suspended && shipped.reviewUI.engine.data.logs.length === lastCount,
    'setting evidence aside for verification suspends without a memory update');
  modal.end();
  active = new TFile(moved);
  const sourceBefore = files.get(moved);
  await runNoteCommand(commands.get('create-research-followup'));
  const reminder = currentModal;
  reminder.contentEl.querySelectorAll('textarea')[0].value = '以后补对照时，是否要区分写作表现和独立能力？';
  await click(reminder, '保存待核');
  const pending = shipped.reviewUI.engine.followUps.find(entry => !entry.linked);
  check(pending?.material?.source.kind === 'wanderread' && files.get(moved) === sourceBefore
    && shipped.reviewUI.engine.data.logs.length === lastCount, 'a pending question retains the excerpt without creating a rating or editing the note');
  research.callback(); modal = currentModal; await modal.ready;
  await click(modal, '接着查');
  check(modal.peekEl.textContent.includes(pending.question) && modal.peekEl.textContent.includes('撤掉 AI'),
    'manual review in the linked note offers the saved unfinished question and its source');
  modal.end();

  const intake = protocols.get('pfr-intake');
  await intake({ kind:'wanderread', file: direct, id: wander, item });
  const fromWander = currentModal;
  check(fromWander.contentEl.textContent.includes('撤掉 AI') &&
    fromWander.contentEl.querySelectorAll('textarea')[0].value === pending.question,
    'Wander opens the exact relocated excerpt and its existing handwritten question');
  fromWander.close();
  await intake({ kind:'pfr', file: 'papers/原文.md', id: excerpt });
  const fromPaste = currentModal;
  const notesBefore = files.get(renamed);
  check(fromPaste.titleEl.textContent === '留待核' && fromPaste.contentEl.textContent.includes('原文与出处'),
    'a saved Paste for Research excerpt opens the same intake at its exact relocated source');
  await click(fromPaste, '保存待核');
  const openedPending = shipped.reviewUI.engine.followUps.filter(entry => !entry.linked && entry.material?.source.id === excerpt);
  check(openedPending.length === 1 && openedPending[0].question === '' && files.get(renamed) === notesBefore
    && shipped.reviewUI.engine.data.logs.length === lastCount, 'an explicit blank save holds only the source and leaves scheduling untouched');
  await intake({ kind:'pfr', file: renamed, id: excerpt });
  check(currentModal.titleEl.textContent === '安排回看', 'a repeated handoff opens the saved entry');
  await click(currentModal, '保存待核');
  check(shipped.reviewUI.engine.followUps.filter(entry => !entry.linked && entry.material?.source.id === excerpt).length === 1, 'reopening and saving cannot duplicate the pending entry');
  const savedFollowUp = openedPending[0];
  await shipped.reviewUI.engine.dismissFollowUp(savedFollowUp, true);
  check(shipped.reviewUI.engine.followUps.find(row => row.id === savedFollowUp.id)?.dismissed
    && files.get(renamed) === notesBefore, 'dismissing saves the reminder for recovery without editing the source note');
  await shipped.reviewUI.engine.dismissFollowUp(savedFollowUp, false);
  check(!shipped.reviewUI.engine.followUps.find(row => row.id === savedFollowUp.id)?.dismissed,
    'restoring a reminder preserves its original identifier and source');
  const lastModal = currentModal;
  await intake({ kind:'wanderread', file:moved, id:wander, item:'foreign' });
  check(currentModal === lastModal && notices.some(value => value.includes('缺少有效的摘录出处')), 'malformed intake cannot open an unrelated source');

  const { clozeCard, poolEntry } = require('../src/review-pool.cjs');
  const poolText = '方法选择取决于研究问题和材料。';
  const poolRow = poolEntry({ version: 1, kind: 'review-pool-excerpt', source: 'wanderread', id: wander, item, text: poolText });
  await shipped.reviewUI.engine.importPool([poolRow]);
  const groupCards = [clozeCard(poolText, 0, 4), clozeCard(poolText, 7, 11)];
  await shipped.reviewUI.engine.savePoolCards(wander, groupCards);
  const matching = await shipped.reviewUI.noteGroups.groups(new TFile(moved));
  check(matching.some(group => group.pool?.id === wander && group.cards.length === 2),
    'an archive links to the exact stored review group after the note was moved');
  const foreignNote = 'papers/相似摘录.md';
  files.set(foreignNote, directText.replace(item, excerpt));
  const mismatch = await shipped.reviewUI.noteGroups.groups(new TFile(foreignNote));
  check(!mismatch.some(group => group.pool), 'the same clip ID in a different document does not cross-link');
  await shipped.reviewUI.openArchivedSource(poolRow);
  check(opened === moved && positioned >= 0 && shipped.reviewUI.engine.data.logs.length === lastCount,
    'the pool opens the exact archived note and does not record a review');
  files.delete(foreignNote);

  const { PoolPane } = loadUI('./review-pool-view.cjs');
  const batchUI = shipped.reviewUI;
  const { randomUUID } = require('node:crypto');
  const batchRows = (title, size) => Array.from({ length: size }, (_, index) =>
    poolEntry({ version: 1, kind: 'review-pool-excerpt', source: 'wanderread', id: randomUUID(), item,
      title, text: '条件会影响结论 ' + (index + 1) }));
  const clozeRows = batchRows('挖空验收', 3), shortRows = batchRows('短问答验收', 3), judgmentRows = batchRows('判断验收', 2);
  await batchUI.engine.importPool([...clozeRows, ...shortRows, ...judgmentRows]);
  const pane = new PoolPane({ ui: batchUI }, new Element());
  const filter = query => { pane.search.value = query; pane.search.input({}); };
  async function startMode(query, mode) {
    filter(query);
    await pane.batchStart.click();
    check(!pane.modeBar.hidden && pane.modeSummary.textContent.includes('条待处理'), 'batch chooser discloses its filtered scope');
    await pane.modeButtons[mode].click();
    return currentModal;
  }
  const cloze = await startMode('挖空验收', 0);
  const clozeId = cloze.entry.id;
  const markBinding = cloze.shortcuts.find(binding => binding.key === 'K' && binding.modifiers.join('+') === 'Mod+Shift');
  check(markBinding, 'cloze registers the shortcut on the modal, independently of its editor body');
  const markWithShortcut = (start, end, event = {}) => {
    cloze.entryField.setSelectionRange(start, end);
    return markBinding.run(event);
  };
  async function markFirstBlank(author) {
    const input = author.contentEl.querySelectorAll('textarea')[0];
    input.setSelectionRange(0, 2);
    input.select();
    await click(author, '挖空选中文字');
  }
  cloze.entryField.focused = false;
  check(markWithShortcut(0, 2) === false && cloze.entryField.focused && cloze.contentEl.textContent.includes('1 个空'),
    'the modal shortcut uses the retained selection and returns focus to the paragraph');
  markWithShortcut(5, 7, { isComposing: true });
  markWithShortcut(5, 7, { repeat: true });
  check(cloze.contentEl.textContent.includes('1 个空'), 'composition and a held-down key do not mark a second blank');
  const fallback = cloze.shortcuts.find(binding => binding.modifiers === null && binding.key === null);
  assert.ok(fallback);
  const mac = process.platform === 'darwin';
  const physicalKey = { code: 'KeyK', key: 'Process', shiftKey: true, metaKey: mac, ctrlKey: !mac };
  assert.equal(fallback.run({ ...physicalKey, isComposing: true }), undefined);
  assert.equal(fallback.run({ ...physicalKey, code: 'KeyJ' }), undefined);
  assert.equal(fallback.run({ ...physicalKey, altKey: true }), undefined);
  assert.equal(fallback.run({ ...physicalKey, key: 'J' }), undefined);
  check(cloze.contentEl.textContent.includes('1 个空'), 'the physical fallback leaves active composition and other commands alone');
  check(fallback.run(physicalKey) === false && cloze.contentEl.textContent.includes('2 个空'),
    'a second selection can be marked even when the input method omits the logical key');
  await saveWithShortcut(cloze);
  check(currentModal === cloze && !cloze.closed && cloze.entry.id !== clozeId &&
    cloze.contentEl.textContent.includes('第 2 / 3 条'), 'saving a cloze advances inside the same editor');
  assert.ok(!cloze.shortcuts.some(binding => binding.key === 'Enter' && binding.modifiers?.includes('Alt')));
  markWithShortcut(0, 2);
  check(cloze.shortcuts.filter(binding => binding.key === 'K').length === 1 && cloze.contentEl.textContent.includes('1 个空')
    && batchUI.engine.poolCards.filter(card => card.poolId === clozeId).length === 2,
    'the same shortcut follows the new paragraph and the first two blanks were saved');
  const skipped = cloze.entry.id;
  await click(cloze, '跳过这条');
  await markFirstBlank(cloze);
  await click(cloze, '保存并完成');
  check(cloze.closed && !batchUI.poolBatch && !batchUI.engine.poolCards.some(card => card.poolId === skipped),
    'finishing closes the author and leaves skipped excerpts unprocessed');

  filter('短问答验收');
  pane.toggleBatch();
  pane.checked = new Set(shortRows.slice(0, 2).map(row => row.id));
  pane.updateBatchControls();
  await pane.batchStart.click();
  await pane.modeButtons[1].click();
  const short = currentModal;
  const firstShort = short.entry.id;
  const setShort = text => {
    short.entryField.value = '结论受什么影响？';
    short.contentEl.querySelectorAll('textarea')[1].value = text;
    // The lightweight DOM delivers input to the author body directly.
    short.contentEl.children[0].input();
  };
  await click(short, '论文大纲');
  setShort('研究条件。');
  short.contentEl.querySelectorAll('input')[0].value = '从适用范围回想';
  short.close();
  await pane.batchStart.click();
  check(currentModal === short && !short.closed && short.entryField.value === '结论受什么影响？',
    'a paused batch resumes on the same partially authored question');
  const saveBatchCards = batchUI.engine.saveBatchCards;
  batchUI.engine.saveBatchCards = async () => { throw Error('模拟保存失败'); };
  await click(short, '保存并下一条');
  batchUI.engine.saveBatchCards = saveBatchCards;
  check(short.entry.id === firstShort && short.contentEl.textContent.includes('模拟保存失败'),
    'failed persistence retains the current excerpt and editor');
  await saveWithShortcut(short);
  check(currentModal === short && short.entry.id !== firstShort && short.entryField.value === '',
    'short answers advance without carrying input into the next excerpt');
  setShort('受原文所述前提影响。');
  await click(short, '保存并完成');
  const savedShort = batchUI.engine.poolCards.find(card => card.poolId === firstShort);
  check(savedShort.hint === '从适用范围回想' && savedShort.frame === 'outline' && !batchUI.engine.poolCards.some(card => card.poolId === shortRows[2].id),
    'short answer hints are stored and selected processing stays inside its scope');
  batchUI.openFacts(savedShort.id);
  await currentModal.ready;
  check(currentModal.contentEl.querySelectorAll('details').some(details => !details.open &&
    details.textContent.includes('从适用范围回想')), 'a short answer cue is available behind a closed disclosure');
  await click(currentModal, '对照答案');
  check(currentModal.titleEl.textContent === '框架回忆' && currentModal.contentEl.textContent.includes('换个题目试用'),
    'a framework card offers an optional transfer after recall');

  const judgment = await startMode('判断验收', 2);
  const firstJudgment = judgment.pool.id;
  await saveWithShortcut(judgment);
  check(judgment.pool.id === firstJudgment && judgment.contentEl.textContent.includes('先写一句你想判断的话。'),
    'the judgment save shortcut shows validation without changing the current excerpt');
  const fillJudgment = () => {
    judgment.claim.value = '这个结论适用于所有场合。';
    judgment.reason.value = '研究只覆盖其中一类。';
    judgment.hint.value = '比较材料里的适用对象';
  };
  fillJudgment();
  await saveWithShortcut(judgment);
  check(currentModal === judgment && judgment.pool.id !== firstJudgment && judgment.claim.value === ''
    && judgment.materials[0].input.value === judgment.pool.text, 'judgment batch preloads the next excerpt in the same modal');
  fillJudgment();
  await click(judgment, '保存并完成');
  const savedJudgment = batchUI.engine.poolCards.find(card => card.poolId === firstJudgment);
  check(savedJudgment.hint === '比较材料里的适用对象' && savedJudgment.materials[0].source.id === firstJudgment,
    'judgment hints and original source identity persist together');

  const clip = '公地管理可以采用社区规则。\n\n开放进入往往缺少明确的使用边界。';
  active = new TFile('研究笔记/制度.md');
  const untouched = clip + '\n\n第三段。';
  files.set(active.path, untouched);
  selection = clip;
  const capture = commands.get('capture-note-excerpt');
  check(capture.editorCheckCallback(true, editor, { file: active }), 'the capture command is offered for a note selection');
  capture.editorCheckCallback(false, editor, { file: active });
  const noteId = await batchUI.noteCaptureTail;
  const captured = batchUI.engine.data.pool[noteId];
  check(captured.text === clip && files.get(active.path) === untouched
    && files.get(captured.note.archivePath).includes('[[研究笔记/制度.md|打开原笔记]]'),
    'capture preserves both paragraphs and writes a native backlink without editing the source note');
  check(await batchUI.captureNoteExcerpt(editor, active) === noteId, 'sending the same selection repeatedly reuses the existing excerpt');
  pane.currentEntry = captured;
  assert.ok(pane.openCloze());
  const multiAuthor = currentModal;
  assert.equal(multiAuthor.entryField.value, clip);
  const clozeKey = multiAuthor.shortcuts.find(binding => binding.key === 'K');
  const markWord = word => {
    const offset = clip.indexOf(word);
    assert.ok(offset >= 0);
    multiAuthor.entryField.setSelectionRange(offset, offset + word.length);
    clozeKey.run({});
  };
  markWord('社区规则');
  batchUI.localAssist.suggestHint = async (_, context) => {
    assert.equal(context.question, clip.replace('社区规则', '〔…〕'));
    assert.equal(context.answer, '社区规则');
    return { hint: '想想谁来约定公用空间怎么用。' };
  };
  await click(multiAuthor, '本地拟提示');
  await click(multiAuthor, '采用这句');
  markWord('使用边界');
  check(multiAuthor.contentEl.textContent.includes('2 个空') && multiAuthor.contentEl.querySelectorAll('input')[0].value === '',
    'a second paragraph can be marked and its hint field stays independent');
  await click(multiAuthor, '一起回忆');
  await click(multiAuthor, '保存练习');
  const clozeNote = batchUI.engine.poolCards.find(value => value.poolId === noteId);
  check(clozeNote.cloze.text === clip && clozeNote.cloze.blanks[0].hint.includes('公用空间')
    && clozeNote.cloze.blanks[1].hint === '', 'a multi-paragraph cloze and per-blank cue survive save');
  const oldPath = active.path;
  active.path = '文献札记/已移动制度.md';
  files.set(active.path, '前言。\n\n' + untouched);
  files.delete(oldPath);
  await batchUI.engine.moveFollowUps(oldPath, active.path);
  check((await batchUI.noteGroups.groups(active)).some(group => group.pool?.id === noteId),
    'the source note retains its review group after a move');
  await batchUI.openArchivedSource(captured);
  check(opened === active.path && positioned === '前言。\n\n'.length, 'the moved note opens at the selected excerpt');
  batchUI.openFacts(clozeNote.id); modal = currentModal; await modal.ready;
  const clue = modal.contentEl.querySelectorAll('details').find(details => details.textContent.includes('公用空间'));
  check(clue && !clue.open && !modal.contentEl.querySelectorAll('button').some(control => control.textContent.includes('提示后答对')),
    'a cloze cue stays closed until asked for and cannot be scored before reveal');
  clue.open = true;
  clue.toggle();
  await click(modal, '先想一想');
  await click(modal, '提示后答对');
  const assisted = batchUI.engine.data.logs.at(-1);
  check(assisted.cardID === clozeNote.id && assisted.review.rating === 1 && assisted.recall.outcome === 'assisted' && assisted.recall.hintSeen,
    'correct after a cue is recorded distinctly and schedules an official Again');

  const cachedNote = new TFile('cached.md'), unavailable = new TFile('unavailable.md');
  cachedNote.stat.mtime = unavailable.stat.mtime = 1;
  let cacheReads = 0, shouldFail = true, cachedBody = files.get(manuscript);
  const vaultEvents = {};
  const cachedUI = await new ReviewUI({
    ...plugin, manifest: { id: 'pfr-index-test' }, registerEvent() {},
    app: { ...plugin.app, workspace: { ...plugin.app.workspace, on() {} }, vault: {
      ...plugin.app.vault, on: (event, handler) => { vaultEvents[event] = handler; },
      getMarkdownFiles: () => [cachedNote, unavailable],
      cachedRead: async file => {
        cacheReads++;
        if (file === cachedNote) return cachedBody;
        if (shouldFail) throw Error('temporarily unavailable');
        return '# Back online';
      }
    } }
  }).init();
  const partial = await cachedUI.index(true);
  check(partial.cards.length === 1 && partial.unread === 1 && cacheReads === 2, 'an unreadable note does not block a completed judgment elsewhere');
  shouldFail = false;
  const reconnected = await cachedUI.index(true);
  check(reconnected.cards.length === 1 && reconnected.unread === 0 && cacheReads === 3, 'only the unavailable note is retried');
  await cachedUI.index(true);
  check(cacheReads === 3, 'an unchanged bank needs no second set of reads');
  cachedBody = cachedBody.replace(paragraph, '证据已改。').replace(paragraph, '证据已改。');
  vaultEvents.modify(cachedNote);
  const updated = await cachedUI.index(true);
  check(updated.cards[0].hash !== partial.cards[0].hash && cacheReads === 4, 'the modify event invalidates even an unchanged stat key');

  const temporaryVault = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pfr-state-'));
  try {
    const diskPath = relative => path.join(temporaryVault, relative);
    fs.mkdirSync(path.dirname(diskPath(statePath)), { recursive: true });
    const previousReview = { libraryVersion: '6.0.0', kind: 'rating' };
    const first = { version: 1, model: 'FSRS-7', libraryVersion: '6.0.0', retention: 0.95, cards: {}, logs: [previousReview] };
    fs.writeFileSync(diskPath(statePath), JSON.stringify(first));
    const desktopAdapter = {
      getFullPath: diskPath,
      exists: async relative => fs.existsSync(diskPath(relative)),
      read: async relative => fs.readFileSync(diskPath(relative), 'utf8'),
      write: async (relative, value) => fs.writeFileSync(diskPath(relative), value),
      rename: async () => { throw Error('Obsidian refuses to replace an existing file'); }
    };
    const actual = await new ReviewUI({ ...plugin, app: { ...plugin.app, vault: { ...plugin.app.vault, adapter: desktopAdapter } } }).init();
    check(fs.readFileSync(diskPath(statePath), 'utf8') === JSON.stringify(first), 'loading older review data does not rewrite it');
    await actual.engine.synchronize([draftCard]);
    await actual.engine.rate(draftCard, 3, 0);
    const stored = JSON.parse(fs.readFileSync(diskPath(statePath), 'utf8'));
    check(stored.logs.length === 2 && stored.retention === 0.95 && !fs.existsSync(diskPath(statePath + '.tmp')),
      'desktop storage atomically replaces an existing file and keeps user settings');
    const { FSRSVersion } = require('../src/vendor/node_modules/ts-fsrs/dist/index.umd.js');
    check(stored.libraryVersion === FSRSVersion.slice(1) && stored.logs[1].libraryVersion === FSRSVersion.slice(1)
      && stored.logs[0].libraryVersion === previousReview.libraryVersion, 'new reviews record the loaded library version and earlier reviews keep theirs');
    check(JSON.parse(fs.readFileSync(diskPath(statePath + '.bak'), 'utf8')).logs.length === 1, 'backup preserves the previous state');
    fs.writeFileSync(diskPath(statePath), JSON.stringify(first));
    await assert.rejects(() => actual.engine.suspend(draftCard, true), /在别处更改/); checks++;
    check(JSON.parse(fs.readFileSync(diskPath(statePath), 'utf8')).logs.length === 1, 'external state change is preserved');
  } finally {
    fs.rmSync(temporaryVault, { recursive: true, force: true });
  }
  console.log(`FSRS7 UI contract: ${checks} checks passed.`);
})().catch(e => { console.error(e); process.exit(1); });
