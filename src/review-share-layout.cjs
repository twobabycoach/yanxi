// SPDX-License-Identifier: MPL-2.0
const width = 720;
const sans = '"PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif';
const serif = '"Songti SC", "Noto Serif CJK SC", Georgia, serif';
const cardFormats = { portrait: '竖版', fit: '随内容' };

const templates = {
  paper: { name: '展页', inset: 72, right: 60, top: 96, hero: 352, gap: 58, end: 57,
    questionFace: sans, questionSize: 52, questionInk: '#14223a', answerInk: '#263349',
    accent: '#3d5286', muted: '#54627a', quote: '#eef2fa', rule: '#cfd8e9' },
  ink: { name: '深空', inset: 72, right: 60, top: 97, hero: 364, gap: 56, end: 57,
    questionFace: sans, questionSize: 52, questionInk: '#f8faff', answerInk: '#e0e7f5',
    accent: '#b6caff', muted: '#b0bfd8', quote: '#202d45', rule: '#35465f' },
  notes: { name: '叠页', inset: 98, right: 58, top: 83, hero: 326, gap: 65, end: 70, rail: 44,
    questionFace: sans, questionSize: 52, questionInk: '#272546', answerInk: '#303044',
    accent: '#615489', muted: '#5d5871', quote: '#f2effa', rule: '#ddd7eb' },
  index: { name: '书刊', inset: 114, right: 66, top: 100, hero: 318, gap: 47, end: 61, rail: 44,
    questionFace: serif, answerFace: serif, questionSize: 54, questionInk: '#26221d', answerInk: '#3b3227',
    accent: '#79583a', muted: '#695b48', quote: '#ece5d8', rule: '#cfc2ad' }
};

// The preview module loads with the review desk, even on WebViews without ICU segmentation.
const segmenter = granularity => typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh-CN', { granularity })
  : { segment: text => Array.from(text, segment => ({ segment })) };
const words = segmenter('word');
const characters = segmenter('grapheme');
const noLineEnd = /[\p{Ps}\p{Pi}《〈「『【〔]$/u;
const noLineStart = /^[\p{Pe}\p{Pf}、，。；：？！）》〉」』】〕…,.!?:;%‰]/u;
const suffix = /^[性者化率中]$/u;

function unitsOf(segments) {
  const units = [];
  for (const { segment } of segments) {
    const previous = units.at(-1);
    if (previous && (!segment.trim() || noLineStart.test(segment) || noLineEnd.test(previous.trimEnd())
      || (suffix.test(segment) && /\p{Script=Han}$/u.test(previous))
      || (segment.startsWith('—') && previous.endsWith('—')))) {
      units[units.length - 1] += segment;
    } else if (segment.trim()) units.push(segment);
  }
  return units;
}

function breakCost(text) {
  if (/[。！？!?]$/u.test(text)) return 0;
  if (/[，；：、,;:]$/u.test(text)) return 0.015;
  return 0.13;
}

