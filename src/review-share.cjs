// SPDX-License-Identifier: MPL-2.0
const { decisions, localDay, recallFrame, researchBasis } = require('./research-record.cjs');
const { clozeParts, poolPath, webOrigin } = require('./review-pool.cjs');

const cardKind = card => card.version === 2 ? '科研判断' : card.kind === 'cloze' ? '挖空卡' : recallFrame(card.frame)?.label || '短问答';

// Export readable text without expanding Obsidian embeds or loading remote images.
function shareText(text = '') {
  return text.replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, '')
    .replace(/!?\[\[([^\]\n]+)\]\]/g, (_, ref) => {
      const [target, alias] = ref.split('|');
      return alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : target.split(/[/#\\]/).filter(Boolean).at(-1) || '';
    })
    .replace(/!?\[([^\]\n]+)\]\((?:<[^>\n]+>|[^\s()]+(?:\([^()]*\)[^\s()]*)?)(?:\s+"[^"\n]*")?\)/g, '$1')
    .replace(/^ {0,3}(?:#{1,6}\s+|>\s?)/gm, '')
    .replace(/^[ \t]*(?:[-*+]\s+)(?=\S)/gm, '• ')
    .replace(/^(?:```|~~~)[\w-]*\s*$/gm, '')
    .replace(/(`+)([^`\n]+)\1|\*\*([^*\n]+)\*\*|__([^_\n]+)__|==([^=\n]+)==|(^|[^\p{L}\p{N}*\\])\*([^*\s][^*\n]*?)\*(?![\p{L}\p{N}*])/gu,
      (_, codeMark, code, bold, strong, highlight, prefix, italic) => code ?? bold ?? strong ?? highlight ?? (prefix + italic))
    .replace(/<br\s*\/?>/gi, '\n')
    .trim();
}

function shareContent(card) {
  if (card.version === 2) {
    const basis = researchBasis(card);
    const decision = decisions[card.answer.decision];
    return {
      prompt: decision ? '这句话该怎么写？' : '证据能支持到哪里？',
      question: shareText(card.claim),
      ...(decision && { decision }),
      answer: shareText(card.answer.reason),
      ...(basis && { basis: shareText(basis.text) })
    };
  }
  if (card.kind === 'cloze') {
    const parts = clozeParts(card.cloze);
    const blanks = parts.filter(part => typeof part !== 'string');
    return {
      cloze: true,
      question: shareText(parts.map(part => typeof part === 'string' ? part : part.mask).join('')),
      answer: blanks.map(part => (blanks.length > 1 ? part.mask + ' ' : '') + shareText(part.answer)).join('\n')
    };
  }
  return { question: shareText(card.question), answer: shareText(card.answer) };
}

const noteName = path => path?.split('/').at(-1)?.replace(/\.md$/i, '');
const inline = value => typeof value === 'string' ? value.replace(/[\r\n\t ]+/g, ' ').trim() : '';

function shareSource(entry, fallbackPath) {
  const name = entry?.title || entry?.clipboardApp;
  const file = entry?.file?.path || fallbackPath;
  const note = file && file !== poolPath ? noteName(file) : '';
  const locator = entry?.locator || entry?.text?.match(/^\s*(?:>\s*(?:\[!quote\]\s*)?)?(PDF\s*第\s*\d+(?:\s*[–—-]\s*\d+)?\s*页(?:\s*·\s*版面\s*[\w–—-]+)?)/m)?.[1];
  const citation = entry?.text?.match(/^\s*(?:>\s*)?(?:出处[：:]\s*)?\[@(?:\{([^}\n]+)\}|([^,\]\s;]+))(?=[,\]])/m);
  const key = inline(entry?.citekey || citation?.[1] || citation?.[2]).replace(/^@/, '');
  return [
    ['source', name ? '出处名称' : '笔记名称', inline(name || note)],
    ['locator', '页码或位置', locator ? inline(locator) + (entry?.locationUnverified ? '（待核）' : '') : ''],
    ['citekey', '引文键', key && '@' + key],
    ['url', '原文网址', webOrigin(entry?.originURL)]
  ].filter(([, , value]) => value);
}

async function shareSourceFields(ui, card) {
  // Cite a judgment's recorded basis or its only material, when unambiguous.
  const research = card.version === 2;
  const entry = !research && card.poolId && ui.engine.data.pool?.[card.poolId];
  if (entry && !entry.discarded && !entry.trashedAt) return shareSource(entry);
  const reference = research ? researchBasis(card)?.source : card.origin
    || (card.excerptID && { kind: 'pfr', id: card.excerptID, path: card.file });
  const known = reference && ui.engine.data.pool?.[reference.id];
  if (known && !known.discarded && !known.trashedAt && reference.kind === known.kind && reference.item === known.item)
    return shareSource(known);
  const resolved = reference && (await ui.sources.resolve(reference)).entry;
  return shareSource(resolved, research ? null : card.file);
}

function shareCardFields(card, saved) {
  const date = new Date(card.created ?? NaN);
  return [
    ['kind', '题型', cardKind(card)],
    ['created', '制卡日期', Number.isFinite(+date) ? localDay(date) : ''],
    ['reviews', '作答次数', Number.isInteger(saved?.state?.reps) && saved.state.reps >= 0
      ? '已作答 ' + saved.state.reps + ' 次' : '']
  ].filter(([, , value]) => value);
}

function shareFooter(fields, selected) {
  const picked = Object.fromEntries(fields.filter(([key]) => selected.has(key)).map(([key, , value]) => [key, value]));
  return {
    source: picked.source,
    locator: picked.locator,
    citekey: picked.citekey,
    url: picked.url,
    cardInfo: [picked.kind, picked.created && '制于 ' + picked.created, picked.reviews].filter(Boolean).join(' · ')
  };
}


module.exports = { cardKind, shareText, shareContent, shareSource, shareSourceFields, shareCardFields, shareFooter };
