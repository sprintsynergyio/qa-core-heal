import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './helpers/contract.mjs';

/**
 * The published 0.7.2 package still points repository, homepage, and bugs
 * at sprintsynergyhq. Main already corrected those three fields. This test
 * keeps the next publish from shipping the old org, the old X handle, or
 * the old LinkedIn slug.
 */

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

test('package.json repository, homepage, and bugs point at sprintsynergyio', () => {
  assert.equal(pkg.homepage, 'https://github.com/sprintsynergyio/qa-core-heal#readme');
  assert.equal(pkg.bugs.url, 'https://github.com/sprintsynergyio/qa-core-heal/issues');
  assert.equal(pkg.repository.url, 'git+https://github.com/sprintsynergyio/qa-core-heal.git');
  assert.equal(pkg.contributors[0].url, 'https://linkedin.com/in/sardar-usman');
  assert.equal(JSON.stringify(pkg).includes('sprintsynergyhq'), false);
  assert.equal(JSON.stringify(pkg).includes('sdet-muhammadusman'), false);
});

test('the README links use sprintsynergyio and sardar-usman', () => {
  assert.equal(readme.includes('sprintsynergyhq'), false);
  assert.equal(readme.includes('sdet-muhammadusman'), false);
  assert.match(readme, /https:\/\/github\.com\/sprintsynergyio\/qa-core-heal/);
  assert.match(readme, /https:\/\/x\.com\/sprintsynergyio/);
  assert.match(readme, /https:\/\/linkedin\.com\/in\/sardar-usman/);
});
