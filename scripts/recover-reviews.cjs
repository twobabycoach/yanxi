// SPDX-License-Identifier: MPL-2.0
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const usage = `用法
  node scripts/recover-reviews.cjs --base <共同快照>
    --device <设备名> <快照> --device <设备名> <快照> [...]
    [--base-notes <共同笔记副本目录> --device-notes <设备名> <笔记副本目录> ...]
    [--offset-ms <设备名> <毫秒>] [--clock-tolerance-ms <毫秒>]
    [--out <新文件>]

默认在标准输出显示诊断和合并预览。--out 仅在没有阻断项时写入独立副本。`;

class RecoveryCliError extends Error {}

function integer(value, flag, minimum = Number.MIN_SAFE_INTEGER) {
  const number = Number(value);
  if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) {
    throw new RecoveryCliError(flag + ' 需要有效的整数毫秒值。');
  }
  return number;
}

function parseArgs(args) {
  const devices = new Map();
  const deviceNotes = new Map();
  const offsets = new Map();
  let base, baseNotes, out, clockToleranceMs;
  const one = flag => {
    const value = args.shift();
    if (!value || value.startsWith('--')) throw new RecoveryCliError(flag + ' 缺少参数。');
    return value;
  };

  while (args.length) {
    const flag = args.shift();
    switch (flag) {
      case '--base':
        if (base !== undefined) throw new RecoveryCliError('--base 只能指定一次。');
        base = one(flag);
        break;
      case '--base-notes':
        if (baseNotes !== undefined) throw new RecoveryCliError('--base-notes 只能指定一次。');
        baseNotes = one(flag);
        break;
      case '--device': {
        const label = one(flag);
        if (devices.has(label)) throw new RecoveryCliError('设备名重复 ' + JSON.stringify(label));
        devices.set(label, one(flag));
        break;
      }
      case '--device-notes': {
        const label = one(flag);
        if (deviceNotes.has(label)) throw new RecoveryCliError('同一设备只能指定一份笔记副本。');
        deviceNotes.set(label, one(flag));
        break;
      }
      case '--offset-ms': {
        const label = one(flag);
        if (offsets.has(label)) throw new RecoveryCliError('同一设备只能指定一次时钟偏差。');
        offsets.set(label, integer(one(flag), flag));
        break;
      }
      case '--clock-tolerance-ms':
        if (clockToleranceMs !== undefined) throw new RecoveryCliError('--clock-tolerance-ms 只能指定一次。');
        clockToleranceMs = integer(one(flag), flag, 0);
        break;
      case '--out':
        if (out !== undefined) throw new RecoveryCliError('--out 只能指定一次。');
        out = one(flag);
        break;
      default:
        throw new RecoveryCliError('有未知参数。请使用 --help 查看用法。');
    }
  }

  if (!base || devices.size < 2) throw new RecoveryCliError('需要一份共同快照和至少两台设备的快照。');
  for (const label of offsets.keys()) {
    if (!devices.has(label)) throw new RecoveryCliError('时钟偏差使用了未指定的设备名 ' + JSON.stringify(label));
  }
  if ((baseNotes || deviceNotes.size) &&
      (!baseNotes || deviceNotes.size !== devices.size || [...devices.keys()].some(label => !deviceNotes.has(label)))) {
    throw new RecoveryCliError('请同时指定共同快照和每台设备的完整笔记副本目录。');
  }
  return { base, baseNotes, devices, deviceNotes, offsets, out, clockToleranceMs };
}

