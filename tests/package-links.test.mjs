import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './helpers/contract.mjs';

/**
 * The published 0.7.2 package still points repository, homepage, and bugs
 * at the old GitHub org. This test keeps the next publish from shipping the
 * old org links or the old LinkedIn slug.
 *
 * The company X handle stays @sprintsynergyhq on purpose. Only the GitHub
 * org links and the LinkedIn slug moved, so the X handle is not banned here.
 */

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const pkgText = JSON.stringify(pkg);
const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

const BANNED = [
  'github.com/sprintsynergyhq',
  'raw.githubusercontent.com/sprintsynergyhq',
  'sdet-muhammadusman',
];

test('package.json repository, homepage, and bugs point at sprintsynergyio', () => {
  assert.equal(pkg.homepage, 'https://github.com/sprintsynergyio/qa-core-heal#readme');
  assert.equal(pkg.bugs.url, 'https://github.com/sprintsynergyio/qa-core-heal/issues');
  assert.equal(pkg.repository.url, 'git+https://github.com/sprintsynergyio/qa-core-heal.git');
  assert.equal(pkg.contributors[0].url, 'https://linkedin.com/in/sardar-usman');
  for (const banned of BANNED) assert.equal(pkgText.includes(banned), false, `package.json contains ${banned}`);
});

test('the README uses the new GitHub org and LinkedIn slug, and keeps the X handle', () => {
  for (const banned of BANNED) assert.equal(readme.includes(banned), false, `README contains ${banned}`);
  assert.match(readme, /https:\/\/github\.com\/sprintsynergyio\/qa-core-heal/);
  assert.match(readme, /https:\/\/linkedin\.com\/in\/sardar-usman/);
  assert.match(readme, /https:\/\/x\.com\/sprintsynergyhq/);
  assert.equal(readme.includes('x.com/sprintsynergyio'), false, 'the X handle did not change');
});
