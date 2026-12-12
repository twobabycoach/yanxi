// SPDX-License-Identifier: MPL-2.0
const { sha256, randomUUID } = require('./runtime.cjs');

const UUID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const uuid = new RegExp('^' + UUID + '$', 'i');
const blockId = /^[a-zA-Z0-9-]{1,100}$/;
const decisions = { keep: '保留原句', narrow: '写得更窄' };
const recallFrames = {
  analysis: { label: '理论分析框架', question: '遇到这类现象，我会从哪几个维度看？它们怎样关联？', answer: '用自己的话列出分析维度、它们的关系和适用条件。', transfer: '换一个现象，这套框架最先帮你看见什么？' },
  outline: { label: '论文大纲', question: '围绕这个研究问题，文章先解决什么，后面的各节怎么接？', answer: '写下文章的推进顺序，以及为什么要这样安排。', transfer: '换一个研究对象，哪一步需要换个顺序？' },
  paragraph: { label: '功能段与句式', question: '碰到同样的写作任务，这一段要完成什么，每句各做什么？', answer: '写出段落的任务和句子的分工。可以用自己的题目试写一句。', transfer: '换成你手里的题目，用这个段落写一句试试。' },
  argument: { label: '观点论证', question: '我会怎样用证据把这个观点立起来？推理在哪个条件下成立？', answer: '写出观点、证据、两者之间的推理和结论边界。', transfer: '换一条证据，原来的推理还能成立吗？' },
  contrast: { label: '概念辨析', question: '什么情况下该用 A，什么情况下该用 B？', answer: '写出能区分两者的关键标准，再用自己的话举一个容易混淆的例子。', transfer: '找一个边界案例。哪条信息能帮你判定它属于哪一边？' }
};
const recallFrame = key => Object.hasOwn(recallFrames, key) ? recallFrames[key] : undefined;
const sourceLabels = { wanderread: '漫读', pfr: '研贴', mobile: '手机', obsidian: 'Obsidian 笔记' };
const reviewScopes = { priority: '当前笔记优先', note: '仅当前笔记', all: '全部到期' };
const reviewLengths = {
  one: { label: '只做一条', minutes: 2, count: 1 },
  short: { label: '2 分钟 · 最多 3 道', minutes: 2, count: 3 },
  medium: { label: '5 分钟 · 最多 6 道', minutes: 5, count: 6 },
  long: { label: '10 分钟 · 最多 10 道', minutes: 10, count: 10 }
};
const reviewPrompts = { materials: '直接看材料', claim: '先看原句' };
const followUpTimes = { note: '下次在这篇笔记里复习', date: '选个回看日期', manual: '有空再看' };

function researchOptions(value) {
  const scope = typeof value?.scope === 'string' && Object.hasOwn(reviewScopes, value.scope) ? value.scope : 'priority';
  const length = typeof value?.length === 'string' && Object.hasOwn(reviewLengths, value.length) ? value.length : 'short';
  const prompt = value?.prompt === 'claim' ? 'claim' : 'materials';
  return { scope, length, prompt };
}

function markdownLines(text) {
  const lines = [];
  let fence = null;
  let frontmatter = false;
  let managed = false;
  let comment = false;
  for (const match of text.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/g)) {
    if (!match[0]) continue;
    const line = match[1], start = match.index, end = start + line.length;
    const trimmed = line.trim();
    if (start === 0 && trimmed === '---') {
      frontmatter = true;
      continue;
    }
    const boundary = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let plain = !frontmatter && !fence && !managed && !comment && !boundary;
    let reviewEnd = false;
    let commentStart = false;
    if (frontmatter) {
      if (trimmed === '---' || trimmed === '...') frontmatter = false;
    } else if (comment) {
      if (trimmed.includes('-->')) comment = false;
    } else if (fence) {
      if (boundary && boundary[1][0] === fence.token[0] && boundary[1].length >= fence.token.length && !boundary[2].trim()) {
        reviewEnd = fence.review;
        fence = null;
      }
    } else if (boundary) {
      fence = { token: boundary[1], review: boundary[2].trim() === 'pfr-card' };
    } else if (trimmed.startsWith('<!--') && !trimmed.includes('-->')) {
      comment = true;
      commentStart = !managed;
      plain = false;
    } else if (trimmed === '%%zt-managed%%' || trimmed === '%%/zt-managed%%') {
      managed = trimmed === '%%zt-managed%%';
      plain = false;
    }
    lines.push({ text: line, start, end, next: start + match[0].length, plain, reviewEnd, commentStart });
  }
  return { lines, writable: !fence && !frontmatter && !managed && !comment };
}

const pfrStart = new RegExp('^<!-- pfr:(' + UUID + '):start -->$');
const pfrEnd = new RegExp('^<!-- pfr:(' + UUID + '):end -->$');
const wanderDocument = new RegExp('^<!-- wanderread-document:(' + UUID + ') -->$');
const wanderNote = new RegExp('^<!-- wanderread-note:(' + UUID + ') -->$');

