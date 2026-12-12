// SPDX-License-Identifier: MPL-2.0
const { ItemView, TFile } = require('obsidian');
const { button, iconLabel } = require('./review-view.cjs');
const { reviewStats, heatLevel } = require('./review-stats.cjs');
const { researchOptions, reviewLengths, followUpReady } = require('./research-record.cjs');
const { activeFollowUps, relatedPending, followUpTitle, createResearch, createFollowUp } = require('./research-ui.cjs');
const { sourceKey } = require('./research-sources.cjs');
const { PoolPane } = require('./review-pool-view.cjs');
const { dueTime } = require('./review-round.cjs');
const { chooseCardToShare } = require('./review-share-view.cjs');

const deskType = 'pfr-review-desk';
const dateLabel = date => (date.getMonth() + 1) + '月' + date.getDate() + '日';
const dayArrows = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };
const percent = value => (Math.round(value * 1000) / 10) + '%';

function chartHeading(parent, label, caption) {
  const header = parent.createDiv({ cls: 'pfr-chart-heading' });
  header.createEl('h2', { text: label });
  header.createEl('span', { text: caption });
}

class ReviewDesk extends ItemView {
  constructor(leaf, ui) {
    super(leaf);
    this.ui = ui;
    this.generation = 0;
    this.selectedDay = null;
    this.qualityDays = 7;
  }
  getViewType() { return deskType; }
  getDisplayText() { return '研习'; }
  getIcon() { return 'book-open'; }
  async onOpen() {
    this.root = this.contentEl || this.containerEl.children[1];
    this.root.addClass('pfr-desk');
    if (!this.ui.deskOpening) this.refresh();
  }
  async onClose() { this.generation++; this.root = null; this.poolPane = null; }
  showPool(id, state) {
    this.generation++;
    if (!this.root) return;
    if (!this.poolPane) {
      this.root.empty();
      this.poolPane = new PoolPane(this, this.root);
    }
    if (state) this.poolPane.restore(state);
    else this.poolPane.refresh(id);
  }
  showDesk(file) {
    if (this.poolPane) {
      this.poolPane = null;
      this.root?.empty();
    }
    return this.refresh(file);
  }
  async refresh(file = this.ui.researchFile()) {
    const root = this.root;
    if (!root) return;
    if (this.poolPane) { this.poolPane.refresh(); return; }
    const generation = ++this.generation;
    if (!root.childNodes.length) this.message(root, '正在读取复习记录…');
    try {
      const [indexed, sources] = await Promise.all([
        this.ui.reviewCatalog(),
        this.ui.sources.fromFile(file).catch(() => [])
      ]);
      const records = await activeFollowUps(this.ui, indexed.cards);
      if (generation !== this.generation) return;
      const keys = new Set(sources.map(sourceKey));
      const options = researchOptions(this.ui.plugin.settings.research);
      if (!file) options.scope = 'all';
      const { engine } = this.ui;
      const stats = reviewStats(indexed.cards, engine.data, new Date(), true, engine.scheduler.model.forgettingCurve);
      const relatedHere = item => relatedPending(item, file?.path, keys);
      const ready = records.filter(item => {
        const related = relatedHere(item);
        return (options.scope !== 'note' || related) && followUpReady(item.entry, related, stats.today);
      });
      const pending = ready.find(relatedHere) || ready[0];
      this.render(root, { file, indexed, stats, options, records, pending });
    } catch (error) {
      if (generation === this.generation) this.message(root, error.message, true);
    }
  }
  message(root, text, retry = false) {
    root.empty();
    const body = root.createDiv({ cls: 'pfr-desk-body' });
    body.createEl('h1', { cls: 'pfr-desk-name', text: '研习' });
    body.createEl('p', { cls: 'pfr-context', text, attr: { role: 'status' } });
    if (retry) button(body.createDiv({ cls: 'pfr-desk-actions' }), '重试', () => this.refresh(), true);
  }
  render(root, { file, indexed, stats, options, records, pending }) {
    root.empty();
    const body = root.createDiv({ cls: 'pfr-desk-body' });
    const header = body.createEl('header', { cls: 'pfr-desk-header' });
    const identity = header.createDiv({ cls: 'pfr-desk-identity' });
    iconLabel(identity.createEl('h1', { cls: 'pfr-desk-name' }), 'book-open', '研习');
    identity.createEl('p', { text: '复习台' });
    const current = stats.forecast[0].date;
    const meta = header.createDiv({ cls: 'pfr-desk-meta' });
    const made = new Set(this.ui.engine.poolCards.map(card => card.poolId));
    const awaiting = this.ui.engine.pool.filter(entry => !entry.parked && !made.has(entry.id));
    const waiting = awaiting.length;
    button(meta, '加工池' + (waiting ? ' ' + waiting : ''), () => this.showPool(), false, 'inbox');
    if (indexed.cards.length) button(meta, '分享卡片', () => chooseCardToShare(this.ui, indexed.cards), false, 'share');
    meta.createEl('time', { text: dateLabel(current) + ' · 周' + '日一二三四五六'[current.getDay()], attr: { datetime: stats.today } });
    const now = new Date();
    const due = stats.due.length + stats.changed.filter(card => dueTime(card, this.ui.engine.data.cards, now) <= +now).length;

    const focus = body.createEl('section', { cls: 'pfr-desk-focus' });
    const paused = this.ui.researchSession?.pausedAt != null;
    const context = focus.createDiv({ cls: 'pfr-focus-context' });
    if (paused) context.createEl('span', { text: this.ui.researchSession.round?.label || '上次的范围' });
    else if (due) context.createEl('span', { text: due + ' 条练习到期' });
    else if (pending) context.createEl('span', { text: '待核' });
    else if (waiting) context.createEl('span', { text: waiting + ' 条摘录待处理' });
    focus.createEl('h2', { text: paused ? '继续刚才的复习'
      : due ? '做一轮复习'
        : pending ? followUpTitle(pending.entry) || '接着查这条待核'
          : waiting ? '手边有新的摘录'
            : indexed.cards.length ? '暂时没有到期练习' : '从手边留一个判断' });
    const actions = focus.createDiv({ cls: 'pfr-desk-actions' });
    button(actions, paused ? '继续复习' : '开始复习', () => this.ui.startRound(), paused || due > 0, 'arrow-right');
    if (!paused) {
      if (pending) button(actions, '接着查', () => this.ui.openResearch(file, pending.entry.id), !due, 'bookmark');
      if (!due && !pending && waiting) {
        const latest = awaiting.reduce((a, b) => a.receivedAt >= b.receivedAt ? a : b);
        button(actions, '加工最新一条', () => this.showPool(latest.id), true, 'inbox');
      }
      if (indexed.cards.length || records.length) button(actions, '选择范围', () => this.ui.chooseRound(), false, 'list-filter');
    }
    if (records.length && (records.length > 1 || paused || !pending)) {
      button(actions, '查看待核', () => this.ui.openResearch(file, true), false, 'bookmark');
    }
    if (!paused && !pending && !due && !waiting && file) {
      button(actions, '制作科研判断', () => createResearch(this.ui, this.ui.researchContext(file)), records.length === 0 && !waiting, 'file-pen-line');
      button(actions, '留个待核问题', () => createFollowUp(this.ui, this.ui.researchContext(file)));
    }
    if (paused || due) actions.createEl('span', { cls: 'pfr-desk-length', text: reviewLengths[options.length].label });

    const statistics = body.createEl('section', { cls: 'pfr-desk-statistics', attr: { 'aria-label': '复习记录和排程' } });
    const statisticsHeader = statistics.createEl('header');
    statisticsHeader.createEl('h2', { text: '复习记录和排程' });
    const totals = statisticsHeader.createEl('dl', { cls: 'pfr-desk-totals', attr: { 'aria-label': '全库复习概览' } });
    for (const [label, count] of [['全库已到时', stats.due.length], ['待核', records.length], ['近七天作答', stats.recentWeek]]) {
      const metric = totals.createDiv();
      metric.createEl('dt', { text: label });
      metric.createEl('dd', { text: String(count) });
    }
    if (indexed.unread || indexed.conflicts.length) {
      const warnings = [];
      if (indexed.unread) warnings.push(indexed.unread + ' 篇笔记暂不可读');
      if (indexed.conflicts.length) warnings.push(indexed.conflicts.length + ' 条练习的标记重复');
      body.createEl('p', { cls: 'pfr-context', text: warnings.join(' · ') });
    }

    const charts = statistics.createDiv({ cls: 'pfr-desk-charts' });
    const heat = charts.createEl('section', { cls: 'pfr-chart pfr-chart-calendar' });
    const forecast = charts.createEl('section', { cls: 'pfr-chart pfr-chart-forecast' });
    const history = statistics.createEl('section', { cls: 'pfr-desk-history' });
    if (this.selectedDay && !stats.days.some(day => day.key === this.selectedDay && !day.future)) this.selectedDay = null;
    this.renderCalendar(heat, stats, day => { this.selectedDay = day; this.renderHistory(history, stats); });
    this.renderForecast(forecast, stats);
    this.renderRetention(charts.createEl('section', { cls: 'pfr-chart pfr-memory-chart' }), stats.retention);
    this.renderQuality(charts.createEl('section', { cls: 'pfr-chart pfr-quality-chart' }), stats.quality);
    this.renderHistory(history, stats);
  }
  renderCalendar(parent, stats, select) {
    chartHeading(parent, '作答热力图', '近 ' + stats.weeks + ' 周');
    const surface = parent.createDiv({ cls: 'pfr-calendar' });
    const months = surface.createDiv({ cls: 'pfr-calendar-months', attr: { 'aria-hidden': 'true' } });
    const weekdays = surface.createDiv({ cls: 'pfr-calendar-weekdays', attr: { 'aria-hidden': 'true' } });
    for (const name of ['一', '', '三', '', '五', '', '日']) weekdays.createEl('span', { text: name });
    let previousMonth;
    for (let index = 0; index < stats.days.length; index += 7) {
      const end = stats.days.slice(index, index + 7).filter(day => !day.future).at(-1)?.date;
      const month = end?.getMonth();
      months.createEl('span', { text: month !== previousMonth && month != null ? month + 1 + '月' : '' });
      previousMonth = month;
    }

    const grid = surface.createDiv({ cls: 'pfr-calendar-grid', attr: { role: 'group', 'aria-label': '近十二周每天的作答次数' } });
    const footer = parent.createDiv({ cls: 'pfr-chart-footer' });
    const detail = footer.createEl('span', { cls: 'pfr-calendar-detail', attr: { 'aria-live': 'polite' } });
    const cells = [];
    const choose = (day, cell) => {
      for (const other of cells) other?.setAttribute('aria-pressed', String(other === cell));
      select(day.key);
    };
    const focusDay = (day, cell) => {
      for (const other of cells) if (other) other.tabIndex = other === cell ? 0 : -1;
      detail.textContent = dateLabel(day.date) + ' · ' + day.count + ' 次作答';
    };
    for (const [index, day] of stats.days.entries()) {
      if (day.future) {
        grid.createEl('span', { cls: 'pfr-calendar-future', attr: { 'aria-hidden': 'true' } });
        cells.push(null);
        continue;
      }
      const caption = dateLabel(day.date) + '，作答 ' + day.count + ' 次';
      const cell = grid.createEl('button', { cls: 'pfr-calendar-day', attr: {
        type: 'button', title: caption, 'aria-label': caption, 'aria-pressed': String(day.key === this.selectedDay),
        'data-level': String(heatLevel(day.count)),
        ...(day.key === stats.today && { 'aria-current': 'date' })
      } });
      cell.tabIndex = day.key === (this.selectedDay || stats.today) ? 0 : -1;
      cell.addEventListener('focus', () => focusDay(day, cell));
      cell.addEventListener('click', () => { focusDay(day, cell); choose(day, cell); });
      cell.addEventListener('keydown', event => {
        const next = cells[index + dayArrows[event.key]];
        if (!next) return;
        event.preventDefault();
        next.focus();
      });
      cells.push(cell);
    }
    const active = stats.days.find(day => day.key === this.selectedDay);
    detail.textContent = active ? dateLabel(active.date) + ' · ' + active.count + ' 次作答' :
      stats.recent.length ? '点一天查看作答' : '近 12 周暂无作答';
    const key = footer.createDiv({ cls: 'pfr-calendar-key', attr: { 'aria-label': '颜色由浅到深表示作答次数' } });
    key.createEl('span', { text: '少' });
    for (let grade = 0; grade < 5; grade++) key.createEl('i', { attr: { 'data-level': String(grade), 'aria-hidden': 'true' } });
    key.createEl('span', { text: '多' });
  }
  renderForecast(parent, stats) {
    const total = stats.forecast.reduce((sum, day) => sum + day.count, 0);
    chartHeading(parent, '七天排程', total + ' 条');
    const plot = parent.createDiv({ cls: 'pfr-forecast-plot', attr: { role: 'group', 'aria-label': '从今天起每天到时的练习数' } });
    const scale = Math.max(1, ...stats.forecast.map(day => day.count));
    for (const day of stats.forecast) {
      const today = day.key === stats.today;
      const column = plot.createDiv({ cls: today ? 'pfr-forecast-day pfr-forecast-today' : 'pfr-forecast-day',
        attr: { title: dateLabel(day.date) + ' · ' + day.count + ' 条' } });
      column.createEl('span', { cls: 'pfr-forecast-count', text: String(day.count) });
      column.createDiv({ cls: 'pfr-forecast-track' })
        .createDiv({ cls: 'pfr-forecast-fill', attr: { style: 'height:' + (100 * day.count / scale) + '%' } });
      column.createEl('span', { cls: 'pfr-forecast-label', text: today ? '今天' : (day.date.getMonth() + 1) + '/' + day.date.getDate() });
    }
    parent.createEl('p', { cls: 'pfr-chart-footer', text: '今天包含此前已到时的练习。作答后排程会更新。' });
  }
  renderRetention(parent, retention) {
    chartHeading(parent, '记忆留存率', 'FSRS 估算');
    const { points, count } = retention;
    if (!count) {
      parent.createEl('p', { cls: 'pfr-context pfr-metric-empty', text: '已复习的卡片会在这里显示留存估算。' });
      return;
    }
    const summary = parent.createDiv({ cls: 'pfr-memory-score' });
    summary.createEl('strong', { text: percent(points[0]) });
    summary.createEl('span', { cls: 'pfr-context', text: '当前 · ' + count + ' 张已复习卡' });
    const graph = parent.createDiv({ cls: 'pfr-memory-graph' });
    const axis = graph.createDiv({ cls: 'pfr-memory-axis', attr: { 'aria-hidden': 'true' } });
    for (const text of ['100%', '50%', '0%']) axis.createSpan({ text });
    const plot = graph.createDiv({ cls: 'pfr-memory-plot', attr: { role: 'group', 'aria-label': '未来七天的平均留存推算' } });
    const vertices = points.map((value, index) => [index * 100 / (points.length - 1), 100 * (1 - value)]);
    const polygon = rows => 'clip-path:polygon(' + rows.map(([x, y]) => x + '% ' + y + '%').join(',') + ')';
    plot.createDiv({ cls: 'pfr-memory-shade', attr: { style: polygon([[0,100], ...vertices, [100,100]]), 'aria-hidden': 'true' } });
    plot.createDiv({ cls: 'pfr-memory-line', attr: { style: polygon([...vertices, ...vertices.slice().reverse().map(([x,y]) => [x,y+2])]), 'aria-hidden': 'true' } });
    const dates = graph.createDiv({ cls: 'pfr-memory-dates', attr: { 'aria-hidden': 'true' } });
    for (const text of ['现在', '第 3 天', '第 7 天']) dates.createSpan({ text });
    const detail = parent.createEl('p', { cls: 'pfr-chart-footer', text: '按未来 7 天未复习推算', attr: { role: 'status' } });
    const nodes = vertices.map(([x,y], index) => {
      const caption = (index ? '第 ' + index + ' 天' : '现在') + ' · ' + percent(points[index]);
      const node = button(plot, '', () => { detail.textContent = caption; });
      node.addClass('pfr-memory-point');
      node.setAttribute('style', 'left:' + x + '%;top:' + y + '%');
      node.setAttribute('aria-label', caption);
      node.setAttribute('title', caption);
      node.tabIndex = index ? -1 : 0;
      node.addEventListener('focus', () => {
        for (const other of nodes) other.tabIndex = other === node ? 0 : -1;
        detail.textContent = caption;
      });
      node.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        const next = nodes[index + (event.key === 'ArrowLeft' ? -1 : 1)];
        if (next) { event.preventDefault(); next.focus(); }
      });
      return node;
    });
  }
  renderQuality(parent, quality) {
    const head = parent.createDiv({ cls: 'pfr-chart-heading' });
    head.createEl('h2', { text: '作答表现' });
    const control = head.createDiv({ cls: 'pfr-quality-range', attr: { role: 'group', 'aria-label': '作答统计范围' } });
    const row = parent.createDiv({ cls: 'pfr-quality-row', attr: { 'aria-live': 'polite' } });
    const choices = quality.map(window => [window.days, button(control, '近 ' + window.days + ' 天', () => render(window.days))]);
    const render = days => {
      this.qualityDays = days;
      for (const [value, item] of choices) item.setAttribute('aria-pressed', String(value === days));
      row.empty();
      const { recall: { yes, total } } = quality.find(window => window.days === days);
      const caption = row.createDiv({ cls: 'pfr-quality-caption' });
      caption.createEl('span', { text: '回忆成功率' });
      caption.createEl('strong', { text: total ? percent(yes / total) : '—' });
      const track = row.createDiv({ cls: 'pfr-quality-track', attr: { 'aria-hidden': 'true' } });
      if (total) track.createSpan({ attr: { style: 'width:' + 100 * yes / total + '%' } });
      row.createEl('span', { cls: 'pfr-context', text: total ? yes + ' / ' + total + ' 次自评' : '这段时间还没有自评记录' });
    };
    render(this.qualityDays);
  }
  renderHistory(parent, stats) {
    parent.empty();
    const date = stats.days.find(day => day.key === this.selectedDay);
    const title = parent.createDiv({ cls: 'pfr-chart-heading' });
    title.createEl('h2', { text: date ? dateLabel(date.date) + '的作答' : '最近作答' });
    if (date) button(title, '返回最近', () => { this.selectedDay = null; return this.refresh(); }, false, 'arrow-left');
    const entries = date ? stats.recent.filter(entry => entry.key === date.key) : stats.recent;
    if (!entries.length) {
      parent.createEl('p', { cls: 'pfr-context', text: date ? '这一天没有作答。' : '保存一次作答后，这里就能回到当时的材料。' });
      return;
    }
    const list = parent.createEl('ul', { cls: 'pfr-history-rows' });
    for (const { card, date: reviewedAt } of date ? entries : entries.slice(0, 4)) {
      const row = list.createEl('li', { cls: 'pfr-history-row' });
      row.createEl('time', { text: dateLabel(reviewedAt), attr: { datetime: reviewedAt.toISOString() } });
      if (card) {
        button(row, card.claim || card.question, async () => {
          if (card.poolId) return this.ui.openPool(card.poolId);
          const { vault, workspace } = this.app;
          const file = vault.getAbstractFileByPath(card.file);
          if (!(file instanceof TFile)) throw Error('这条判断所在的笔记已移动，可刷新复习台。');
          await workspace.getLeaf('tab').openFile(file, { active: true });
        });
      } else row.createEl('span', { cls: 'pfr-context', text: '所在笔记已移走或暂不可读' });
    }
  }
}

module.exports = { ReviewDesk, deskType };
