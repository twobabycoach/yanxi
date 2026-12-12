// SPDX-License-Identifier: MPL-2.0
const { sourceMaterial, paragraphAt, markdownLines, sourcesInNote, uuid } = require('./research-record.cjs');
const { sha256: fingerprint, utf8Length } = require('./runtime.cjs');
const { webOrigin } = require('./review-pool.cjs');

const evidenceRoles = { support: '支持', limit: '限定条件', counter: '可能反例' };
const ignored = new Set(['研究', '结论', '本文', '我们', '可以', '能够', '是否', '说明', '表明', '这一', '这项', '一个', '以及', '对于', 'the', 'and', 'with', 'that', 'this']);
const contextLength = 72;

function terms(text) {
  const result = new Set();
  for (const match of text.normalize('NFKC').toLowerCase().matchAll(/\p{Script=Han}+|[a-z][a-z0-9-]+|\d+(?:\.\d+)?/gu)) {
    const word = match[0];
    if (/^\p{Script=Han}/u.test(word)) {
      const characters = [...word];
      for (let i = 0; i + 1 < characters.length; i++) {
        const pair = characters[i] + characters[i + 1];
        if (!ignored.has(pair)) result.add(pair);
      }
    } else if (!ignored.has(word)) result.add(word);
  }
  return result;
}

function captureTextSelection(editor, limit) {
  const text = editor.getValue();
  const from = editor.posToOffset(editor.getCursor('from'));
  const to = editor.posToOffset(editor.getCursor('to'));
  const raw = text.slice(from, to);
  const claim = raw.trim();
  if (!claim || claim.length > limit) return null;
  const start = from + raw.length - raw.trimStart().length;
  const end = start + claim.length;
  return { claim, start, end, digest: fingerprint(text),
    before: text.slice(Math.max(0, start - contextLength), start), after: text.slice(end, end + contextLength) };
}

function captureDraftSelection(editor) {
  const captured = captureTextSelection(editor, 2000);
  if (!captured) throw Error('请选中要找证据的那一句稿件。');
  return captured;
}

function locateDraftSelection(text, anchor, { requireContext = false } = {}) {
  const { claim, before, after } = anchor;
  if (text.slice(anchor.start, anchor.end) === claim && fingerprint(text) === anchor.digest)
    return { start: anchor.start, end: anchor.end };
  let best, count = 0, tied = false;
  for (let start = text.indexOf(claim); start >= 0; start = text.indexOf(claim, start + 1)) {
    const end = start + claim.length;
    const left = before && text.slice(Math.max(0, start - before.length), start) === before;
    const right = after && text.slice(end, end + after.length) === after;
    const context = Number(Boolean(left)) + Number(Boolean(right));
    count++;
    if (!best || context > best.context) { best = { start, end, context }; tied = false; }
    else if (context === best.context) tied = true;
  }
  return (count === 1 && !requireContext) || (best?.context > 0 && !tied) ? { start: best.start, end: best.end } : null;
}

