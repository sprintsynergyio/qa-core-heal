/**
 * Whether a nightly heal opens a pull request.
 * No git and no network: the runner applies whatever this returns.
 *
 * A pull request is opened only when at least one repair was applied,
 * the re-run verified it, and the worktree diff is not empty.
 * A refusal, a revert, or a passing suite opens nothing.
 */

export function decide(input) {
  const testsStatus = input.testsStatus;
  const healJson = input.healJson;
  const diff = typeof input.diff === 'string' ? input.diff.trim() : '';
  const failOnUnhealed = input.failOnUnhealed === true;

  if (input.dirtyBefore) {
    return { action: 'fail', exitCode: 1, reason: 'the worktree already had tracked changes, so no pull request was opened' };
  }
  if (input.testsDirty) {
    return { action: 'fail', exitCode: 1, reason: 'the test command changed tracked files, so no pull request was opened' };
  }
  if (testsStatus === 0) {
    return { action: 'skip', exitCode: 0, reason: 'tests passed, nothing to heal' };
  }
  if (healJson == null || typeof healJson !== 'object' || Array.isArray(healJson)) {
    return { action: 'fail', exitCode: 1, reason: 'heal did not return JSON, so no pull request was opened' };
  }
  if (typeof healJson.error === 'string' && healJson.error.length > 0) {
    return { action: 'fail', exitCode: 1, reason: `heal failed: ${healJson.error}` };
  }
  const verdicts = Array.isArray(healJson.verdicts) ? healJson.verdicts : [];
  const verified = verdicts.filter((v) => v && v.healApplied === true && v.verified === true && v.reverted !== true);
  if (verified.length === 0 || diff.length === 0) {
    return {
      action: 'no-pr',
      exitCode: failOnUnhealed ? 1 : 0,
      reason: 'nothing healable, no pull request opened',
      verified: 0,
    };
  }
  return { action: 'pr', exitCode: 0, reason: 'verified repairs', verified: verified.length };
}

/** True when git status --porcelain shows a tracked change. Untracked files do not count. */
export function hasTrackedChanges(porcelain) {
  return String(porcelain).split('\n').some((line) => {
    if (line.length < 2) return false;
    return line.slice(0, 2) !== '??';
  });
}
