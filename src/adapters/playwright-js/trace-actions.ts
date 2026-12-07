import type { ReplayStep, StatePlan } from '../../state-plan.js';
import { readTraceZip } from './report.js';

/**
 * The actions a Playwright trace recorded on the failure page before the
 * failing locator. Heal replays these on a fresh load so a toast, modal,
 * or menu that the test opened is present when the repair is checked.
 *
 * The list is the trace, not a guess. An action heal cannot repeat
 * (page.evaluate, a file chooser, a drag, a frame, an unknown call) blocks
 * the whole plan. A navigation that reloads the failure page drops the
 * actions that came before it, because those actions are no longer part of
 * the page the test failed on.
 */

const RELEVANT = new Set(['Frame', 'Page', 'Locator', 'ElementHandle', 'Keyboard', 'Mouse', 'JSHandle', 'Touchscreen']);
/** BrowserContext calls that change the page. newPage and the rest are ignored. */
const CONTEXT_BLOCK = new Set([
  'route', 'unroute', 'routeFromHAR', 'addInitScript', 'setExtraHTTPHeaders',
  'addCookies', 'grantPermissions', 'setGeolocation', 'setOffline', 'setStorageState',
]);
const IGNORE = new Set([
  'Browser', 'BrowserContext', 'BrowserType', 'Test', 'Tracing', 'Selectors',
  'Android', 'Electron', 'WebSocket', 'CDPSession', 'Worker', 'AndroidDevice',
]);
const SKIP = new Set([
  'waitForSelector', 'waitForTimeout', 'waitForFunction', 'waitForLoadState', 'waitForURL', 'waitForNavigation',
  'textContent', 'innerText', 'innerHTML', 'getAttribute', 'inputValue', 'isVisible', 'isEnabled', 'isDisabled',
  'isChecked', 'isEditable', 'isHidden', 'count', 'boundingBox', 'screenshot', 'title', 'content',
  'allInnerTexts', 'allTextContents', 'highlight', 'blur', 'ariaSnapshot',
  'querySelector', 'querySelectorAll', 'locator', 'frameLocator', 'contentFrame', 'getByRole', 'getByText',
  'getByLabel', 'getByPlaceholder', 'getByAltText', 'getByTitle', 'getByTestId',
  'url', 'isClosed', 'setDefaultTimeout', 'setDefaultNavigationTimeout', 'owner', 'page',
]);
const POINTER = new Set(['click', 'dblclick', 'tap', 'hover']);
const MODIFIERS = new Set(['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift']);
const BUTTONS = new Set(['left', 'right', 'middle']);
const KNOWN_PARAM = new Set([
  'timeout', 'strict', 'trial', 'noWaitAfter', 'delay', 'force', 'selector',
  'button', 'modifiers', 'position', 'clickCount', 'value', 'values', 'options',
  'key', 'text', 'checked',
]);
/** More than this and a prefix would be a guess about which actions matter. */
const MAX_STEPS = 40;

interface SeenAction {
  className: string;
  method: string;
  params: Record<string, unknown>;
  pageId: string;
  url: string | null;
  failed: boolean;
}