function sourcesInNote(text) {
  if (!text.includes('<!-- pfr:') && !text.includes('<!-- wanderread-document:')) return [];
  const sources = [];
  const { lines } = markdownLines(text);
  let pfr = null;
  let wander = null;
  for (const line of lines) {
    if (!line.plain) {
      if (wander && !pfr && line.reviewEnd) wander.start = line.next;
      continue;
    }
    const start = pfrStart.exec(line.text);
    const end = pfrEnd.exec(line.text);
    if (start) {
      pfr = { kind: 'pfr', id: start[1], start: line.start, content: line.next };
    } else if (end && pfr?.id === end[1]) {
      sources.push({ kind: pfr.kind, id: pfr.id, start: pfr.start, end: line.end, text: text.slice(pfr.content, line.start).trim() });
      if (wander) wander.start = line.next;
      pfr = null;
    }
    if (pfr || start || end) continue;
    const document = wanderDocument.exec(line.text);
    const note = wanderNote.exec(line.text);
    if (document) {
      wander = { document: document[1], start: line.next };
    } else if (wander && note) {
      sources.push({ kind: 'wanderread', id: note[1], item: wander.document, start: wander.start, end: line.end,
        text: text.slice(wander.start, line.start).trim() });
      wander.start = line.next;
    }
  }
  return sources;
}

function sourceMaterial(source, file, selection = '') {
  const quote = /(?:^|\n)((?:>[^\n]*(?:\n|$))+)/.exec(source.text);
  return {
    text: selection.trim() || (quote && quote[1].trim()) || source.text,
    source: { kind: source.kind, id: source.id, path: file.path, ...(source.item ? { item: source.item } : {}),
      ...(source.poolId ? { poolId: source.poolId } : {}) }
  };
}

const meaningful = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const hintLimit = 120;
const studyHint = value => meaningful(value, hintLimit) && !/[\r\n\u2028\u2029]/.test(value) ? value.trim() : '';
const validSource = source => typeof source?.kind === 'string' && Object.hasOwn(sourceLabels, source.kind)
  && uuid.test(source.id || '') && meaningful(source.path, 500)
  && (source.poolId == null || source.poolId === source.id)
  && (source.kind !== 'wanderread' || uuid.test(source.item || ''));
const validDraft = draft => meaningful(draft?.excerpt, 2000) && (draft.block == null || blockId.test(draft.block));

function localDay(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value;
}

function validFollowUp(entry) {
  const hasMaterial = meaningful(entry?.material?.text, 3000) && validSource(entry?.material?.source);
  return typeof entry?.id === 'string' && uuid.test(entry.id) && meaningful(entry.file, 500) && entry.file.endsWith('.md')
    && typeof entry.claim === 'string' && entry.claim.length <= 2000
    && typeof entry.question === 'string' && entry.question.length <= 1500
    && (entry.linked === true || hasMaterial || meaningful(entry.question, 1500))
    && (entry.linked == null || entry.linked === true) && Object.hasOwn(followUpTimes, entry.when)
    && (entry.dismissed == null || entry.dismissed === true)
    && (entry.recheck == null || (hasMaterial && meaningful(entry.recheck.block, 512_000)
      && meaningful(entry.recheck.from, 64) && typeof entry.recheck.reference === 'string' && entry.recheck.reference.length <= 2000
      && typeof entry.recheck.originURL === 'string' && entry.recheck.originURL.length <= 2048))
    && (entry.when === 'date' ? validDay(entry.day) : entry.day == null)
    && (entry.draft == null || validDraft(entry.draft))
    && (entry.poolId == null || uuid.test(entry.poolId))
    && (entry.material == null || hasMaterial);
}

function followUpReady(entry, related, today = localDay()) {
  if (entry.when === 'note') return Boolean(related);
  return entry.when === 'date' && entry.day <= today;
}

function validResearch(card) {
  if (card?.version !== 2 || !uuid.test(card.id || '') || !meaningful(card.created, 50) || !Number.isFinite(Date.parse(card.created))
    || !meaningful(card.claim, 2000) || !Array.isArray(card.materials) || card.materials.length < 1 || card.materials.length > 3) return false;
  if (card.materials.some(material => !meaningful(material?.text, 3000)
    || (material.source && !validSource(material.source)))) return false;
  if (new Set(card.materials.map(material => material.text.trim())).size !== card.materials.length) return false;
  const answer = card.answer;
  if (!answer || !meaningful(answer.reason, 3000)
    || (answer.followUp != null && !meaningful(answer.followUp, 1500))) return false;
  if ((Object.hasOwn(answer, 'material') || Object.hasOwn(answer, 'decision')) && (card.materials.length < 2
    || !Number.isInteger(answer.material) || answer.material < 0 || answer.material >= card.materials.length
    || !Object.hasOwn(decisions, answer.decision))) return false;
  return card.draft == null || validDraft(card.draft);
}

function researchHash(card) {
  return sha256(JSON.stringify([card.claim, card.materials.map(material => material.text),
    card.answer.material, card.answer.decision, card.answer.reason]));
}

function researchBlock(card) {
  if (!validResearch(card)) throw Error('请留下要判断的问题、一到三条不同材料，以及你自己的判断和理由。');
  return '```pfr-card\n' + JSON.stringify(card, null, 2) + '\n```';
}

