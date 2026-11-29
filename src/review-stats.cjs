// SPDX-License-Identifier: MPL-2.0
const { localDay } = require('./research-record.cjs');

const weeks = 12;
const qualityWindows = [7, 30];

function plusDays(date, offset) {
  const shifted = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  shifted.setDate(shifted.getDate() + offset);
  return shifted;
}

function heatLevel(count) {
  if (count === 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 7) return 3;
  return 4;
}

function retentionProjection(cards, state, now, curve) {
  const points = Array(8).fill(0);
  let count = 0;
  if (typeof curve !== 'function') return { count, points: [] };
  for (const card of cards) {
    const saved = state.cards[card.id];
    const memory = saved?.state;
    if (!memory || saved.suspended || saved.hash !== card.hash || !memory.lastReviewAt || memory.reps < 1 || !(memory.stability > 0)) continue;
    const elapsed = (+now - +new Date(memory.lastReviewAt)) / 86_400_000;
    if (!Number.isFinite(elapsed) || elapsed < 0) continue;
    const values = points.map((_, offset) => curve(memory, elapsed + offset));
    if (values.some(value => !Number.isFinite(value) || value < 0 || value > 1)) continue;
    values.forEach((value, index) => { points[index] += value; });
    count++;
  }
  return { count, points: count ? points.map(point => point / count) : [] };
}

function reviewStats(cards, state, now = new Date(), all = false, curve) {
  const included = all ? cards : cards.filter(card => card.version === 2);
  const byId = new Map(included.map(card => [card.id, card]));
  const today = localDay(now);
  const weekStart = -(now.getDay() + 6) % 7;
  const days = Array.from({ length: weeks * 7 }, (_, index) => {
    const date = plusDays(now, weekStart - (weeks - 1) * 7 + index);
    const key = localDay(date);
    return { date, key, future: key > today, count: 0 };
  });
  const visibleDays = new Map(days.filter(day => !day.future).map(day => [day.key, day]));
  const forecast = Array.from({ length: 7 }, (_, index) => {
    const date = plusDays(now, index);
    return { date, key: localDay(date), count: 0 };
  });
  const scheduledDays = new Map(forecast.map(day => [day.key, day]));
  const due = [];
  const changed = [];
  for (const card of included) {
    const saved = state.cards[card.id];
    if (saved?.suspended) continue;
    if (saved && saved.hash !== card.hash) { changed.push(card); continue; }
    const time = new Date(saved?.state.dueAt ?? card.created ?? now);
    if (!Number.isFinite(+time) || (!saved && +time > +now + 300_000)) continue;
    const scheduled = scheduledDays.get(time <= now ? today : localDay(time));
    if (scheduled) scheduled.count++;
    if (time <= now) due.push(card);
  }

  const recent = [];
  const weekLimit = localDay(plusDays(now, -6));
  const quality = qualityWindows.map(days => ({ days, from: localDay(plusDays(now, 1 - days)), recall: { yes: 0, total: 0 } }));
  let recentWeek = 0;
  for (const log of state.logs) {
    if (!log || ![1, 2, 3, 4].includes(log.review?.rating)) continue;
    const card = byId.get(log.cardID);
    if (log.cardVersion === 1 ? !all : log.cardVersion !== 2 && !(log.cardVersion == null && card)) continue;
    const date = new Date(log.created);
    if (!Number.isFinite(+date) || date > now) continue;
    const key = localDay(date);
    const day = visibleDays.get(key);
    if (day) {
      day.count++;
      recent.push({ key, date, card });
    }
    if (key >= weekLimit) recentWeek++;
    const version = log.cardVersion ?? card?.version;
    if (version !== 1 && !(version === 2 && log.selfRated === true)) continue;
    for (const window of quality) {
      if (key < window.from) continue;
      window.recall.total++;
      window.recall.yes += Number(log.review.rating !== 1);
    }
  }
  recent.sort((left, right) => right.date - left.date);
  return { today, days, forecast, due, changed, recent, recentWeek, weeks, quality, retention: retentionProjection(included, state, now, curve) };
}

module.exports = { reviewStats, heatLevel };