function pageKey(url: string): string | null {
  try {
    const x = new URL(url);
    return x.origin + x.pathname.replace(/\/+$/, '') + x.search;
  } catch {
    return null;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function unsafeMethod(method: string): boolean {
  return method.startsWith('eval')
    || method === 'dispatchEvent'
    || method === 'setInputFiles'
    || method === 'dragTo'
    || method === 'drop'
    || method === 'setContent'
    || method === 'addScriptTag'
    || method === 'addStyleTag'
    || method === 'route'
    || method === 'unroute'
    || method === 'addInitScript';
}

function blockReason(className: string, method: string): string {
  return `cannot replay ${className}.${method}; refusing to guess the page state`;
}

function unknownParams(params: Record<string, unknown>): boolean {
  return Object.keys(params).some((key) => !KNOWN_PARAM.has(key));
}

function pointerExtras(params: Record<string, unknown>, step: ReplayStep): string | null {
  if (params.force === true) step.force = true;
  else if (params.force !== undefined && params.force !== false) return 'force';
  if (params.button !== undefined) {
    if (typeof params.button !== 'string' || !BUTTONS.has(params.button)) return 'button';
    if (params.button !== 'left') step.button = params.button as ReplayStep['button'];
  }
  if (params.clickCount !== undefined) {
    if (typeof params.clickCount !== 'number' || !Number.isInteger(params.clickCount) || params.clickCount < 1) return 'clickCount';
    if (params.clickCount !== 1) step.clickCount = params.clickCount;
  }
  if (params.modifiers !== undefined) {
    if (!Array.isArray(params.modifiers) || params.modifiers.some((m) => typeof m !== 'string' || !MODIFIERS.has(m))) return 'modifiers';
    if (params.modifiers.length > 0) step.modifiers = params.modifiers as ReplayStep['modifiers'];
  }
  if (params.position !== undefined) {
    const pos = params.position;
    if (!isRecord(pos) || typeof pos.x !== 'number' || typeof pos.y !== 'number' || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return 'position';
    step.position = { x: pos.x, y: pos.y };
  }
  return null;
}

function selectorStep(method: ReplayStep['method'], params: Record<string, unknown>, extra?: (step: ReplayStep) => string | null): ReplayStep | string {
  if (unknownParams(params)) return 'an option heal does not replay';
  if (params.trial === true) return '';
  if (typeof params.selector !== 'string' || params.selector.length === 0) return 'a recorded action has no selector';
  if (params.selector.includes('enter-frame') || params.selector.includes('>>')) return 'an action inside a frame';
  const step: ReplayStep = { method, selector: params.selector };
  const bad = pointerExtras(params, step);
  if (bad) return bad;
  const more = extra?.(step);
  if (more) return more;
  return step;
}

/**
 * One recorded call, classified. `reset` drops actions from before a
 * reload of the failure page. An empty string means "skip this call".
 */
function interpret(className: string, method: string, params: Record<string, unknown>): ReplayStep | '' | 'reset' | string {
  if (className === 'Keyboard') {
    if (unknownParams(params)) return 'an option heal does not replay';
    if (method === 'press' || method === 'down' || method === 'up') {
      if (typeof params.key !== 'string' || params.key.length === 0) return 'a keyboard action has no key';
      const name = method === 'press' ? 'keyboard-press' : method === 'down' ? 'keyboard-down' : 'keyboard-up';
      return { method: name, key: params.key };
    }
    if (method === 'type' || method === 'insertText') {
      if (typeof params.text !== 'string') return 'a keyboard action has no text';
      return { method: method === 'type' ? 'keyboard-type' : 'keyboard-insertText', value: params.text };
    }
    return blockReason(className, method);
  }
  if (className === 'Mouse' || className === 'Touchscreen') return blockReason(className, method);
  if (method === 'goto' || method === 'reload') return 'reset';
  if (method === 'goBack' || method === 'goForward') return blockReason(className, method);
  if (unsafeMethod(method)) return blockReason(className, method);
  if (SKIP.has(method)) return '';
  if (POINTER.has(method)) {
    const step = selectorStep(method as ReplayStep['method'], params);
    return step;
  }
  if (method === 'fill') {
    return selectorStep('fill', params, (step) => {
      if (typeof params.value !== 'string') return 'a fill has no text value';
      step.value = params.value;
      return null;
    });
  }
  if (method === 'type') {
    return selectorStep('type', params, (step) => {
      const text = typeof params.text === 'string' ? params.text : typeof params.value === 'string' ? params.value : null;
      if (text === null) return 'a type action has no text';
      step.value = text;
      return null;
    });
  }
  if (method === 'press') {
    return selectorStep('press', params, (step) => {
      if (typeof params.key !== 'string' || params.key.length === 0) return 'a press has no key';
      step.key = params.key;
      return null;
    });
  }
  if (method === 'check' || method === 'uncheck' || method === 'focus' || method === 'clear' || method === 'scrollIntoViewIfNeeded') {
    return selectorStep(method, params);
  }
  if (method === 'setChecked') {
    return selectorStep('setChecked', params, (step) => {
      if (typeof params.checked !== 'boolean') return 'setChecked has no boolean value';
      step.checked = params.checked;
      return null;
    });
  }
  if (method === 'selectOption') {
    return selectorStep('selectOption', params, (step) => {
      const values = selectValues(params);
      if (typeof values === 'string') return values;
      if (values.length === 1 && !values[0]!.startsWith('{')) step.value = values[0];
      else step.values = values;
      return null;
    });
  }
  return blockReason(className, method);
}

function selectValues(params: Record<string, unknown>): string[] | string {
  const out: string[] = [];
  const push = (item: unknown): string | null => {
    if (typeof item === 'string') { out.push(item); return null; }
    if (!isRecord(item)) return 'a select option is not a string';
    if (typeof item.value === 'string') { out.push(item.value); return null; }
    if (typeof item.label === 'string') { out.push(item.label); return null; }
    if (typeof item.index === 'number' && Number.isInteger(item.index)) { out.push(`{index:${item.index}}`); return null; }
    return 'a select option has no value, label, or index';
  };
  if (Array.isArray(params.values)) {
    for (const item of params.values) {
      const bad = push(item);
      if (bad) return bad;
    }
  } else if (typeof params.value === 'string') out.push(params.value);
  else if (Array.isArray(params.options)) {
    for (const item of params.options) {
      const bad = push(item);
      if (bad) return bad;
    }
  } else if (isRecord(params.options)) {
    const bad = push(params.options);
    if (bad) return bad;
  } else return 'a selectOption has no values';
  if (out.length === 0) return 'a selectOption has no values';
  if (out.some((v) => v.startsWith('{index:'))) return 'a selectOption uses an index, which is a position, not an identity';
  return out;
}

function actionsFromLines(lines: string[]): SeenAction[] {
  const urlByPage = new Map<string, string>();
  const open = new Map<string, SeenAction>();
  const ordered: SeenAction[] = [];
  for (const line of lines) {
    if (!line.includes('"type"')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (event.type === 'frame-snapshot' && isRecord(event.snapshot)) {
      const snap = event.snapshot;
      if (snap.isMainFrame === false) continue;
      const pageId = typeof snap.pageId === 'string' ? snap.pageId : '';
      const frameUrl = snap.frameUrl;
      if (pageId && typeof frameUrl === 'string' && /^https?:\/\//.test(frameUrl)) urlByPage.set(pageId, frameUrl);
      continue;
    }
    if (event.type === 'before' && typeof event.callId === 'string' && typeof event.class === 'string' && typeof event.method === 'string') {
      const pageId = typeof event.pageId === 'string' ? event.pageId : '';
      const action: SeenAction = {
        className: event.class,
        method: event.method,
        params: isRecord(event.params) ? event.params : {},
        pageId,
        url: pageId ? urlByPage.get(pageId) ?? null : null,
        failed: false,
      };
      open.set(event.callId, action);
      ordered.push(action);
      continue;
    }
    if (event.type === 'after' && typeof event.callId === 'string') {
      const action = open.get(event.callId);
      if (!action) continue;
      open.delete(event.callId);
      if (event.error !== undefined) action.failed = true;
    }
  }
  for (const action of open.values()) action.failed = true;
  return ordered;
}

/** Build a replay plan from the newline-delimited trace events. */
export function planFromTraceLines(lines: string[]): StatePlan {
  const ordered = actionsFromLines(lines);
  const cut = ordered.find((action) => action.failed && (RELEVANT.has(action.className) || action.className === 'BrowserContext'));
  if (!cut) return { steps: [] };
  const failureKey = cut.url ? pageKey(cut.url) : null;
  if (!failureKey) return { steps: [] };

  const steps: ReplayStep[] = [];
  for (const action of ordered) {
    if (action === cut) break;
    if (action.failed) continue;
    if (IGNORE.has(action.className)) {
      if (CONTEXT_BLOCK.has(action.method) || unsafeMethod(action.method)) {
        return { steps: [], blocked: blockReason(action.className, action.method) };
      }
      continue;
    }
    if (!RELEVANT.has(action.className)) {
      return { steps: [], blocked: blockReason(action.className, action.method) };
    }
    if (action.pageId !== cut.pageId) continue;
    const key = action.url ? pageKey(action.url) : null;
    if (key !== failureKey) continue;
    const interpreted = interpret(action.className, action.method, action.params);
    if (interpreted === '') continue;
    if (interpreted === 'reset') {
      steps.length = 0;
      continue;
    }
    if (typeof interpreted === 'string') {
      const reason = interpreted.startsWith('cannot replay') ? interpreted : `cannot replay ${action.className}.${action.method} (${interpreted}); refusing to guess the page state`;
      return { steps: [], blocked: reason };
    }
    steps.push(interpreted);
    if (steps.length > MAX_STEPS) {
      return { steps: [], blocked: `the trace has more than ${MAX_STEPS} actions before the failure; refusing to guess which ones to replay` };
    }
  }
  return { steps };
}

/** Read a Playwright trace zip and return the replay plan. Null when the zip cannot be read. */
export function traceStatePlan(zipPath: string): StatePlan | null {
  const entries = readTraceZip(zipPath);
  if (!entries) return null;
  const names = [...entries.keys()].filter((name) => name.endsWith('.trace') && name !== 'test.trace').sort();
  const lines: string[] = [];
  for (const name of names) lines.push(...entries.get(name)!.toString('utf8').split('\n'));
  return planFromTraceLines(lines);
}
