// SPDX-License-Identifier: MPL-2.0
const marker = 'data-pfr-gamepad-selected';
const gamepadDefaults = Object.freeze({ up: 12, down: 13, left: 14, right: 15,
  confirm: 0, clear: 1, hint: 2, skip: 4, pause: 3, source: 5, share: 8 });
const gamepadActionNames = Object.freeze({ up: '向上选档', down: '向下选档', left: '向左选档', right: '向右选档',
  confirm: '翻面或确认评分', clear: '取消选档', hint: '看提示', skip: '先跳过', pause: '暂停卡片或留待核', source: '看摘录或原笔记', share: '分享这张卡' });
const buttonNames = ['下方键', '右侧键', '左侧键', '上方键', '左肩键', '右肩键', '左扳机', '右扳机',
  '左菜单键', '右菜单键', '左摇杆按下', '右摇杆按下', '方向上', '方向下', '方向左', '方向右'];
const directionActions = new Set(['up', 'down', 'left', 'right']);
const actionNames = Object.keys(gamepadDefaults);
const editable = 'input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"], [role="textbox"]';
const visible = element => element?.isConnected && !element.closest('[hidden], [inert], [aria-hidden="true"]')
  && element.getClientRects().length > 0;
const actionable = element => visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
const validButton = index => Number.isInteger(index) && index >= 0 && index < buttonNames.length;

function gamepadButtonName(index) { return validButton(index) ? buttonNames[index] : ''; }

function gamepadBindings(value) {
  if (!value || typeof value !== 'object') return gamepadDefaults;
  const indices = actionNames.map(action => value[action]);
  if (!indices.every(validButton) || new Set(indices).size !== indices.length) return gamepadDefaults;
  return Object.fromEntries(actionNames.map((action, i) => [action, indices[i]]));
}

function remapGamepadButton(bindings, action, index) {
  if (!Object.hasOwn(gamepadDefaults, action) || !validButton(index) || bindings[action] === index) return null;
  const displaced = actionNames.find(name => bindings[name] === index);
  return { values: { ...bindings, ...(displaced ? { [displaced]: bindings[action] } : {}), [action]: index }, displaced };
}

function stickInput(pad) {
  const x = pad.axes[0] || 0, y = pad.axes[1] || 0;
  const distance = Math.max(Math.abs(x), Math.abs(y));
  const direction = distance < 0.58 ? null
    : Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down');
  return { direction, neutral: distance < 0.36 };
}

function moveSelection(controls, before, direction) {
  if (!controls.includes(before)) return controls[0];
  const origin = before.getBoundingClientRect();
  const horizontal = direction === 'left' || direction === 'right';
  const sign = direction === 'up' || direction === 'left' ? -1 : 1;
  let nearest = before, score = Infinity;
  for (const control of controls) {
    if (control === before) continue;
    const rect = control.getBoundingClientRect();
    const x = rect.x + rect.width / 2 - (origin.x + origin.width / 2);
    const y = rect.y + rect.height / 2 - (origin.y + origin.height / 2);
    const along = (horizontal ? x : y) * sign, across = Math.abs(horizontal ? y : x);
    if (along < 1 || (horizontal && across > Math.min(rect.height, origin.height) / 2)) continue;
    const distance = along + across * 2;
    if (distance >= score) continue;
    nearest = control;
    score = distance;
  }
  return nearest;
}

