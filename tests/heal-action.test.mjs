import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, hasTrackedChanges } from '../.github/actions/heal/decide.mjs';
import { runHealAction } from '../.github/actions/heal/run.mjs';

const verified = {
  schemaVersion: 1,
  verdicts: [{ healApplied: true, verified: true, reverted: false, before: "locator('#a')", after: "locator('#b')" }],
  summary: { heals: 1, refusals: 0, nonLocator: 0, errors: 0 },
};
const refused = {
  schemaVersion: 1,
  verdicts: [{ healApplied: false, verified: null, reverted: false }],
  summary: { heals: 0, refusals: 1, nonLocator: 0, errors: 0 },
};

test('tracked porcelain ignores untracked files', () => {
  assert.equal(hasTrackedChanges(''), false);
  assert.equal(hasTrackedChanges('?? test-results/a.png\n'), false);
  assert.equal(hasTrackedChanges(' M tests/a.spec.ts\n'), true);
});

test('a verified diff opens a pull request, and a refusal does not', () => {
  assert.equal(decide({
    testsStatus: 1, healJson: verified, diff: 'diff --git a/t\n', dirtyBefore: false, testsDirty: false, failOnUnhealed: false,
  }).action, 'pr');
  const none = decide({
    testsStatus: 1, healJson: refused, diff: '', dirtyBefore: false, testsDirty: false, failOnUnhealed: false,
  });
  assert.equal(none.action, 'no-pr');
  assert.equal(none.exitCode, 0);
  const failedCheck = decide({
    testsStatus: 1, healJson: refused, diff: '', dirtyBefore: false, testsDirty: false, failOnUnhealed: true,
  });
  assert.equal(failedCheck.exitCode, 1);
  assert.equal(decide({
    testsStatus: 0, healJson: null, diff: '', dirtyBefore: false, testsDirty: false, failOnUnhealed: false,
  }).action, 'skip');
  assert.equal(decide({
    testsStatus: 1, healJson: null, diff: '', dirtyBefore: false, testsDirty: false, failOnUnhealed: false,
  }).exitCode, 1);
  assert.equal(decide({
    testsStatus: 1, healJson: { error: 'could not read the spec' }, diff: '', dirtyBefore: false, testsDirty: false, failOnUnhealed: false,
  }).action, 'fail');
  assert.equal(decide({
    testsStatus: 1, healJson: verified, diff: 'diff\n', dirtyBefore: true, testsDirty: false, failOnUnhealed: false,
  }).action, 'fail');
});

function harness(answers, env) {
  const calls = [];
  const logs = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args: [...args], env: options.env });
    const key = `${command} ${args[0] ?? ''} ${args[1] ?? ''}`.trim();
    const found = answers.find((item) => item.match(command, args));
    if (!found) return { status: 1, stdout: '', stderr: `unexpected ${key}` };
    return { status: found.status ?? 0, stdout: found.stdout ?? '', stderr: found.stderr ?? '' };
  };
  const code = runHealAction({
    env: {
      INPUT_TEST_COMMAND: 'npx playwright test',
      INPUT_SPECS: 'tests',
      INPUT_TOKEN: 'ghs_testtoken',
      GITHUB_RUN_ID: '42',
      GITHUB_RUN_ATTEMPT: '1',
      ...env,
    },
    cwd: '/repo',
    spawn,
    log: (line) => logs.push(line),
  });
  return { code, calls, logs };
}

const clean = { match: (c, a) => c === 'git' && a[0] === 'status', stdout: '' };
const testsFail = { match: (c) => c === 'bash', status: 1, stdout: 'failed' };
const testsPass = { match: (c) => c === 'bash', status: 0, stdout: 'ok' };
const named = { match: (c, a) => c === 'git' && a[0] === 'config', stdout: 'Tester\n' };
const branch = { match: (c, a) => c === 'git' && a[0] === 'checkout' };
const add = { match: (c, a) => c === 'git' && a[0] === 'add' };
const commit = { match: (c, a) => c === 'git' && a[0] === 'commit' };
const push = { match: (c, a) => c === 'git' && a[0] === 'push' };
const show = { match: (c, a) => c === 'git' && a[0] === 'show', stdout: ' tests/a.spec.ts | 1 +\n' };