function paragraphAt(text, from, to = from, lines = markdownLines(text).lines) {
  const suitable = line => line?.plain && line.text.trim()
    && !/^\s*(?:[>#|]|(?:[-+*]|\d+[.)])\s|<!--|%%|\[\^|\^{1}|[-=:]{3,}\s*$)|^ {4}|^\t/.test(line.text);
  let start = lines.findIndex(line => from >= line.start && from <= line.end);
  if (start < 0 || !suitable(lines[start])) return null;
  let end = start;
  while (start > 0 && suitable(lines[start - 1])) start--;
  while (suitable(lines[end + 1])) end++;
  if (to > lines[end].end) return null;
  const last = lines[end];
  const anchor = /(?:^|[ \t])\^([a-zA-Z0-9-]{1,100})[ \t]*$/.exec(last.text);
  return { start: lines[start].start, end: last.end, block: anchor?.[1], text: text.slice(lines[start].start, last.end) };
}

function draftCapture(text, from, to, selection) {
  const paragraph = paragraphAt(text, from, to);
  const excerpt = (selection || paragraph?.text.replace(/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/, '') || '').trim();
  if (!excerpt) return null;
  const block = paragraph ? paragraph.block || 'pfr-' + randomUUID() : null;
  return { paragraph, excerpt, block };
}

function anchorDraft(text, captured) {
  if (!captured?.paragraph) return text;
  const { paragraph, block } = captured;
  const current = paragraphAt(text, paragraph.start, paragraph.end);
  const inPlace = current?.start === paragraph.start && current.end === paragraph.end && current.text === paragraph.text;
  const target = inPlace ? current : findDraft(text, { block: paragraph.block, excerpt: paragraph.text });
  if (target?.text !== paragraph.text) throw Error('暂时无法定位原来的稿件段落。可先暂存草稿，回到笔记核对。');
  if (paragraph.block) return text;
  return text.slice(0, target.end) + ' ^' + block + text.slice(target.end);
}

function findDraft(text, draft, lines = markdownLines(text).lines) {
  if (!draft) return null;
  if (draft.block && blockId.test(draft.block)) {
    const anchors = lines.filter(line => line.plain && line.text.trimEnd().endsWith(' ^' + draft.block));
    if (anchors.length !== 1) return null;
    return paragraphAt(text, anchors[0].start);
  }
  if (!draft.excerpt) return null;
  const hits = [];
  let offset = text.indexOf(draft.excerpt);
  while (offset >= 0 && hits.length < 2) {
    const paragraph = paragraphAt(text, offset, offset + draft.excerpt.length);
    if (paragraph) hits.push(paragraph);
    offset = text.indexOf(draft.excerpt, offset + draft.excerpt.length);
  }
  return hits.length === 1 ? hits[0] : null;
}

function draftAnnotation(text, id) {
  if (!uuid.test(id)) return null;
  const marker = '<!-- pfr-check:' + id;
  const pattern = new RegExp('^(?:' + marker + ')\\r?\\n待核：([\\s\\S]*?)\\r?\\n-->[ \\t]*$', 'gm');
  const starts = new Set(markdownLines(text).lines.filter(line => line.commentStart).map(line => line.start));
  const results = [...text.matchAll(pattern)].filter(match => starts.has(match.index));
  if (results.length > 1) throw Error('稿件里有多份同一练习的批注，请先核对。');
  const match = results[0];
  return match ? { start: match.index, end: match.index + match[0].length, note: match[1].replace(/\r\n/g, '\n') } : null;
}

function annotateDraft(text, card, note, previous = null) {
  if (!meaningful(note, 1500) || note.includes('-->')) throw Error('请写一句核查问题，最多 1500 字。批注中请移除 HTML 注释结束符。');
  const paragraph = findDraft(text, card.draft);
  if (!paragraph) throw Error('原稿段落已移位或无法唯一定位。请先回到稿件核对。');
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const marker = '<!-- pfr-check:' + card.id;
  const stored = draftAnnotation(text, card.id);
  if ((stored?.note ?? null) !== previous) throw Error('原稿中的核查批注刚有改动，请重新打开。');
  const comment = [marker, '待核：' + note.trim().replace(/\r?\n/g, nl), '-->'].join(nl);
  if (stored) return text.slice(0, stored.start) + comment + text.slice(stored.end);
  return text.slice(0, paragraph.end) + nl + nl + comment + nl + text.slice(paragraph.end);
}

function researchBasis(card) {
  return card.materials[card.answer.material] || (card.materials.length === 1 ? card.materials[0] : undefined);
}

module.exports = { uuid, decisions, recallFrames, recallFrame, researchBasis, sourceLabels, reviewScopes, reviewLengths, reviewPrompts, researchOptions, studyHint, hintLimit,
  followUpTimes, localDay, validFollowUp, followUpReady,
  markdownLines, sourcesInNote, sourceMaterial, validSource, validResearch,
  researchHash, researchBlock, paragraphAt, draftCapture, anchorDraft, findDraft, draftAnnotation, annotateDraft };
