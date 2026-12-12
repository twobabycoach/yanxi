// SPDX-License-Identifier: MPL-2.0
const { sourceLabels, localDay, uuid } = require('./research-record.cjs');
const { webDocument } = require('./review-pool.cjs');

const studyKind = card => card.version === 2 ? 'research' : card.kind === 'cloze' ? 'cloze' : 'recall';
const nameOf = path => path.split('/').at(-1).replace(/\.md$/, '');

function studyRows(cards, pool) {
  const entries = new Map(pool.map(entry => [entry.id, entry]));
  const byItem = new Map();
  for (const entry of pool) {
    if (!entry.item || !entry.citekey) continue;
    if (!byItem.has(entry.item)) byItem.set(entry.item, new Set());
    byItem.get(entry.item).add(entry.citekey);
  }
  const itemKey = item => {
    const aliases = byItem.get(item);
    return aliases?.size === 1 ? 'cite/' + [...aliases][0] : 'wanderread/' + item;
  };
  return cards.map(card => {
    const source = card.origin || (card.excerptID ? { kind: 'pfr', id: card.excerptID } : null)
      || card.materials?.find(material => material.source?.path === card.file)?.source;
    const match = source && entries.get(source.id);
    const linked = match && match.kind === source.kind && match.item === source.item ? match : null;
    const entry = entries.get(card.poolId) || linked;
    const item = entry?.item || source?.item;
    const web = webDocument(entry?.originURL);
    const documentKey = entry?.note ? 'note/' + entry.note.path : item ? itemKey(item)
      : entry?.citekey ? 'cite/' + entry.citekey
        : entry?.pdfPath ? 'pdf/' + entry.pdfPath
          : web ? 'web/' + web : entry ? 'pool/' + entry.id : 'note/' + card.file;
    const documentTitle = entry?.title || nameOf(card.file);
    const provider = sourceLabels[entry?.kind || source?.kind] || 'Obsidian 笔记';
    const locatable = entry?.id || source?.id;
    return { card, documentKey, documentTitle, provider, family: locatable || card.groupId || card.id, kind: studyKind(card) };
  });
}

function scopeRows(rows, scope) {
  const ids = scope.ids && new Set(scope.ids);
  return rows.filter(row => (!ids || ids.has(row.card.id))
    && (!scope.documentKey || row.documentKey === scope.documentKey)
    && (!scope.provider || row.provider === scope.provider));
}

function dueTime(card, state, now) {
  const saved = state[card.id];
  if (saved?.suspended) return Infinity;
  const value = +(new Date(saved?.state.dueAt ?? card.created ?? now));
  return Number.isFinite(value) ? value : Infinity;
}

function dueRows(rows, state, now = new Date(), random = Math.random) {
  return rows.map(row => ({ row, due: dueTime(row.card, state, now), tie: random() }))
    .filter(item => item.due <= +now)
    .map(item => ({ ...item, day: localDay(new Date(item.due)) }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.tie - b.tie)
    .map(item => item.row);
}

function pickInterleaved(rows, previous) {
  if (!previous) return rows[0];
  const differentGroup = rows.filter(row => row.family !== previous.family);
  const alternatives = differentGroup.length ? differentGroup : rows;
  const differentSource = alternatives.filter(row => row.documentKey !== previous.documentKey);
  const candidates = differentSource.length ? differentSource : alternatives;
  return candidates.find(row => row.kind !== previous.kind) || candidates[0];
}

function reviewTopics(value) {
  if (!Array.isArray(value)) return [];
  const found = new Set();
  return value.flatMap(topic => {
    if (!uuid.test(topic?.id || '') || found.has(topic.id) || typeof topic.name !== 'string' || !topic.name.trim()
      || topic.name.length > 80 || !Array.isArray(topic.ids)) return [];
    const ids = [...new Set(topic.ids.filter(id => typeof id === 'string' && uuid.test(id)))];
    if (!ids.length) return [];
    found.add(topic.id);
    return [{ id: topic.id, name: topic.name.trim(), ids }];
  });
}

module.exports = { studyRows, scopeRows, dueTime, dueRows, pickInterleaved, reviewTopics };