test('verified repairs are committed and a pull request is requested', () => {
  const { code, calls, logs } = harness([
    clean,
    testsFail,
    clean,
    { match: (c) => c === 'npx', stdout: JSON.stringify(verified) },
    { match: (c, a) => c === 'git' && a[0] === 'diff' && a[1] === '--', stdout: 'diff --git a/tests/a.spec.ts\n+ok\n' },
    { match: (c, a) => c === 'git' && a[0] === 'diff' && a[1] === '--name-only', stdout: 'tests/a.spec.ts\n' },
    named, branch, add, commit, push, show, show,
    { match: (c) => c === 'gh' },
  ]);
  assert.equal(code, 0, logs.join('\n'));
  assert.ok(calls.some((c) => c.command === 'gh' && c.args[0] === 'pr' && c.args.includes('--head') && c.args.includes('heal/42-1')));
  const gh = calls.find((c) => c.command === 'gh');
  assert.equal(gh.args.join(' ').includes('ghs_testtoken'), false);
  assert.equal(logs.join('\n').includes('ghs_testtoken'), false);
  assert.equal(gh.env.GH_TOKEN, 'ghs_testtoken');
  assert.ok(logs.some((line) => line.includes('opened a pull request')));
});

test('a refusal opens no pull request', () => {
  const { code, calls } = harness([
    clean,
    testsFail,
    clean,
    { match: (c) => c === 'npx', stdout: JSON.stringify(refused) },
    { match: (c, a) => c === 'git' && a[0] === 'diff', stdout: '' },
  ]);
  assert.equal(code, 0);
  assert.equal(calls.some((c) => c.command === 'gh'), false);
  assert.equal(calls.some((c) => c.command === 'git' && c.args[0] === 'commit'), false);
});

test('fail-on-unhealed turns a refusal into a failed check and still opens nothing', () => {
  const { code, calls } = harness([
    clean,
    testsFail,
    clean,
    { match: (c) => c === 'npx', stdout: JSON.stringify(refused) },
    { match: (c, a) => c === 'git' && a[0] === 'diff', stdout: '' },
  ], { INPUT_FAIL_ON_UNHEALED: 'true' });
  assert.equal(code, 1);
  assert.equal(calls.some((c) => c.command === 'gh'), false);
});

test('a passing suite does not run heal', () => {
  const { code, calls } = harness([clean, testsPass]);
  assert.equal(code, 0);
  assert.equal(calls.some((c) => c.command === 'npx'), false);
});

test('a dirty worktree, bad heal output, and a failed gh each fail the check', () => {
  const dirty = harness([
    { match: (c, a) => c === 'git' && a[0] === 'status', stdout: ' M tests/a.spec.ts\n' },
  ]);
  assert.equal(dirty.code, 1);
  assert.equal(dirty.calls.some((c) => c.command === 'npx'), false);

  const bad = harness([
    clean,
    testsFail,
    clean,
    { match: (c) => c === 'npx', stdout: 'not json' },
  ]);
  assert.equal(bad.code, 1);
  assert.equal(bad.calls.some((c) => c.command === 'gh'), false);

  const ghFail = harness([
    clean,
    testsFail,
    clean,
    { match: (c) => c === 'npx', stdout: JSON.stringify(verified) },
    { match: (c, a) => c === 'git' && a[0] === 'diff' && a[1] === '--', stdout: 'diff --git a/tests/a.spec.ts\n' },
    { match: (c, a) => c === 'git' && a[0] === 'diff' && a[1] === '--name-only', stdout: 'tests/a.spec.ts\n' },
    named, branch, add, commit, push, show, show,
    { match: (c) => c === 'gh', status: 1, stderr: 'denied' },
  ]);
  assert.equal(ghFail.code, 1);
  assert.ok(ghFail.logs.some((line) => line.includes('opening the pull request failed')));
});

test('no token means the repairs stay uncommitted as a pull request', () => {
  const { code, calls } = harness([
    clean,
    testsFail,
    clean,
    { match: (c) => c === 'npx', stdout: JSON.stringify(verified) },
    { match: (c, a) => c === 'git' && a[0] === 'diff', stdout: 'diff --git a/tests/a.spec.ts\n' },
  ], { INPUT_TOKEN: '', GITHUB_TOKEN: '' });
  assert.equal(code, 1);
  assert.equal(calls.some((c) => c.command === 'git' && c.args[0] === 'commit'), false);
  assert.equal(calls.some((c) => c.command === 'gh'), false);
});