async function readText(file, label, followLink = true) {
  let handle;
  try {
    const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants;
    handle = await fs.open(file, O_RDONLY | O_NONBLOCK | (followLink ? 0 : O_NOFOLLOW));
    if (!(await handle.stat()).isFile()) throw new Error();
    return await handle.readFile('utf8');
  } catch (error) {
    const detail = error.code ? '（' + error.code + '）' : '（需要普通文件）';
    throw new RecoveryCliError('无法读取' + label + detail + '。');
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

async function readNoteCards(root, label) {
  if (!root) return undefined;
  const { parseCards } = require('../src/review-engine.cjs');
  const cards = [];
  async function visit(relative) {
    const directory = path.join(root, relative);
    if (!(await fs.lstat(directory)).isDirectory()) throw new Error();
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const file = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        await visit(file);
      } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.md') {
        const note = await readText(path.join(root, file), label + '中的 Markdown', false);
        for (const { id, hash, file: sourceFile, start, end, ...content } of parseCards(note, file)) {
          const canonical = JSON.stringify(content, (_, value) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
            return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
          });
          const contentHash = createHash('sha256').update(canonical).digest('hex');
          cards.push({ id, hash, contentHash, file: sourceFile });
        }
      }
    }
  }
  try {
    await visit('');
  } catch (error) {
    if (error instanceof RecoveryCliError) throw error;
    const detail = error.code ? '（' + error.code + '）' : '（需要普通目录）';
    throw new RecoveryCliError('无法读取' + label + detail + '。');
  }
  return cards;
}

function protectedOutput(destination) {
  const parts = destination.toLowerCase().split(path.sep);
  const name = parts.pop().trimEnd();
  return /^review-state\.json(?:\.|$)/.test(name)
    || parts.some(part => part === 'plugins' || part === 'paste-for-research-bridge');
}

async function writeRecovery(file, recovery) {
  const requested = path.resolve(file);
  const protectedPath = new RecoveryCliError('请选择插件目录之外的新文件名，例如 yanxi-recovered.json。');
  if (protectedOutput(requested)) throw protectedPath;
  let parent;
  try {
    parent = await fs.realpath(path.dirname(requested));
  } catch (error) {
    throw new RecoveryCliError('恢复文件的目标目录不可访问（' + (error.code || '未知错误') + '）。');
  }
  const destination = path.join(parent, path.basename(requested));
  if (protectedOutput(destination)) throw protectedPath;

  // Publish a complete file atomically. link refuses an existing destination,
  // including symlinks and a second process that published first.
  let staging, stagedFile;
  try {
    staging = await fs.mkdtemp(path.join(parent, '.yanxi-recovery-'));
    stagedFile = path.join(staging, 'recovery.json');
    await fs.writeFile(stagedFile, JSON.stringify(recovery, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.link(stagedFile, destination);
  } catch (error) {
    if (error.code === 'EEXIST') throw new RecoveryCliError('恢复目标已存在。请指定一个新文件名。');
    throw new RecoveryCliError('无法发布独立恢复文件（' + (error.code || '未知错误') + '）。');
  } finally {
    if (stagedFile) await fs.unlink(stagedFile).catch(() => {});
    if (staging) await fs.rmdir(staging).catch(() => {});
  }
}

async function main(args) {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(usage + '\n');
    return;
  }

  const { base, baseNotes, devices, deviceNotes, offsets, out, clockToleranceMs } = parseArgs(args);
  const [baseSnapshot, baseNoteCards, ...deviceSnapshots] = await Promise.all([
    readText(base, '共同快照'),
    readNoteCards(baseNotes, '共同笔记副本'),
    ...Array.from(devices, async ([label, file]) => {
      const device = '设备 ' + JSON.stringify(label) + ' 的';
      const [snapshot, noteCards] = await Promise.all([
        readText(file, device + '快照'),
        readNoteCards(deviceNotes.get(label), device + '笔记副本'),
      ]);
      return { label, snapshot, noteCards, clockOffsetMs: offsets.get(label) };
    }),
  ]);
  const { previewRecovery } = require('../src/review-recovery.cjs');
  const { report, recovery } = await previewRecovery({
    base: baseSnapshot, baseNoteCards, devices: deviceSnapshots, clockToleranceMs,
  });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (recovery === null) {
    process.exitCode = 2;
    return;
  }
  if (out) await writeRecovery(out, recovery);
}

main(process.argv.slice(2)).catch(error => {
  const message = error instanceof RecoveryCliError ? error.message : '冲突诊断无法完成。';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
