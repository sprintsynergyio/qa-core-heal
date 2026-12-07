import { spawnSync } from 'node:child_process';
import { decide, hasTrackedChanges } from './decide.mjs';

/**
 * Run the test command. When it fails, run qa-core-heal --yes.
 * Open a pull request only for repairs the re-run verified.
 * Exit 0 when the suite passed or nothing was healable, unless
 * fail-on-unhealed is true. Exit 1 when heal errors, the tree was
 * already dirty, or the pull request could not be opened.
 */

const BOT_NAME = 'github-actions[bot]';
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

function defaultSpawn(command, args, options) {
  const env = options.env ? { ...process.env, ...options.env } : process.env;
  return spawnSync(command, args, {
    cwd: options.cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    shell: options.shell === true,
  });
}

function text(result, key) {
  const value = result?.[key];
  return typeof value === 'string' ? value : '';
}

function ok(result) {
  return (result?.status ?? 1) === 0;
}

export function runHealAction(options = {}) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const spawn = options.spawn ?? defaultSpawn;
  const log = options.log ?? ((line) => console.log(line));
  const git = (args) => spawn('git', args, { cwd });

  const testCommand = env.INPUT_TEST_COMMAND ?? 'npx playwright test';
  const specs = (env.INPUT_SPECS ?? 'tests').trim() || 'tests';
  const failOnUnhealed = env.INPUT_FAIL_ON_UNHEALED === 'true';
  const prefix = env.INPUT_BRANCH_PREFIX ?? 'heal/';
  const token = env.INPUT_TOKEN || env.GITHUB_TOKEN || '';
  const runId = env.GITHUB_RUN_ID || 'local';
  const attempt = env.GITHUB_RUN_ATTEMPT || '1';

  const before = git(['status', '--porcelain']);
  if (!ok(before)) {
    log('git status failed, so no pull request was opened');
    return 1;
  }
  if (hasTrackedChanges(text(before, 'stdout'))) {
    log('the worktree already had tracked changes, so no pull request was opened');
    return 1;
  }

  let testsStatus = null;
  if (testCommand.trim().length > 0) {
    log(`running tests: ${testCommand}`);
    const tests = spawn('bash', ['-lc', testCommand], { cwd });
    testsStatus = tests.status ?? 1;
    if (testsStatus === 0) {
      log('tests passed, nothing to heal');
      return 0;
    }
    const mid = git(['status', '--porcelain']);
    if (!ok(mid) || hasTrackedChanges(text(mid, 'stdout'))) {
      log('the test command changed tracked files, so no pull request was opened');
      return 1;
    }
    log('tests failed, running qa-core-heal');
  }

  const heal = spawn('npx', ['--no-install', 'qa-core-heal', specs, '--yes', '--json'], { cwd });
  let healJson = null;
  const healOut = text(heal, 'stdout').trim();
  if (healOut.length > 0) {
    try {
      healJson = JSON.parse(healOut);
    } catch {
      healJson = null;
    }
  }
  const diff = text(git(['diff', '--']), 'stdout');
  const decision = decide({ testsStatus, healJson, diff, dirtyBefore: false, testsDirty: false, failOnUnhealed });
  if (decision.action !== 'pr') {
    log(decision.reason);
    return decision.exitCode;
  }
  if (!token) {
    log('verified repairs are in the worktree, but no token was available to open a pull request');
    return 1;
  }

  const branch = `${prefix}${runId}-${attempt}`.replace(/[^A-Za-z0-9._/-]+/g, '-');
  const names = text(git(['diff', '--name-only']), 'stdout').split('\n').map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) {
    log('nothing healable, no pull request opened');
    return failOnUnhealed ? 1 : 0;
  }
  const identity = git(['config', 'user.name']);
  if (!ok(identity) || text(identity, 'stdout').trim().length === 0) {
    git(['config', 'user.name', BOT_NAME]);
    git(['config', 'user.email', BOT_EMAIL]);
  }
  if (!ok(git(['checkout', '-b', branch]))) {
    log(`could not create branch ${branch}`);
    return 1;
  }
  if (!ok(git(['add', '--', ...names]))) {
    log('could not stage the verified repairs');
    return 1;
  }
  if (!ok(git(['commit', '-m', 'fix: apply verified locator repairs']))) {
    log('could not commit the verified repairs');
    return 1;
  }
  if (!ok(git(['push', '--set-upstream', 'origin', branch]))) {
    log(`could not push ${branch}`);
    return 1;
  }
  const stat = text(git(['show', '--stat', '--format=', 'HEAD']), 'stdout').trim();
  const patch = text(git(['show', '--format=', 'HEAD']), 'stdout');
  const included = patch.split('\n').length <= 200;
  const body = [
    'qa-core-heal verified these locator repairs by re-running the tests that were failing.',
    '',
    'A repair is in this pull request only because that re-run passed. A refusal, or a repair the re-run did not verify, does not open a pull request.',
    '',
    '```',
    stat,
    '```',
    '',
    included ? '```diff\n' + patch.trim() + '\n```' : 'The full diff is in the commit.',
    '',
  ].join('\n');
  const pr = spawn('gh', ['pr', 'create', '--title', 'fix: verified locator repairs', '--body', body, '--head', branch], {
    cwd,
    env: { GH_TOKEN: token },
  });
  if (!ok(pr)) {
    log('the branch was pushed, but opening the pull request failed');
    return 1;
  }
  log(`opened a pull request with ${decision.verified} verified repair(s) on ${branch}`);
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith('run.mjs')) process.exitCode = runHealAction();