function fittingUnits(ctx, text, limit) {
  const fits = unit => ctx.measureText(unit.trim()).width <= limit;
  const phrases = text.split(/(@[A-Za-z0-9._-]+|[A-Za-z0-9]+(?:[._:/+-][A-Za-z0-9]+)+)/g);
  const segments = phrases.flatMap((part, index) => index % 2 ? [{ segment: part }] : [...words.segment(part)]);
  return unitsOf(segments).flatMap(unit => {
    if (fits(unit)) return [unit];
    // Split after URL separators without a lookbehind (older WebKit).
    const parts = unit.match(/.*?[_.\/?&=#-](?=[A-Za-z0-9])|.+$/gu) || [unit];
    return parts.flatMap(part => fits(part) ? [part] : unitsOf(characters.segment(part)).flatMap(piece => fits(piece)
      ? [piece] : Array.from(characters.segment(piece), ({ segment }) => segment)));
  });
}

function composeLines(ctx, units, limit, balance) {
  const last = units.length;
  const best = Array(last + 1);
  best[last] = { lines: 0, cost: 0 };
  for (let start = last - 1; start >= 0; start--) {
    let raw = '';
    for (let end = start + 1; end <= last; end++) {
      raw += units[end - 1];
      const text = raw.trim();
      const filled = ctx.measureText(text).width / limit;
      if (filled > 1 && end > start + 1) break;
      const tail = best[end];
      const count = tail.lines + 1;
      const slack = Math.max(0, 1 - filled);
      const cost = tail.cost + (balance || end < last ? slack ** 2 : Math.max(0, 0.36 - filled) * 1.35)
        + (end < last ? breakCost(text) * (balance ? 1 : 0.68) : 0);
      if (!best[start] || count < best[start].lines || (count === best[start].lines && cost < best[start].cost)) {
        best[start] = { lines: count, cost, end, text };
      }
    }
  }
  const result = [];
  for (let start = 0; start < last; start = best[start].end) result.push(best[start].text);
  return result;
}

function wrapCardText(ctx, text, limit, balance = false) {
  return text.split('\n').flatMap(paragraph => {
    if (ctx.measureText(paragraph).width <= limit) return [paragraph.trimEnd()];
    const units = fittingUnits(ctx, paragraph, limit);
    if (units.length <= 300) return composeLines(ctx, units, limit, balance);

    // For a long excerpt, only reflow the last pair of lines.
    const lines = [];
    let line = '';
    for (const unit of units) {
      if (line && ctx.measureText((line + unit).trimEnd()).width > limit) {
        lines.push(line);
        line = '';
      }
      line += unit;
    }
    lines.push(line);
    const tail = lines.splice(-2, 2).join('');
    return [...lines.map(line => line.trimEnd()), ...composeLines(ctx, fittingUnits(ctx, tail, limit), limit, balance)];
  });
}

const font = (weight, size, family = sans) => `${weight} ${size}px ${family}`;

function titleType(ctx, text, style, portrait) {
  const display = style.questionSize - (portrait ? 0 : 3);
  const maximum = width - style.inset - style.right;
  if (portrait && !text.includes('\n')) {
    const size = display + 13;
    const face = font(600, size, style.questionFace);
    ctx.font = face;
    if (ctx.measureText(text).width <= maximum) return { font: face, leading: Math.round(size * 1.30), lines: [text] };
  }
  let best;
  for (let size = display; size >= display - 12; size -= 2) {
    const face = font(600, size, style.questionFace);
    ctx.font = face;
    const lines = wrapCardText(ctx, text, maximum, true);
    const penalty = (display - size) * 0.012 + lines.slice(0, -1).reduce((total, line) => total + breakCost(line), 0);
    if (!best || lines.length < best.lines.length || (lines.length === best.lines.length && penalty < best.penalty)) {
      best = { font: face, leading: Math.round(size * 1.34), lines, penalty };
    }
    if (lines.length === 1 || (lines.length === 2 && breakCost(lines[0]) < 0.04) || text.length > 300) break;
  }
  return best;
}

function layoutShareCard(ctx, content, footer, kind, showBasis, format = 'fit') {
  const style = templates[kind];
  const portrait = format === 'portrait';
  const blocks = [];
  const areas = {};
  const headline = titleType(ctx, content.question, style, portrait);
  const sizes = {
    label: { font: font(500, 18), leading: 25 },
    prompt: { font: font(500, 22), leading: 31 },
    question: { font: headline.font, leading: headline.leading },
    answer: { font: font(400, portrait ? 32 : 30, style.answerFace), leading: portrait ? 50 : 46 },
    decision: { font: font(550, 25), leading: 37 },
    basis: { font: font(400, 22), leading: 34 },
    title: { font: font(530, 24), leading: 35 },
    detail: { font: font(400, 21), leading: 29 }
  };
  let section = 'question';
  const add = (text, role, y, color, { x = style.inset, right = style.right, marker, lines } = {}) => {
    if (!text) return y;
    const type = sizes[role];
    ctx.font = type.font;
    const wrapped = lines || wrapCardText(ctx, text, width - x - right);
    blocks.push({ ...type, role, section, lines: wrapped, x, y, color, marker });
    return wrapped.reduce((height, line) => height + (line ? type.leading : type.leading * 0.46), y);
  };
  const cue = (text, y, leading) => add(text, 'label', y + (leading - sizes.label.leading) / 2, style.accent,
    { x: style.rail ?? style.inset - 50, right: width - style.inset + 7 });

  let y = style.top - (portrait ? 0 : 46);
  const questionTop = y;
  if (content.prompt) y = add(content.prompt, 'prompt', y, style.accent) + 15;
  y = add(content.question, 'question', y, style.questionInk, { lines: headline.lines, marker: content.cloze && style.accent });
  const breathingRoom = portrait ? 66 : 42;
  const fold = Math.max(y + breathingRoom, portrait ? style.hero : 0);
  const questionOffset = Math.round((fold - y - breathingRoom) * 0.56);
  for (const block of blocks) block.y += questionOffset;
  areas.question = { top: questionTop + questionOffset, end: y + questionOffset, fold };

  section = 'answer';
  y = fold + (portrait ? style.gap : 46);
  const answerTop = y;
  cue('答', y, content.decision ? sizes.decision.leading : sizes.answer.leading);
  if (content.decision) y = add(content.decision, 'decision', y, style.accent) + 4;
  y = add(content.answer, 'answer', y, style.answerInk, { marker: content.cloze && style.accent });
  if (showBasis && content.basis) {
    const top = y + 19;
    const inset = { x: style.inset + 18, right: style.right + 18 };
    y = add('判断依据', 'label', top + 15, style.accent, inset);
    y = add(content.basis, 'basis', y + 4, style.answerInk, inset) + 15;
    areas.basis = { top, end: y };
  }
  areas.answer = { top: answerTop, end: y };

  const hasSource = footer.source || footer.locator || footer.citekey || footer.url;
  if (hasSource || footer.cardInfo) {
    section = 'footer';
    const top = y + (portrait ? 66 : 52);
    y = top;
    cue(hasSource ? '出处' : '信息', y, footer.source ? sizes.title.leading : sizes.detail.leading);
    y = add(footer.source, 'title', y, style.answerInk);
    const detail = [footer.locator, footer.citekey].filter(Boolean).join('  ·  ');
    ctx.font = sizes.detail.font;
    if (ctx.measureText(detail).width <= width - style.inset - style.right) {
      y = add(detail, 'detail', y, style.muted);
    } else {
      y = add(footer.locator, 'detail', y, style.muted);
      y = add(footer.citekey, 'detail', y, style.muted);
    }
    y = add(footer.url, 'detail', y, style.muted);
    if (hasSource && footer.cardInfo) y += 9;
    y = add(footer.cardInfo, 'detail', y, style.muted);
    areas.footer = { top, end: y };
  }
  const height = Math.ceil(y + style.end - (portrait ? 0 : 18));
  if (!portrait || height >= 900) return { width, height, blocks, areas };

  const slack = 900 - height;
  // A short card still has a usable reading order. When present, the citation sits on the bottom margin.
  const foldShift = areas.footer ? 0 : Math.min(90, Math.round(slack * 0.36));
  const answerShift = areas.footer ? Math.round(slack * 0.40) : foldShift;
  const offsets = { question: Math.round(foldShift * 0.53), answer: answerShift, basis: answerShift, footer: slack };
  for (const block of blocks) block.y += offsets[block.section];
  for (const [name, area] of Object.entries(areas)) {
    area.top += offsets[name];
    area.end += offsets[name];
  }
  areas.question.fold += foldShift;
  return { width, height: 900, blocks, areas };
}

function rectangle(ctx, x, y, w, h, radius, fill, stroke) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, radius);
  else ctx.rect(x, y, w, h);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
}