const literalMarkdown = text => text.replace(/[\\\x60*_[\]<>~#]|%%|==/g, part => [...part].map(char => '\\' + char).join(''));
const oneLine = value => typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim() : '';
const folio = '(?:[IVXLCDMivxlcdm]+|[A-Za-z]*[-.]?[0-9]+[A-Za-z]?)';
const printedLocator = new RegExp('^(?:p\\. ' + folio + '|pp\\. ' + folio + '–' + folio + ')$');

function citationFor(key, locator) {
  if (typeof key !== 'string' || utf8Length(key) > 240 || !/[\p{L}\p{N}]/u.test(key)
      || !/^[\p{L}\p{N}\p{M}_:.#$%&+?<>~\/-]+$/u.test(key)) return '';
  const bare = /^[\p{L}\p{N}\p{M}_]+(?:[:.#$%&+?<>~\/-][\p{L}\p{N}\p{M}_]+)*$/u.test(key);
  return '[@' + (bare ? key : '{' + key + '}') + (printedLocator.test(locator) ? ', ' + locator : '') + ']';
}

function evidenceBlock(packet, expected) {
  if (packet?.version !== 1 || packet.id !== expected.evidence || packet.draft !== expected.draft
      || packet.item !== expected.item || packet.note !== expected.note || !expected.url
      || typeof packet.quote !== 'string' || !packet.quote.trim()) {
    throw Error('收到的证据与刚才核对的摘录不一致。请重新核对原页。');
  }
  const citation = citationFor(packet.citekey, packet.citationLocator)
    || citationFor(expected.savedCitekey, packet.citationLocator);
  const location = oneLine(packet.location);
  const clipboard = expected.kind === 'pfr';
  const origin = clipboard && webOrigin(expected.originURL);
  const app = clipboard ? oneLine(expected.clipboardApp) : '';
  const title = oneLine(packet.title);
  const captured = clipboard && Date.parse(expected.capturedAt);
  const source = [
    citation ? '' : literalMarkdown(title),
    app && app !== title ? literalMarkdown(app) : '',
    Number.isFinite(captured) ? new Date(captured).toLocaleString('zh-CN', { hour12: false }) : '',
    literalMarkdown(location),
    citation,
    origin ? '[原出处](<' + origin + '>)' : '',
    '[' + (clipboard ? '研贴摘录' : '漫读原文') + '](' + expected.url + ')'
  ].filter(Boolean).join(' · ');
  const quote = packet.quote.trim().split(/\r\n|\n|\r/).map(line => {
    const escaped = literalMarkdown(line)
      .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2')
      .replace(/^(\s*)([-+=])(?=\s|$|[-=])/, '$1\\$2');
    return escaped ? '> ' + escaped : '>';
  });
  return [...quote, '>', '> ' + source].join('\n');
}

const useMarker = /^ <!-- pfr-draft-use:([a-f0-9-]{36}) -->/i;
const followUpMarker = / <!-- pfr-follow-up:([a-f0-9-]{36}) -->/gi;
const recheckMarker = /^ {0,3}<!-- pfr-recheck:([a-f0-9-]{36}) -->[ \t]*$/i;
const useFooter = /^ {0,3}> [^\r\n]*\[漫读原文\]\(wanderread:\/\/read\?item=([a-f0-9-]{36})&note=([a-f0-9-]{36})\)(.*)$/i;
const clipboardFooter = /^ {0,3}> [^\r\n]*\[研贴摘录\]\(pfr:\/\/excerpt\?note=([a-f0-9-]{36})&vault=[^)\r\n]+\)(.*)$/i;
const archivedFooter = /^ {0,3}> [^\r\n]*\[研贴摘录\]\(obsidian:\/\/pfr-excerpt\?vault=[^&)]+&file=([^&)]+)&id=([a-f0-9-]{36})\)(.*)$/i;

function evidenceInsertion(text, range, block, useId, followUpId) {
  const paragraph = paragraphAt(text, range.start, range.end);
  if (!paragraph) return null;
  const offset = paragraph.end;
  const lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
  const addition = lineBreak + lineBreak + block.replace(/\n/g, lineBreak);
  const suffix = text.slice(offset);
  const followUp = uuid.test(followUpId) ? ' <!-- pfr-follow-up:' + followUpId.toLowerCase() + ' -->' : '';
  if (followUp) {
    const same = draftUsages(text, { details: true }).find(use => use.start === paragraph.start && use.block === block);
    if (same) return { offset: same.footerEnd, inserted: same.followUps?.includes(followUpId.toLowerCase()) ? '' : followUp };
  }
  if (suffix.startsWith(addition)) {
    const rest = suffix.slice(addition.length);
    const tail = rest.split(lineBreak, 1)[0];
    if (!tail.replace(useMarker, '').replace(followUpMarker, '').trim()) {
      return { offset: followUp ? offset + addition.length + tail.length : offset, inserted: followUp };
    }
  }
  const marker = uuid.test(useId) ? ' <!-- pfr-draft-use:' + useId + ' -->' : '';
  return { offset, inserted: addition + marker + followUp + (/^\r?\n[ \t]*\r?\n/.test(suffix) ? '' : lineBreak) };
}

function previewOf(text, limit) {
  const value = text.replace(/\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/g, (_, target, label) => label || target)
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .replace(/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/g, '').replace(/\s+/g, ' ').trim();
  return value.length > limit ? value.slice(0, limit - 1) + '…' : value;
}

function readDraftEvidence(text, { details = false } = {}) {
  const uses = [], rechecks = new Map();
  if (!text.includes('[漫读原文](') && !text.includes('[研贴摘录](') && !text.includes('pfr-recheck:')) return { uses, rechecks };
  const { lines } = markdownLines(text);
  const archived = sourcesInNote(text);
  const lastPart = new Map(), counts = new Map();
  const isQuote = line => line?.plain && /^ {0,3}>(?:[ \t]|$)/.test(line.text);
  const inArchive = line => archived.some(range => line.start >= range.start && line.end <= range.end);
  const precedingParagraph = index => {
    let prior = index - 1;
    while (prior >= 0 && !lines[prior].text.trim()) prior--;
    if (lastPart.has(prior)) return lastPart.get(prior);
    const before = lines[prior];
    return before?.plain ? paragraphAt(text, before.start, before.end, lines) : null;
  };
  let section = '', quoteStart = -1;
  for (const [index, line] of lines.entries()) {
    if (!isQuote(line)) {
      quoteStart = -1;
      const receipt = line.plain && recheckMarker.exec(line.text)?.[1];
      if (uuid.test(receipt) && !inArchive(line)) {
        const id = receipt.toLowerCase(), paragraph = precedingParagraph(index);
        rechecks.set(id, rechecks.has(id) ? null : { paragraph, start: line.start, end: line.next });
        lastPart.set(index, paragraph);
        continue;
      }
      const heading = line.plain && /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line.text);
      if (heading) section = previewOf(heading[1], 120);
      continue;
    }
    if (quoteStart < 0) quoteStart = index;
    const footer = useFooter.exec(line.text), clip = !footer && clipboardFooter.exec(line.text);
    const archive = !footer && !clip && archivedFooter.exec(line.text);
    const noteId = footer?.[2] || clip?.[1] || archive?.[2];
    if (!uuid.test(noteId) || (footer && !uuid.test(footer[1])) || inArchive(line)) continue;
    const tail = footer ? footer[3] : clip ? clip[2] : archive[3];
    const marker = useMarker.exec(tail);
    const paragraph = precedingParagraph(quoteStart);
    const excerpt = text.slice(lines[quoteStart].start, line.start).replace(/^ {0,3}> ?/gm, '').trim();
    if (!excerpt) continue;
    const target = paragraph ?? { start: lines[quoteStart].start, end: lines[index - 1].end, text: excerpt };
    lastPart.set(index, target);
    const item = footer ? footer[1].toLowerCase() : null, note = noteId.toLowerCase();
    const base = uuid.test(marker?.[1]) ? marker[1].toLowerCase()
      : fingerprint(JSON.stringify([item, note, target.text, excerpt])).slice(0, 32);
    const occurrence = (counts.get(base) || 0) + 1;
    counts.set(base, occurrence);
    const use = { item, note, id: base + ':' + occurrence, section, paragraph: previewOf(target.text, 152),
      start: target.start, end: target.end };
    if (tail.includes('pfr-follow-up:')) {
      use.followUps = [...tail.matchAll(followUpMarker)].map(match => match[1].toLowerCase()).filter(id => uuid.test(id));
    }
    if (details) {
      const source = line.text.replace(/^ {0,3}> /, '')
        .split(footer ? '[漫读原文](' : '[研贴摘录](', 1)[0];
      use.excerpt = excerpt.replace(/\\([!-/:-@\[-`{-~])/g, '$1');
      use.originURL = footer ? '' : webOrigin(/\[原出处\]\(<([^>]+)>\)/.exec(source)?.[1]);
      use.reference = source.replace(/\[原出处\]\(<[^>]+>\)/, '').replace(/(?: ·\s*)+$/, '').trim();
      use.block = text.slice(lines[quoteStart].start, line.end - tail.length).replace(/\r\n/g, '\n');
      use.footerEnd = line.end;
      use.quotationStart = lines[quoteStart].start;
      use.quotationEnd = line.next;
      use.withdrawable = !tail.replace(useMarker, '').replace(followUpMarker, '').trim();
      use.paragraphText = paragraph?.text;
      if (archive) {
        try { use.archivedPath = decodeURIComponent(archive[1]); } catch (_) { /* Invalid source hint. */ }
      }
    }
    uses.push(use);
    quoteStart = -1;
  }
  return { uses, rechecks };
}

function draftUsages(text, options) {
  return readDraftEvidence(text, options).uses;
}

function excerptText(entry) {
  if (entry.poolId) return entry.text.trim();
  const { text } = sourceMaterial(entry, entry.file);
  if (/^>/.test(text)) return text.replace(/^> ?/gm, '').trim();
  // Some older/custom templates write the selection as plain text.
  return text.split(/\r?\n/).filter(line => !/^\s*(?:#{1,6}\s|<!--|!\[|\[[^\]]+\]\((?:wanderread:|obsidian:)|\[@[^\]]+\]\s*$)/.test(line)).join('\n').trim();
}

function passageFor(text, weights) {
  if (text.length <= 1100) return text;
  let best = null;
  // Overlap windows so a conclusion and its immediately following qualification stay together.
  for (let start = 0; start < text.length; start += 800) {
    const end = Math.min(start + 1100, text.length);
    const window = text.slice(start, end);
    const first = start > 0 ? window.search(/[。！？；\n]/) : -1;
    const last = end < text.length ? Math.max(window.lastIndexOf('。'), window.lastIndexOf('；'), window.lastIndexOf('\n')) : -1;
    const passage = window.slice(first >= 0 && first < 100 ? first + 1 : 0, last >= 930 ? last + 1 : undefined).trim();
    let score = 0;
    for (const token of terms(passage)) score += weights.get(token) || 0;
    if (!best || score > best.score) best = { passage, score };
    if (end === text.length) break;
  }
  return best?.passage ?? '';
}

function rankExcerpts(entries, query, draft, limit = 12) {
  const wanted = terms(query);
  if (!wanted.size) return [];
  const distinct = new Set();
  const corpus = [];
  const frequency = new Map();
  for (const entry of entries) {
    if (entry.file.path === draft?.file?.path && entry.start <= draft.anchor.start && entry.end >= draft.anchor.end) continue;
    const key = [entry.kind, entry.item || '', entry.id].join('/').toLowerCase();
    if (distinct.has(key)) continue;
    const text = excerptText(entry);
    if (!text) continue;
    distinct.add(key);
    const title = entry.title || entry.file.basename || entry.file.path.split('/').at(-1).replace(/\.md$/, '');
    const bodyHits = [...terms(text)].filter(token => wanted.has(token));
    const titleHits = [...terms(title)].filter(token => wanted.has(token));
    if (!bodyHits.length && !titleHits.length) continue;
    const locator = entry.locator || entry.text.match(/PDF\s*第\s*\d+(?:\s*[–—-]\s*\d+)?\s*页(?:\s*·\s*版面\s*[\w–—-]+)?/)?.[0] || '';
    const hitTerms = new Set([...bodyHits, ...titleHits]);
    for (const token of hitTerms) frequency.set(token, (frequency.get(token) || 0) + 1);
    corpus.push({ key, entry, text, title, locator, bodyHits, titleHits });
  }
  const weights = new Map([...frequency].map(([token, count]) => [token, 1 + Math.log((distinct.size + 1) / (count + 1))]));
  const total = tokens => tokens.reduce((sum, token) => sum + weights.get(token), 0);
  corpus.sort((a, b) => (total(b.bodyHits) + 0.45 * total(b.titleHits)) - (total(a.bodyHits) + 0.45 * total(a.titleHits)));
  const selected = [], deferred = [], perDocument = new Map();
  for (const row of corpus) {
    const document = row.entry.item || row.entry.originURL || row.title;
    const count = perDocument.get(document) || 0;
    if (count >= 3) deferred.push(row);
    else {
      selected.push(row);
      perDocument.set(document, count + 1);
    }
    if (selected.length === limit) break;
  }
  return [...selected, ...deferred].slice(0, limit).map(({ key, entry, text, title, locator }) => ({
    key, entry, title, locator, passage: passageFor(text, weights)
  }));
}

function evidenceMatches(reply, candidates) {
  const raw = reply?.message?.content;
  if (typeof raw !== 'string' || reply.done_reason === 'length') throw Error('这次未得到完整的证据判断。');
  let result;
  try { result = JSON.parse(raw); } catch (_) { throw Error('这次未得到可用的证据判断。'); }
  if (!Array.isArray(result?.matches)) throw Error('这次未得到可用的证据判断。');
  const labels = new Map();
  for (const row of result.matches) {
    if (!Number.isInteger(row?.id) || !Object.hasOwn(evidenceRoles, row.role)) continue;
    const candidate = candidates[row.id - 1];
    if (!candidate || labels.has(candidate.key)) continue;
    const quote = typeof row.quote === 'string' ? row.quote.trim() : '';
    // Only an exact span from the submitted excerpt can be highlighted as a quotation.
    if (quote.length >= 6 && quote.length <= 450 && candidate.passage.includes(quote))
      labels.set(candidate.key, { role: row.role, quote });
  }
  return labels;
}

module.exports = { evidenceRoles, captureTextSelection, captureDraftSelection, locateDraftSelection, literalMarkdown, rankExcerpts, evidenceMatches,
  evidenceBlock, evidenceInsertion, draftUsages, readDraftEvidence, previewOf };
