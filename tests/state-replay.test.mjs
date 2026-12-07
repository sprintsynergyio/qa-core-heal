import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rm, runCli, startServer } from './helpers/contract.mjs';

/**
 * State replay: when a locator is absent on a fresh load, heal replays the
 * actions the trace recorded on that page, then applies the same refusal
 * rules. A plan that cannot be replayed, or a step that does not finish,
 * refuses. A fresh-page match is never replayed over.
 */

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { heal } = await import(pathToFileURL(path.join(repoRoot, 'dist', 'heal.js')).href);
const { planFromTraceLines } = await import(pathToFileURL(path.join(repoRoot, 'dist', 'adapters', 'playwright-js', 'trace-actions.js')).href);

function line(event) {
  return JSON.stringify(event);
}

function snapshot(pageId, frameUrl) {
  return line({ type: 'frame-snapshot', snapshot: { isMainFrame: true, pageId, frameUrl } });
}

function before(callId, method, params, pageId = 'page@1', className = 'Frame') {
  return line({ type: 'before', callId, class: className, method, pageId, params });
}

function after(callId, error) {
  return line(error ? { type: 'after', callId, error } : { type: 'after', callId });
}

const PAGE = 'page@1';
const URL = 'http://127.0.0.1:9/toast.html';

test('a click recorded before the failing locator is the replay plan', () => {
  const plan = planFromTraceLines([
    before('g', 'goto', { url: '/', timeout: 0, waitUntil: 'load' }),
    after('g'),
    snapshot(PAGE, URL),
    before('c', 'click', { selector: 'internal:role=button[name="Show notice"i]', strict: true, timeout: 0 }),
    after('c'),
    before('f', 'click', { selector: '#toast-savd', strict: true, timeout: 0 }),
  ]);
  assert.deepEqual(plan, {
    steps: [{ method: 'click', selector: 'internal:role=button[name="Show notice"i]' }],
  });
});

test('page.evaluate blocks the plan instead of inventing the call', () => {
  const plan = planFromTraceLines([
    snapshot(PAGE, URL),
    before('e', 'evaluateExpression', { expression: '() => document.body.innerHTML = "<b id=\\"toast-saved\\"></b>"', isFunction: true }),
    after('e'),
    before('f', 'click', { selector: '#toast-savd' }),
  ]);
  assert.deepEqual(plan.steps, []);
  assert.match(plan.blocked, /cannot replay Frame\.evaluateExpression/);
  assert.match(plan.blocked, /refusing to guess/);
});

test('a reload drops actions from before it, and an index selectOption is refused', () => {
  const reloaded = planFromTraceLines([
    snapshot(PAGE, URL),
    before('a', 'click', { selector: '#earlier' }),
    after('a'),
    before('r', 'reload', {}),
    after('r'),
    before('b', 'click', { selector: '#show-toast' }),
    after('b'),
    before('f', 'fill', { selector: '#toast-savd', value: 'x' }),
  ]);
  assert.deepEqual(reloaded.steps, [{ method: 'click', selector: '#show-toast' }]);

  const indexed = planFromTraceLines([
    snapshot(PAGE, URL),
    before('s', 'selectOption', { selector: '#color', options: [{ index: 1 }] }),
    after('s'),
    before('f', 'click', { selector: '#toast-savd' }),
  ]);
  assert.deepEqual(indexed.steps, []);
  assert.match(indexed.blocked, /index/);
});

test('an unknown call, a frame action, and more than 40 steps each block the plan', () => {
  const unknown = planFromTraceLines([
    snapshot(PAGE, URL),
    before('k', 'fastForward', { ticks: 1000 }, PAGE, 'Clock'),
    after('k'),
    before('f', 'click', { selector: '#toast-savd' }),
  ]);
  assert.match(unknown.blocked, /Clock\.fastForward/);

  const framed = planFromTraceLines([
    snapshot(PAGE, URL),
    before('i', 'click', { selector: 'internal:control=enter-frame >> #show-toast' }),
    after('i'),
    before('f', 'click', { selector: '#toast-savd' }),
  ]);
  assert.match(framed.blocked, /frame/);

  const lines = [snapshot(PAGE, URL)];
  for (let i = 0; i < 41; i++) {
    lines.push(before(`c${i}`, 'click', { selector: `#step-${i}` }));
    lines.push(after(`c${i}`));
  }
  lines.push(before('f', 'click', { selector: '#toast-savd' }));
  const many = planFromTraceLines(lines);
  assert.deepEqual(many.steps, []);
  assert.match(many.blocked, /more than 40/);
});

