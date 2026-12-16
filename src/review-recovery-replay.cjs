// SPDX-License-Identifier: MPL-2.0
const { isDeepStrictEqual } = require('node:util');
const { MODEL, Rating, recallGrades } = require('./review-engine.cjs');

const validGrades = new Set([Rating.Again, Rating.Hard, Rating.Good, Rating.Easy]);
const asJSON = value => JSON.parse(JSON.stringify(value));

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function eventTime(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) {
    fail('schedule-chain', '复习记录里的时间无效。');
  }
  return time;
}

function applyGrade(engine, state, log, time) {
  const card = { ...state, dueAt: new Date(state.dueAt) };
  if (card.lastReviewAt != null) card.lastReviewAt = new Date(card.lastReviewAt);
  try {
    return asJSON(engine.scheduler.review({ card, grade: log.review.rating, now: new Date(time) }));
  } catch (_) {
    fail('schedule-chain', '无法用当前 FSRS 排程重放这条记录。');
  }
}

function verifyBranch({ cardId, baseCard, branch, engine }) {
  const { state: baseState, revision: baseRevision, ...baseFields } = baseCard;
  if (!branch.card) fail('card-lineage', '此卡片在某台设备的快照中缺失。');
  const { state, revision, ...fields } = branch.card;
  if (fields.suspended || !isDeepStrictEqual(fields, baseFields)
      || revision !== baseRevision + branch.events.length || !branch.events.length) {
    fail('card-lineage', '设备间的卡片内容、位置、暂停状态或版本记录不一致。');
  }

  let before = baseState;
  for (const log of branch.events) {
    if (log.kind !== undefined || log.cardID !== cardId || log.hash !== baseCard.hash) {
      fail('card-lineage', '复习期间有卡片修改或编号不一致。');
    }
    const grade = log.review?.rating;
    if (log.model !== MODEL || log.libraryVersion !== engine.data.libraryVersion
        || ![1, 2].includes(log.cardVersion) || !validGrades.has(grade)
        || (log.recall !== undefined && (!log.recall || recallGrades[log.recall.outcome] !== grade
          || typeof log.recall.hintSeen !== 'boolean' || (log.recall.outcome === 'assisted' && !log.recall.hintSeen)))) {
      fail('schedule-chain', '复习记录的排程版本、卡片版本或评分无法核验。');
    }
    const time = eventTime(log.created);
    if ((before.lastReviewAt != null && time < eventTime(before.lastReviewAt)) || !isDeepStrictEqual(log.before, before)) {
      fail('schedule-chain', '这台设备上的作答顺序或起始排程无法从共同快照核验。');
    }
    const result = applyGrade(engine, before, log, time);
    if (!isDeepStrictEqual(log.review, result.revlog) || !isDeepStrictEqual(log.after, result.card)) {
      fail('schedule-chain', '历史排程与当前 FSRS 设置不一致。');
    }
    before = result.card;
  }
  if (!isDeepStrictEqual(state, before)) {
    fail('schedule-chain', '设备快照中的卡片排程与最后一次作答记录不一致。');
  }
}

function orderEvents(branches, startTime, clockToleranceMs) {
  const nodes = new Map();
  for (const { events, clockOffsetMs = 0 } of branches) {
    let previous;
    for (const log of events) {
      const time = eventTime(log.created) - clockOffsetMs;
      if (!Number.isFinite(new Date(time).getTime()) || time < startTime || (previous && time < previous.time)) {
        fail('clock-order', '校正后的作答时间早于卡片起始时间，或与设备内的作答顺序冲突。');
      }
      let node = nodes.get(log.id);
      if (!node) {
        node = { log, time, predecessors: new Set(), successors: new Set() };
        nodes.set(log.id, node);
      } else if (!isDeepStrictEqual(node.log, log) || node.time !== time) {
        fail('event-conflict', '同一条复习记录在不同设备上的内容或校正时间不一致。');
      }
      if (previous) {
        node.predecessors.add(previous);
        previous.successors.add(node);
      }
      previous = node;
    }
  }

  // A device's append order decides ties within its chain. Independent ready
  // events inside the tolerance have no such evidence, so don't guess a rating order.
  const ready = [...nodes.values()].filter(node => node.predecessors.size === 0);
  const ordered = [];
  while (ready.length) {
    ready.sort((a, b) => a.time - b.time);
    if (ready.length > 1 && ready[1].time - ready[0].time <= clockToleranceMs) {
      fail('clock-ambiguity', '不同设备的独立作答时间过近，无法确定先后顺序。');
    }
    const node = ready.shift();
    if (ordered.length && node.time < ordered[ordered.length - 1].time) {
      fail('clock-order', '校正后的作答时间与设备内的作答顺序冲突。');
    }
    ordered.push(node);
    for (const successor of node.successors) {
      successor.predecessors.delete(node);
      if (successor.predecessors.size === 0) ready.push(successor);
    }
  }
  if (ordered.length !== nodes.size) fail('clock-order', '设备内的作答顺序相互冲突。');
  return ordered;
}

function replayReviewBranches({ cardId, baseCard, branches, engine, clockToleranceMs = 0 }) {
  if (baseCard?.state?.cardId !== cardId) fail('card-lineage', '缺少可核验的共同卡片状态。');
  if (!Number.isSafeInteger(clockToleranceMs) || clockToleranceMs < 0
      || branches.some(branch => !Number.isSafeInteger(branch.clockOffsetMs ?? 0))) {
    fail('clock-order', '设备时间偏差和容差需使用整数毫秒。');
  }
  const baseline = asJSON(baseCard);
  const normalizedBranches = branches.map(({ card, events, clockOffsetMs }) => asJSON({ card, events, clockOffsetMs }));
  for (const branch of normalizedBranches) verifyBranch({ cardId, baseCard: baseline, branch, engine });

  const startTime = eventTime(baseline.state.lastReviewAt ?? baseline.state.dueAt);
  const ordered = orderEvents(normalizedBranches, startTime, clockToleranceMs);
  let state = baseline.state;
  const events = [];
  for (const { log, time } of ordered) {
    const result = applyGrade(engine, state, log, time);
    events.push({ ...log, created: new Date(time).toISOString(), before: state, after: result.card, review: result.revlog });
    state = result.card;
  }
  return { card: { ...baseline, revision: baseline.revision + events.length, state }, events };
}

module.exports = { applyGrade, replayReviewBranches };