function gradient(ctx, x1, y1, x2, y2, from, to) {
  const fill = ctx.createLinearGradient(x1, y1, x2, y2);
  fill.addColorStop(0, from);
  fill.addColorStop(1, to);
  return fill;
}

function light(ctx, x, y, radius, color, height) {
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
  glow.addColorStop(0, color);
  // Fade the opacity without interpolating to the black channels of transparent.
  glow.addColorStop(1, color + '00');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);
}

function rule(ctx, left, right, y, color) {
  ctx.fillStyle = color;
  ctx.fillRect(left, Math.round(y), right - left, 1);
}

function glassCurve(ctx, fold) {
  // The curve fades into the page before the response begins.
  ctx.save();
  ctx.scale(1, Math.min(fold, 388) / 352);
  ctx.beginPath();
  ctx.moveTo(562, -41);
  ctx.bezierCurveTo(442, 37, 405, 147, 453, 235);
  ctx.bezierCurveTo(503, 325, 667, 343, 786, 257);
  ctx.lineTo(780, 202);
  ctx.bezierCurveTo(658, 306, 518, 264, 502, 197);
  ctx.bezierCurveTo(483, 122, 524, 47, 630, -31);
  ctx.closePath();
  const fill = ctx.createLinearGradient(415, 16, 718, 309);
  fill.addColorStop(0, '#9eafeb0e');
  fill.addColorStop(0.26, '#fffffffa');
  fill.addColorStop(0.53, '#acbdf640');
  fill.addColorStop(0.77, '#91adf265');
  fill.addColorStop(0.90, '#d2dafa82');
  fill.addColorStop(1, '#ffffff55');
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = gradient(ctx, 421, 0, 671, 325, '#ffffff55', '#ffffffd9');
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

function footSurface(ctx, { height, areas }, color) {
  if (!areas.footer) return;
  const top = areas.footer.top - 34;
  ctx.fillStyle = color;
  ctx.fillRect(0, top, width, height - top);
}

const backgrounds = {
  paper(ctx, layout) {
    const { height, areas } = layout;
    ctx.fillStyle = gradient(ctx, 0, 0, 0, height, '#f3f6fd', '#fdfdff');
    ctx.fillRect(0, 0, width, height);
    light(ctx, 679, 43, Math.min(415, areas.question.fold), '#d7e5ff', height);
    light(ctx, 50, 44, 380, '#ffffff', height);
    glassCurve(ctx, areas.question.fold);
    footSurface(ctx, layout, '#e8eef875');
  },
  ink(ctx, layout) {
    const { height, areas } = layout;
    const fold = areas.question.fold;
    ctx.fillStyle = gradient(ctx, 0, fold, width, height, '#182238', '#0e1625');
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, fold);
    ctx.clip();
    ctx.fillStyle = gradient(ctx, 0, 0, width, fold, '#0d1528', '#263c68');
    ctx.fillRect(0, 0, width, fold);
    light(ctx, 719, -21, 446, '#394f8f', fold);
    const sheen = ctx.createLinearGradient(395, 20, 702, fold);
    sheen.addColorStop(0, '#adbeff00');
    sheen.addColorStop(0.54, '#7d9eff2c');
    sheen.addColorStop(0.78, '#8da9ff63');
    sheen.addColorStop(1, '#9fcaff0a');
    ctx.strokeStyle = sheen;
    ctx.lineWidth = 64;
    ctx.beginPath();
    ctx.moveTo(515, -64);
    ctx.bezierCurveTo(550, 54, 569, 176, 768, fold + 45);
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(546, -64);
    ctx.bezierCurveTo(582, 52, 604, 176, 793, fold + 24);
    ctx.strokeStyle = gradient(ctx, 523, 0, 715, fold, '#bad3ff07', '#c7ddff77');
    ctx.stroke();
    ctx.restore();
    rule(ctx, 0, width, fold, '#749de642');
    footSurface(ctx, layout, '#202c43');
  },
  notes(ctx, { height, areas }) {
    ctx.fillStyle = gradient(ctx, 0, 0, width, height, '#f1eef8', '#d9dcee');
    ctx.fillRect(0, 0, width, height);
    light(ctx, 621, 40, 401, '#d8d6f4', height);
    const top = areas.question.fold + 13;
    const panelBottom = height - 27;
    rectangle(ctx, 37, top, width - 74, panelBottom - top - 9, 29,
      gradient(ctx, 36, top, width - 36, panelBottom, '#dcd7ee', '#c7cbe2'), '#f8f6ff');
    ctx.save();
    ctx.shadowColor = '#34315522';
    ctx.shadowOffsetY = 7;
    ctx.shadowBlur = 23;
    rectangle(ctx, 28, top + 17, width - 56, panelBottom - top - 17, 29,
      gradient(ctx, 0, top + 17, width, panelBottom, '#ffffff', '#fafaff'), '#ffffff');
    ctx.restore();
  },
  index(ctx, { height, areas }, style) {
    ctx.fillStyle = gradient(ctx, 0, 0, width, height, '#fffdf7', '#f4ecdf');
    ctx.fillRect(0, 0, width, height);
    const edge = style.inset - 23;
    ctx.fillStyle = gradient(ctx, 0, 0, edge, 0, '#f2e9dc', '#f0e8da');
    ctx.fillRect(0, 0, edge, height);
    ctx.fillStyle = style.rule;
    ctx.fillRect(edge, 0, 1, height);
    rule(ctx, style.inset, width - style.right, areas.question.fold, style.rule);
  }
};