function writeSpec(dir, source) {
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  const spec = path.join(dir, 'tests', 'toast.spec.ts');
  fs.writeFileSync(spec, source);
  return spec;
}

const TOAST_HTML = `<!doctype html><html><body>
<button id="show-toast" type="button">Show notice</button>
<div id="host"></div>
<script>
document.getElementById('show-toast').addEventListener('click', () => {
  document.getElementById('host').innerHTML = '<div id="toast-saved" role="status">Order saved</div>';
});
</script>
</body></html>`;

test('a toast typo is refused on a fresh load and healed after the recorded click', async () => {
  const server = await startServer(TOAST_HTML);
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(repoRoot, '.tmp-test-'));
  const spec = writeSpec(dir, `import { test } from '@playwright/test';
test('opens the toast', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Show notice' }).click();
  await page.locator('#toast-savd').click();
});
`);
  const target = {
    selector: "locator('#toast-savd')",
    url: `${base}/`,
    test: 'opens the toast',
    locations: [{ file: spec, line: 5 }],
  };
  try {
    const closed = await heal({ specPaths: [spec], baseUrl: base, write: false, targets: [target] });
    assert.equal(closed.locators[0].status, 'refused');
    assert.match(closed.locators[0].reason, /state-dependent/);

    const opened = await heal({
      specPaths: [spec], baseUrl: base, write: false,
      targets: [{ ...target, statePlan: { steps: [{ method: 'click', selector: 'internal:role=button[name="Show notice"i]' }] } }],
    });
    assert.equal(opened.locators[0].status, 'healed', opened.locators[0].reason);
    assert.match(opened.locators[0].new, /#toast-saved/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two matches after replay are refused, and a step that does not complete is not probed', async () => {
  const html = `<!doctype html><html><body>
<button id="show-toast" type="button">Show notice</button>
<div id="host"></div>
<script>
document.getElementById('show-toast').addEventListener('click', () => {
  document.getElementById('host').innerHTML = '<div id="toast-saved" role="status">Order saved</div><div id="toast-saver" role="status">Order saver</div>';
});
</script>
</body></html>`;
  const server = await startServer(html);
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(repoRoot, '.tmp-test-'));
  const spec = writeSpec(dir, `import { test } from '@playwright/test';
test('opens two toasts', async ({ page }) => {
  await page.goto('/');
  await page.locator('#show-toast').click();
  await page.locator('#toast-save').click();
});
`);
  const common = {
    specPaths: [spec], baseUrl: base, write: false,
    targets: [{
      selector: "locator('#toast-save')",
      url: `${base}/`,
      test: 'opens two toasts',
      locations: [{ file: spec, line: 5 }],
    }],
  };
  try {
    const ambiguous = await heal({
      ...common,
      targets: [{ ...common.targets[0], statePlan: { steps: [{ method: 'click', selector: '#show-toast' }] } }],
    });
    assert.equal(ambiguous.locators[0].status, 'refused', ambiguous.locators[0].reason);
    assert.match(ambiguous.locators[0].reason, /ambiguous/);
    assert.match(ambiguous.locators[0].reason, /refusing to guess/);

    const partial = await heal({
      ...common,
      targets: [{
        ...common.targets[0],
        statePlan: { steps: [{ method: 'click', selector: '#missing-opener' }, { method: 'click', selector: '#show-toast' }] },
      }],
    });
    assert.equal(partial.locators[0].status, 'refused', partial.locators[0].reason);
    assert.match(partial.locators[0].reason, /did not complete/);
    assert.match(partial.locators[0].reason, /refusing to guess/);
    assert.equal(partial.locators[0].new, null);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a blocked plan refuses, and a fresh-page match is not replayed away', async () => {
  const html = `<!doctype html><html><body>
<label for="quantity">Quantity</label><input id="quantity" type="text" />
<button id="remove" type="button">Remove</button>
<script>
document.getElementById('remove').addEventListener('click', () => {
  document.getElementById('quantity').remove();
});
</script>
</body></html>`;
  const server = await startServer(html);
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(repoRoot, '.tmp-test-'));
  const spec = writeSpec(dir, `import { test } from '@playwright/test';
test('types the quantity', async ({ page }) => {
  await page.goto('/');
  await page.locator('#quantiy').fill('3');
});
`);
  try {
    const kept = await heal({
      specPaths: [spec], baseUrl: base, write: false,
      targets: [{
        selector: "locator('#quantiy')",
        url: `${base}/`,
        test: 'types the quantity',
        locations: [{ file: spec, line: 4 }],
        statePlan: { steps: [{ method: 'click', selector: '#remove' }] },
      }],
    });
    assert.equal(kept.locators[0].status, 'healed', kept.locators[0].reason);
    assert.match(kept.locators[0].new, /#quantity/);

    const blockedSpec = writeSpec(dir, `import { test } from '@playwright/test';
test('needs evaluate', async ({ page }) => {
  await page.goto('/');
  await page.locator('#toast-savd').click();
});
`);
    const blocked = await heal({
      specPaths: [blockedSpec], baseUrl: base, write: false,
      targets: [{
        selector: "locator('#toast-savd')",
        url: `${base}/`,
        test: 'needs evaluate',
        locations: [{ file: blockedSpec, line: 4 }],
        statePlan: { steps: [], blocked: 'cannot replay Frame.evaluateExpression; refusing to guess the page state' },
      }],
    });
    assert.equal(blocked.locators[0].status, 'refused');
    assert.match(blocked.locators[0].reason, /cannot replay Frame\.evaluateExpression/);
    assert.equal(blocked.locators[0].new, null);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a real Playwright trace of a toast typo heals, and an evaluate trace refuses', { timeout: 120000 }, async () => {
  const server = await startServer(TOAST_HTML);
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(repoRoot, '.tmp-test-'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "t", "private": true }\n');
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), `import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests', workers: 1, retries: 0, timeout: 20000,
  use: { actionTimeout: 2500 },
});
`);
  const healable = `import { test } from '@playwright/test';
test('opens the toast', async ({ page }) => {
  await page.goto('${base}/');
  await page.getByRole('button', { name: 'Show notice' }).click();
  await page.locator('#toast-savd').click();
});
`;
  fs.writeFileSync(path.join(dir, 'tests', 'toast.spec.ts'), healable);
  const evaluated = `import { test } from '@playwright/test';
test('evaluate opens the toast', async ({ page }) => {
  await page.goto('${base}/');
  await page.evaluate(() => {
    document.getElementById('host').innerHTML = '<div id="toast-saved" role="status">Order saved</div>';
  });
  await page.locator('#toast-savd').click();
});
`;
  const run = () => runCli(['tests/toast.spec.ts', '-y'], dir);
  try {
    const healed = await run();
    const healedSrc = fs.readFileSync(path.join(dir, 'tests', 'toast.spec.ts'), 'utf8');
    assert.equal(healed.status, 0, `${healed.stdout}\n${healed.stderr}`);
    assert.match(`${healed.stdout}\n${healed.stderr}`, /replaying 1 recorded action/, `${healed.stdout}\n---stderr---\n${healed.stderr}`);
    assert.match(healed.stdout, /re-run passed/);
    assert.match(healedSrc, /#toast-saved/);
    assert.equal(healedSrc.includes('#toast-savd'), false);

    fs.writeFileSync(path.join(dir, 'tests', 'toast.spec.ts'), evaluated);
    const refused = await run();
    const refusedSrc = fs.readFileSync(path.join(dir, 'tests', 'toast.spec.ts'), 'utf8');
    assert.equal(refused.status, 0, `${refused.stdout}\n${refused.stderr}`);
    assert.match(refused.stdout, /evaluateExpression/);
    assert.match(refused.stdout, /refusing to guess/);
    assert.equal(refused.stdout.includes('healed to'), false);
    assert.match(refusedSrc, /#toast-savd/);
  } finally {
    server.close();
    rm(dir);
  }
});
