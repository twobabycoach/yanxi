// SPDX-License-Identifier: MPL-2.0
const { randomUUID } = require('./runtime.cjs');
const { readDraftEvidence, previewOf } = require('./draft-evidence.cjs');
const { findDraft, followUpReady, localDay, markdownLines, uuid } = require('./research-record.cjs');

function pendingPosition(text, entry, lines, rechecks) {
  if (entry.recheck) return (rechecks ?? readDraftEvidence(text).rechecks).get(entry.id.toLowerCase())?.paragraph ?? null;
  return findDraft(text, entry.draft || (entry.claim ? { excerpt: entry.claim } : null), lines);
}

const completionKey = (id, item, note) => [id, item || '', note].map(value => value.toLowerCase()).join('/');

function appliedFollowUps(uses) {
  return new Set(uses.flatMap(use => (use.followUps || []).map(id => completionKey(id, use.item, use.note))));
}

function followUpApplied(completed, entry) {
  const source = entry.material?.source;
  return Boolean(source && completed.has(completionKey(entry.id, source.item, source.id)));
}

function followUpOutstanding(completed, rechecks, entry) {
  return (!entry.recheck || rechecks.has(entry.id.toLowerCase())) && !followUpApplied(completed, entry);
}

function draftOverview(text, path, pending, { uses, rechecks } = readDraftEvidence(text, { details: true })) {
  const groups = new Map();
  const groupFor = (start, paragraph, section = '') => {
    if (!groups.has(start)) groups.set(start, { start, paragraph, section, used: [], pending: [] });
    return groups.get(start);
  };
  for (const use of uses) {
    groupFor(use.start, use.paragraph, use.section).used.push(use);
  }
  const completed = appliedFollowUps(uses);
  const saved = pending.filter(entry => entry.file === path && !entry.dismissed && followUpOutstanding(completed, rechecks, entry));
  if (saved.length) {
    const { lines } = markdownLines(text);
    for (const entry of saved) {
      const range = pendingPosition(text, entry, lines, rechecks);
      groupFor(range?.start ?? null, range ? previewOf(range.text, 152) : '').pending.push(entry);
    }
  }
  return [...groups.values()].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));
}

function draftPriority(groups, scheduled, now = new Date()) {
  const today = localDay(now);
  const sources = new Map();
  const remember = (item, note) => {
    if (!item || !note) return;
    const key = item.toLowerCase();
    if (!sources.has(key)) sources.set(key, new Set());
    sources.get(key).add(note.toLowerCase());
  };
  const pending = [];
  for (const group of groups) {
    for (const use of group.used) remember(use.item, use.note);
    for (const entry of group.pending) {
      const source = entry.material?.source;
      if (group.start == null || !source) continue;
      remember(source.item, source.id);
      if (followUpReady(entry, true, today)) pending.push(entry);
    }
  }
  pending.sort((a, b) => (a.day || '').localeCompare(b.day || ''));
  const reading = scheduled.flatMap(row => {
    if (!row || !uuid.test(row.item) || !uuid.test(row.note) || typeof row.date !== 'number'
      || !Number.isFinite(row.date) || row.date * 1000 > +now) return [];
    const item = row.item.toLowerCase(), note = row.note.toLowerCase();
    const known = sources.get(item);
    if (!known || pending.some(entry => entry.material.source.item?.toLowerCase() === item
      && entry.material.source.id.toLowerCase() === note)) return [];
    return [{ ...row, item, note, exact: known.has(note) }];
  }).sort((a, b) => Number(b.exact) - Number(a.exact) || a.date - b.date);
  return { pending: pending.slice(0, reading.length ? 1 : 2), reading: reading.slice(0, pending.length ? 1 : 2) };
}

function withdrawEvidence(text, index, use, path, entries, source) {
  if (!use.withdrawable) throw Error('出处行后还有其他文字，请先在稿件里移到引文外。');
  const { uses, rechecks } = index;
  const remaining = appliedFollowUps(uses.filter(row => row !== use));
  const related = entries.filter(entry => {
    const origin = entry.material?.source;
    if (entry.file !== path || origin?.kind !== source.kind || origin.id.toLowerCase() !== use.note
        || (origin.item?.toLowerCase() || null) !== use.item || followUpApplied(remaining, entry)) return false;
    const id = entry.id.toLowerCase();
    if (rechecks.has(id) && rechecks.get(id)?.paragraph?.start !== use.start) return false;
    return use.followUps?.includes(id) || (!rechecks.has(id) && entry.recheck?.from === use.id && entry.recheck.block === use.block);
  });
  const claim = use.paragraphText?.replace(/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/, '').trim().slice(0, 2000) || '';
  const recheck = { from: use.id, block: use.block, reference: use.reference.slice(0, 2000), originURL: use.originURL };
  // The entry is visible only while its marker exists. That ties undo and redo to the editor change.
  const records = (related.length ? related : [{ id: randomUUID(), file: path, claim, question: '', when: 'manual' }])
    .map(entry => ({ ...entry, dismissed: undefined, recheck,
      material: { text: use.excerpt.slice(0, 3000), source: source.path === path ? entry.material?.source || source : source } }));
  const newline = text.slice(use.footerEnd, use.quotationEnd);
  const markers = records.filter(entry => !rechecks.has(entry.id.toLowerCase()))
    .map(entry => '<!-- pfr-recheck:' + entry.id.toLowerCase() + ' -->');
  const replacement = markers.length ? markers.join(newline || (text.includes('\r\n') ? '\r\n' : '\n')) + newline : '';
  return { records, replacement, from: use.quotationStart, to: use.quotationEnd };
}

module.exports = { draftOverview, draftPriority, pendingPosition, appliedFollowUps, followUpApplied, followUpOutstanding, withdrawEvidence };