function renderShareCard(canvas, content, footer, kind, showBasis, format = 'fit', { thumbnail, mobile } = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('无法创建预览，请关闭其他图片后重试。');
  const style = templates[kind];
  const layout = layoutShareCard(ctx, content, footer, kind, showBasis, format);
  const { height, areas, blocks } = layout;
  if (height > 16000) throw Error('文字超过单张 PNG 的可用长度。');
  // Bound WebKit's backing store while keeping ordinary portrait cards at 2×.
  const scale = thumbnail ? 0.25 : mobile ? Math.min(2, Math.sqrt(4_000_000 / (width * height)))
    : width * height <= 4_500_000 ? 2 : 1;
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  ctx.scale(scale, scale);
  backgrounds[kind](ctx, layout, style);
  if (areas.footer) rule(ctx, style.inset, width - style.right, areas.footer.top - 22, style.rule);
  if (areas.basis) {
    const basisWidth = width - style.inset - style.right;
    rectangle(ctx, style.inset, areas.basis.top, basisWidth, areas.basis.end - areas.basis.top, 12, style.quote);
  }
  ctx.textBaseline = 'alphabetic';
  for (const block of blocks) {
    ctx.font = block.font;
    const measured = ctx.measureText('国Ag');
    const baselineFromTop = (block.leading + measured.fontBoundingBoxAscent - measured.fontBoundingBoxDescent) / 2;
    const baseline = Number.isFinite(baselineFromTop) ? baselineFromTop : block.leading * 0.76;
    let y = block.y;
    for (const line of block.lines) {
      ctx.fillStyle = block.color;
      if (block.marker && line) {
        let x = block.x;
        for (const part of line.split(/(〔(?:…|\d+)〕)/u)) {
          ctx.fillStyle = /^〔(?:…|\d+)〕$/u.test(part) ? block.marker : block.color;
          ctx.fillText(part, x, y + baseline);
          x += ctx.measureText(part).width;
        }
      } else if (line) ctx.fillText(line, block.x, y + baseline);
      y += line ? block.leading : block.leading * 0.46;
    }
  }
}

function paintTemplateThumbnail(canvas, kind, format) {
  renderShareCard(canvas, { question: '结论能推广到哪里？', answer: '先核对样本与情境，再找可以推广的证据。' },
    { source: '研究方法讲义', locator: 'PDF 第 12 页' }, kind, false, format, { thumbnail: true });
}

module.exports = { templates, cardFormats, wrapCardText, layoutShareCard, renderShareCard, paintTemplateThumbnail };
