// SPDX-License-Identifier: MPL-2.0
// Executes the shipped companion with an isolated Vault/Editor contract, no personal vault.
const assert = require('assert/strict');
const fs = require('fs');
const vm = require('vm');
let checks = 0;
function check(value, name) { checks++; assert.ok(value, name); }
class TFile { constructor(path) { this.path = path; } }
class Plugin {}
const context = { module: { exports: {} }, require: name => name === 'obsidian' ? { Plugin, Notice: class {}, TFile, PluginSettingTab: class {}, Setting: class {} } : require(name), window: {}, console };
vm.runInNewContext(fs.readFileSync(process.argv[2], 'utf8'), context);
const Bridge = context.module.exports;
const bridge = new Bridge();
bridge.settings = { token: 'paired', enabled: false };
const files = new Map(); let creates = 0; let processes = 0; let editor = null; let racingEdit = false;
bridge.app = {
  vault: {
    getAbstractFileByPath: path => files.has(path) ? new TFile(path) : null,
    createFolder: async () => {},
    create: async (path, text) => { if (files.has(path)) throw Error('exists'); creates++; files.set(path, text); return new TFile(path); },
    read: async file => files.get(file.path),
    process: async (file, fn) => { processes++; if (racingEdit && editor) editor.value = 'new unsaved edit'; files.set(file.path, fn(files.get(file.path))); }
  },
  workspace: { getLeavesOfType: () => editor ? [{ view: { file: new TFile('papers/test.md'), editor: { getValue: () => editor.value } } }] : [] }
};
const request = { version: 1, sourceID: 'a'.repeat(64), perSource: true, id: '11111111-2222-3333-4444-555555555555', token: 'paired', file: 'papers/test.md', note: '---\ntitle: "Paper"\n---\n\n# Paper', content: '> An excerpt.\n\n[@key, p. 98]\n\n^pfr-example' };
async function rejects(fn, name) { checks++; await assert.rejects(fn, undefined, name); }
(async () => {
  await bridge.append(request);
  check(creates === 1, 'create missing note once');
  const first = files.get(request.file);
  check(first.startsWith(request.note), 'frontmatter first');
  check(first.includes(request.content), 'exact excerpt payload preserved');
  check(!first.includes('## 研贴摘录'), 'receiver adds no visible heading outside the user template');
  await bridge.append(request);
  check(files.get(request.file) === first, 'same ID retry cannot duplicate');
  await rejects(() => bridge.append({ ...request, sourceID: 'b'.repeat(64) }), 'another paper cannot enter the same per-source note');
  const second = { ...request, id: '22222222-2222-3333-4444-555555555555' };
  await bridge.append(second);
  check(files.get(request.file).split(request.content).length === 3, 'intentional same text with different IDs retained');
  files.set('papers/managed.md', '---\ntitle: "User note"\n---\n\n%%zt-managed%%\nmanaged text\n%%/zt-managed%%\n\nMy own thoughts.');
  const before = files.get('papers/managed.md');
  await bridge.append({ ...second, file: 'papers/managed.md' });
  check(files.get('papers/managed.md').startsWith(before), 'managed region and existing note untouched');
  files.set('papers/unclosed.md', '%%zt-managed%%\nmanaged text');
  await rejects(() => bridge.append({ ...second, file: 'papers/unclosed.md' }), 'unclosed manager region protected');
  files.set('papers/code.md', '```python\nprint(1)');
  await rejects(() => bridge.append({ ...second, file: 'papers/code.md' }), 'unclosed code fence protected');
  for (const path of ['../outside.md', '/a.md', '.obsidian/config.md', 'a//b.md', 'a/../b.md', 'a\\b.md', 'bad.md\n']) {
    await rejects(() => bridge.append({ ...second, file: path }), 'path traversal refused');
  }
  await rejects(() => bridge.append({ ...second, token: 'wrong' }), 'unpaired sender refused');
  await rejects(() => bridge.append({ ...second, id: '../../bad' }), 'invalid IDs refused');
  editor = { value: 'unsaved edit' };
  const unchanged = files.get(request.file);
  await rejects(() => bridge.append({ ...second, id: '33333333-2222-3333-4444-555555555555' }), 'dirty editor protected');
  check(files.get(request.file) === unchanged, 'dirty buffer failure leaves note unchanged');
  editor.value = unchanged; racingEdit = true;
  await rejects(() => bridge.append({ ...second, id: '44444444-2222-3333-4444-555555555555' }), 'edit racing process protected');
  check(files.get(request.file) === unchanged, 'racing edit leaves disk unchanged');

  editor = null; racingEdit = false;
  // Real isolated inbox/receipt files with the shipped receive loop. Vault/Editor
  // remain an API contract double, not a running Obsidian process.
  const nodePath = require('path');
  const fixtureRoot = fs.mkdtempSync(nodePath.join(require('node:os').tmpdir(), 'yanxi-bridge-receiver-'));
  const base = '.obsidian/plugins/paste-for-research-bridge';
  fs.mkdirSync(nodePath.join(fixtureRoot, base, 'inbox'), { recursive: true });
  bridge.manifest = { id: 'paste-for-research-bridge' };
  bridge.app.vault.configDir = '.obsidian';
  let failReceipt = true;
  bridge.saveData = async () => {};
  bridge.app.vault.adapter = {
    exists: async p => fs.existsSync(nodePath.join(fixtureRoot, p)),
    mkdir: async p => fs.mkdirSync(nodePath.join(fixtureRoot, p), { recursive: true }),
    list: async p => ({ files: fs.readdirSync(nodePath.join(fixtureRoot, p)).map(n => p + '/' + n) }),
    stat: async p => fs.statSync(nodePath.join(fixtureRoot, p)),
    read: async p => fs.readFileSync(nodePath.join(fixtureRoot, p), 'utf8'),
    write: async (p, text) => { if (failReceipt && p.includes('/receipts/')) { failReceipt = false; throw Error('simulated disk interruption'); } fs.writeFileSync(nodePath.join(fixtureRoot, p), text); },
    remove: async p => fs.unlinkSync(nodePath.join(fixtureRoot, p))
  };
  const queued = { ...request, id: '55555555-2222-3333-4444-555555555555' };
  const inbox = nodePath.join(fixtureRoot, base, 'inbox', queued.id + '.json');
  const ack = nodePath.join(fixtureRoot, base, 'receipts', queued.id + '.json');
  fs.writeFileSync(inbox, JSON.stringify(queued));
  await bridge.receive(true);
  check(fs.existsSync(inbox), 'acknowledgment interruption retains request');
  check(JSON.parse(fs.readFileSync(ack)).ok === false, 'failed receipt is explicit');
  check(bridge.settings.enabled === false, 'failure pauses automatic reception');
  const afterWrite = files.get(request.file);
  await bridge.receive(true);
  check(!fs.existsSync(inbox), 'acknowledged request payload removed');
  check(JSON.parse(fs.readFileSync(ack)).ok === true, 'saved receipt written after read-back');
  check(files.get(request.file) === afterWrite, 'retry after acknowledgment failure is idempotent');


  const noteSnapshot = new Map(files);
  const checksFolder = nodePath.join(fixtureRoot, base, 'checks');
  fs.mkdirSync(checksFolder, { recursive: true });
  bridge.manifest.version = '1.2.0'; bridge.settings.enabled = false;
  const probe = { version: 1, kind: 'connection-test', id: '77777777-2222-3333-4444-555555555555', token: 'paired', created: Date.now() / 1000 };
  const probePath = nodePath.join(checksFolder, probe.id + '.json');
  fs.writeFileSync(probePath, JSON.stringify(probe));
  await bridge.respondToConnectionTests();
  const probeAck = nodePath.join(fixtureRoot, base, 'check-receipts', probe.id + '.json');
  check(fs.existsSync(probeAck) && JSON.parse(fs.readFileSync(probeAck)).id === probe.id, 'paired connection probe gets a fresh response');
  check(JSON.parse(fs.readFileSync(probeAck)).bridgeVersion === '1.2.0', 'connection response reports receiver version');
  check(!fs.existsSync(probePath), 'answered probe request removed');
  check(bridge.settings.enabled === false && [...files].every(([p, v]) => noteSnapshot.get(p) === v) && files.size === noteSnapshot.size, 'connection succeeds with receiving off and never modifies a note');
  const foreign = { ...probe, id: '88888888-2222-3333-4444-555555555555', token: 'wrong' };
  fs.writeFileSync(nodePath.join(checksFolder, foreign.id + '.json'), JSON.stringify(foreign));
  await bridge.respondToConnectionTests();
  check(!fs.existsSync(nodePath.join(fixtureRoot, base, 'check-receipts', foreign.id + '.json')), 'foreign probe is never acknowledged');
  const expired = { ...probe, id: '99999999-2222-3333-4444-555555555555', created: Date.now() / 1000 - 300 };
  fs.writeFileSync(nodePath.join(checksFolder, expired.id + '.json'), JSON.stringify(expired));
  await bridge.respondToConnectionTests();
  check(!fs.existsSync(nodePath.join(fixtureRoot, base, 'check-receipts', expired.id + '.json')), 'stale probes cannot masquerade as a current connection');
  const automaticProbe = { ...probe, id: 'aaaaaaaa-2222-3333-4444-555555555555', receiveAutomatically: true };
  fs.writeFileSync(nodePath.join(checksFolder, automaticProbe.id + '.json'), JSON.stringify(automaticProbe));
  await bridge.respondToConnectionTests();
  check(bridge.settings.enabled === true, 'explicit app opt-in enables automatic receiving without a second settings screen');
  const automaticAck = JSON.parse(fs.readFileSync(nodePath.join(fixtureRoot, base, 'check-receipts', automaticProbe.id + '.json')));
  check(automaticAck.receiving === true, 'connection acknowledges that automatic receiving is actually ready');
  check([...files].every(([p, v]) => noteSnapshot.get(p) === v) && files.size === noteSnapshot.size, 'arming automatic receiving writes no test note');
  bridge.settings.enabled = false;
  const badAuto = { ...automaticProbe, id: 'bbbbbbbb-2222-3333-4444-555555555555', token: 'wrong' };
  fs.writeFileSync(nodePath.join(checksFolder, badAuto.id + '.json'), JSON.stringify(badAuto));
  await bridge.respondToConnectionTests();
  check(!bridge.settings.enabled, 'foreign request cannot enable automatic receiving');
  const early = { ...request, id: 'eeeeeeee-2222-3333-4444-555555555555', file: 'papers/ordered.md', content: 'EARLY CAPTURE', created: 100 };
  const late = { ...early, id: 'cccccccc-2222-3333-4444-555555555555', content: 'LATE CAPTURE', created: 101 };
  for (const entry of [late, early]) fs.writeFileSync(nodePath.join(fixtureRoot, base, 'inbox', entry.id + '.json'), JSON.stringify(entry));
  await bridge.receive(false);
  const orderedText = files.get('papers/ordered.md');
  check(orderedText.indexOf('EARLY CAPTURE') < orderedText.indexOf('LATE CAPTURE'), 'multiple queued excerpts append by capture time, never random UUID order');
  const chosen = { ...request, id: 'ffffeeee-2222-3333-4444-555555555555', file: 'papers/for-review.md' };
  const untouched = { ...chosen, id: 'ffeeeeee-2222-3333-4444-555555555555', file: 'papers/later.md' };
  const inboxPath = value => nodePath.join(fixtureRoot, base, 'inbox', value.id + '.json');
  for (const entry of [chosen, untouched]) fs.writeFileSync(inboxPath(entry), JSON.stringify(entry));
  await rejects(() => bridge.receiveForIntake(chosen.id, untouched.file), 'a path mismatch cannot receive another excerpt');
  check(fs.existsSync(inboxPath(chosen)) && fs.existsSync(inboxPath(untouched)), 'mismatched intake preserves both queued entries');
  await bridge.receiveForIntake(chosen.id, chosen.file);
  check(files.get(chosen.file).includes(chosen.content) && !fs.existsSync(inboxPath(chosen)), 'one-shot intake verifies the actual save before continuing');
  check(fs.existsSync(inboxPath(untouched)) && !files.has(untouched.file) && !bridge.settings.enabled, 'explicit intake leaves auto receive off and saves only the selected excerpt');
  await bridge.receiveForIntake(chosen.id, chosen.file);
  check(files.get(chosen.file).split(chosen.content).length === 2, 'opening the same accepted intake does not append again');
  const blocked = { ...request, id: '66666666-2222-3333-4444-555555555555' };
  const blockedFile = nodePath.join(fixtureRoot, base, 'inbox', blocked.id + '.json');
  fs.writeFileSync(blockedFile, JSON.stringify(blocked));
  bridge.settings.enabled = true;
  bridge.app.vault.adapter.write = async () => { throw Error('directory is read only'); };
  await bridge.receive(true);
  check(bridge.settings.enabled === false, 'unwritable error receipt still pauses reception');
  check(fs.existsSync(blockedFile), 'unwritable receipt retains request');
  bridge.settings.enabled = true;
  bridge.app.vault.adapter.list = async () => { throw Error('cloud folder unavailable'); };
  await bridge.receive(true);
  check(bridge.settings.enabled === false, 'unreadable inbox pauses without rejecting interval promise');
  check(fs.existsSync(blockedFile), 'unreadable inbox preserves pending payload');
  console.log(`Obsidian companion: ${checks} checks passed.`);
})().catch(e => { console.error(e); process.exit(1); });
