import type { Page } from 'playwright';
import type { ReplayStep } from './state-plan.js';

/**
 * Replay recorded actions on the live page. Each step is the trace's own
 * selector and value. A thrown step means the page is only partly
 * reproduced; the caller discards it and does not probe.
 */

const STEP_TIMEOUT_MS = 5000;

export async function replayRecordedSteps(page: Page, steps: ReplayStep[]): Promise<void> {
  for (const step of steps) await runReplayStep(page, step);
}

async function runReplayStep(page: Page, step: ReplayStep): Promise<void> {
  const timeout = STEP_TIMEOUT_MS;
  if (step.method === 'keyboard-press') {
    await page.keyboard.press(step.key ?? '', { delay: 0 });
    return;
  }
  if (step.method === 'keyboard-down') {
    await page.keyboard.down(step.key ?? '');
    return;
  }
  if (step.method === 'keyboard-up') {
    await page.keyboard.up(step.key ?? '');
    return;
  }
  if (step.method === 'keyboard-type') {
    await page.keyboard.type(step.value ?? '');
    return;
  }
  if (step.method === 'keyboard-insertText') {
    await page.keyboard.insertText(step.value ?? '');
    return;
  }
  const locator = page.locator(step.selector ?? '');
  const pointed = {
    timeout,
    ...(step.force ? { force: true as const } : {}),
    ...(step.position ? { position: step.position } : {}),
  };
  switch (step.method) {
    case 'click':
      await locator.click({
        ...pointed,
        ...(step.button ? { button: step.button } : {}),
        ...(step.modifiers ? { modifiers: step.modifiers } : {}),
        ...(step.clickCount ? { clickCount: step.clickCount } : {}),
      });
      return;
    case 'dblclick':
      await locator.dblclick(pointed);
      return;
    case 'tap':
      await locator.tap(pointed);
      return;
    case 'hover':
      await locator.hover(pointed);
      return;
    case 'fill':
      await locator.fill(step.value ?? '', { timeout, ...(step.force ? { force: true as const } : {}) });
      return;
    case 'type':
      await locator.pressSequentially(step.value ?? '', { timeout });
      return;
    case 'press':
      await locator.press(step.key ?? '', { timeout });
      return;
    case 'check':
      await locator.check({ timeout, ...(step.force ? { force: true as const } : {}) });
      return;
    case 'uncheck':
      await locator.uncheck({ timeout, ...(step.force ? { force: true as const } : {}) });
      return;
    case 'setChecked':
      await locator.setChecked(step.checked === true, { timeout, ...(step.force ? { force: true as const } : {}) });
      return;
    case 'selectOption': {
      const values = step.values ?? (step.value !== undefined ? [step.value] : []);
      await locator.selectOption(values, { timeout, ...(step.force ? { force: true as const } : {}) });
      return;
    }
    case 'focus':
      await locator.focus({ timeout });
      return;
    case 'clear':
      await locator.clear({ timeout });
      return;
    case 'scrollIntoViewIfNeeded':
      await locator.scrollIntoViewIfNeeded({ timeout });
      return;
    default: {
      const never: never = step.method;
      throw new Error(`cannot replay ${String(never)}`);
    }
  }
}
