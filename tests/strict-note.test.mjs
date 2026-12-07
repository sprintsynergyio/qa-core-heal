import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * A strict mode violation whose extra matches are created by the test's
 * own clicks is reproduced from the trace, then refused. The page shows
 * several elements and a position would be a guess, so the reason names
 * them and nothing is healed. A failure with no recorded action before it
 * stays a plain not-found, with no strict note.
 */

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cliJs = path.join(repoRoot, 'dist', 'cli.js');

const PAGE = `<html><body>
<button id="add">Add item</button>
<ul id="list"></ul>
<script>
  document.getElementById('add').addEventListener('click', () => {
    const li = document.createElement('li');
    li.className = 'row-item';
    li.textContent = 'Item';
    document.getElementById('list').appendChild(li);
  });
</script>
</body></html>`;

test('a strict violation reproduced by recorded clicks is refused with the candidates named', async () => {
  const server = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGE);
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(repoRoot, '.tmp-test-'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "strict-note-repro", "private": true, "type": "module" }');
  fs.writeFileSync(path.join(dir, 'tests/a.spec.ts'), `import { test } from '@playwright/test';
test('opens the added item', async ({ page }) => {
  await page.goto(${JSON.stringify(base + '/')});
  await page.locator('#add').click();
  await page.locator('#add').click();
  await page.locator('.row-item').click({ timeout: 2000 });
});
`);
  try {
    const { stdout, stderr } = await new Promise((resolve) => {
      const child = spawn('node', [cliJs, 'tests/a.spec.ts', '--base-url', base, '--dry-run'], { cwd: dir });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('close', (code) => resolve({ status: code, stdout: out, stderr: err }));
    });
    assert.match(stderr, /replaying 2 recorded action/, `expected the two clicks to be replayed:\n${stderr}`);
    assert.match(stdout, /locator matches 2 elements identical by accessible name/, `expected a positional refusal:\n${stdout}`);
    assert.match(stdout, /cannot be recovered safely/);
    assert.match(stdout, /candidates: li \/ li/);
    assert.doesNotMatch(stdout, /healed to/);
    assert.equal(fs.readFileSync(path.join(dir, 'tests/a.spec.ts'), 'utf8').includes(".locator('.row-item')"), true);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a plain not-found refusal carries no strict note', async () => {
  const server = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body><h1>Home</h1></body></html>');
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(repoRoot, '.tmp-test-'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "strict-note-negative", "private": true, "type": "module" }');
  fs.writeFileSync(path.join(dir, 'tests/a.spec.ts'), `import { test } from '@playwright/test';
test('clicks the missing item', async ({ page }) => {
  await page.goto(${JSON.stringify(base + '/')});
  await page.locator('.row-item').click({ timeout: 2000 });
});
`);
  try {
    const { stdout } = await new Promise((resolve) => {
      const child = spawn('node', [cliJs, 'tests/a.spec.ts', '--base-url', base, '--dry-run'], { cwd: dir });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', (code) => resolve({ status: code, stdout: out }));
    });
    assert.match(stdout, /not found on route/);
    assert.doesNotMatch(stdout, /strict mode violation/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