function watchGamepad(modal, { active, reset, sample, onStatus }) {
  const container = modal.containerEl;
  const doc = container?.ownerDocument;
  const view = doc?.defaultView;
  if (typeof view?.navigator?.getGamepads !== 'function' || typeof view.requestAnimationFrame !== 'function') {
    onStatus?.('unsupported');
    return () => {};
  }

  let frame, stopped = false, device, status;
  const report = result => {
    if (status === result) return;
    status = result;
    onStatus?.(result);
  };
  const topModal = () => doc.hasFocus() && !doc.hidden && !modal.closed && visible(container)
    && [...doc.querySelectorAll('.modal-container')].filter(visible).at(-1) === container;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    view.cancelAnimationFrame(frame);
    doc.removeEventListener('visibilitychange', reset);
    for (const event of ['blur', 'focus', 'gamepaddisconnected']) view.removeEventListener(event, reset);
    reset();
  };

  function poll() {
    if (stopped) return;
    frame = view.requestAnimationFrame(poll);
    if (!topModal() || !active()) { reset(); return; }

    let connected;
    try { connected = Array.from(view.navigator.getGamepads()).filter(pad => pad && pad.connected !== false); }
    catch (_) { report('unsupported'); stop(); return; }
    const pad = connected.find(sample => sample.mapping === 'standard' && sample.index === device)
      || connected.find(sample => sample.mapping === 'standard');
    if (!pad) {
      device = undefined;
      reset();
      report(connected.length ? 'unsupported' : 'waiting');
      return;
    }
    if (device !== pad.index) { device = pad.index; reset(); }
    report('ready');
    sample(pad);
  }

  doc.addEventListener('visibilitychange', reset);
  for (const event of ['blur', 'focus', 'gamepaddisconnected']) view.addEventListener(event, reset);
  report('waiting');
  frame = view.requestAnimationFrame(poll);
  return stop;
}

function reviewGamepad(modal, { enabled = () => true, isBusy = () => false, bindings = () => undefined,
  reveal, ratings, hint, skip, pause, source, share, onStatus } = {}) {
  if (!enabled()) return { reset() {}, stop() {} };
  let selected, armed = false, previousBindings;
  let mapping = gamepadDefaults;
  const select = control => {
    if (control === selected) return;
    selected?.removeAttribute(marker);
    selected = control;
    if (selected) {
      selected.setAttribute(marker, 'true');
      selected.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  };
  const reset = () => { select(undefined); armed = false; };
  const triggers = { hint, skip, pause, source, share };
  const stop = watchGamepad(modal, { onStatus, reset, active: () => enabled() && !isBusy()
    && !modal.containerEl?.ownerDocument?.activeElement?.closest(editable), sample });

  function sample(pad) {
    const custom = bindings();
    if (previousBindings !== custom) {
      previousBindings = custom;
      mapping = gamepadBindings(custom);
      reset();
    }

    const actions = actionNames.filter(action => pad.buttons[mapping[action]]?.pressed);
    const stick = stickInput(pad);
    if (!actions.length && stick.neutral) { armed = true; return; }
    if (!armed || (!actions.length && !stick.direction)) return;
    if (stick.direction && !actions.includes(stick.direction)) actions.push(stick.direction);
    // A fresh gesture follows a neutral frame, including after an ambiguous chord.
    armed = false;
    if (actions.length !== 1) return;
    const action = actions[0];
    const allRatings = ratings?.() ?? [];
    const choices = Array.from(allRatings).filter(actionable);
    if (selected && !choices.includes(selected)) select(undefined);

    if (action === 'clear') select(undefined);
    else if (action === 'confirm') {
      const control = allRatings.length ? selected : reveal?.();
      if (actionable(control)) { reset(); control.click(); }
    } else if (directionActions.has(action)) select(moveSelection(choices, selected, action));
    else {
      const target = triggers[action]?.();
      const control = target?.tagName === 'DETAILS' ? target.querySelector('summary') : target;
      if (actionable(control)) { reset(); control.click(); }
    }
  }
  return { reset, stop };
}

function captureGamepadButton(modal, { onButton, onStatus }) {
  let armed = false;
  const stop = watchGamepad(modal, { active: () => true, reset: () => { armed = false; }, onStatus, sample(pad) {
    const pressed = Array.from(pad.buttons).flatMap((button, index) => button.pressed ? [index] : []);
    if (!pressed.length && stickInput(pad).neutral) { armed = true; return; }
    if (!armed) return;
    armed = false;
    if (pressed.length === 1 && validButton(pressed[0]) && stickInput(pad).neutral) {
      stop();
      onButton(pressed[0]);
    }
  } });
  return stop;
}

module.exports = { reviewGamepad, gamepadDefaults, gamepadActionNames, gamepadButtonName, gamepadBindings,
  remapGamepadButton, captureGamepadButton };
