/**
 * A recorded action the probe can replay before it looks for a repair.
 *
 * Playwright fills this from a trace. The probe replays it only when the
 * element is absent on a fresh load of the failure page. An empty step
 * list means the trace had nothing to replay. `blocked` means the trace
 * contains an action heal will not invent, so the step list is ignored.
 */

export type ReplayMethod =
  | 'click'
  | 'dblclick'
  | 'tap'
  | 'hover'
  | 'fill'
  | 'press'
  | 'type'
  | 'check'
  | 'uncheck'
  | 'setChecked'
  | 'selectOption'
  | 'focus'
  | 'clear'
  | 'scrollIntoViewIfNeeded'
  | 'keyboard-press'
  | 'keyboard-type'
  | 'keyboard-down'
  | 'keyboard-up'
  | 'keyboard-insertText';

export interface ReplayStep {
  method: ReplayMethod;
  /** Engine selector copied from the trace. Keyboard steps omit it. */
  selector?: string;
  value?: string;
  values?: string[];
  checked?: boolean;
  key?: string;
  button?: 'left' | 'right' | 'middle';
  modifiers?: Array<'Alt' | 'Control' | 'ControlOrMeta' | 'Meta' | 'Shift'>;
  position?: { x: number; y: number };
  clickCount?: number;
  force?: boolean;
}

export interface StatePlan {
  steps: ReplayStep[];
  /**
   * Why the recorded actions cannot be replayed. When this is set, `steps`
   * is empty and the probe must not guess a locator from the closed page.
   */
  blocked?: string;
}
