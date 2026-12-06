// The real thing: a headless Chrome on a spare port, a page served from here, and the CLI.
// Skipped when no Chrome is installed (set CHROME_PATH to point at one).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHROMES = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
const chrome = CHROMES.find((p) => fs.existsSync(p));
const PORT = String(9400 + Math.floor(Math.random() * 400));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-live-'));

const PAGE = `<!doctype html><title>Form</title>
<h1>Sign up</h1>
<label>Email <input name="email"></label>
<button onclick="document.getElementById('out').textContent='saved ' + document.querySelector('[name=email]').value">Save</button>
<button>Open</button><button>Open</button>
<button onclick="document.getElementById('out').textContent = confirm('Really delete?') ? 'deleted' : 'kept'">Delete</button>
<p id="out">nothing yet</p>`;

// Async: a spawnSync would block this process, and with it the page server below.
const run = (...a) => new Promise((resolve) => execFile(process.execPath, [path.join(here, '../bin/chrome-tab.mjs'), ...a, '--session', 'live'],
  { encoding: 'utf8', env: { ...process.env, CDP_PORT: PORT, CHROME_TAB_STATE_DIR: tmp, CHROME_USER_DATA_DIR: path.join(tmp, 'profile') } }, (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })));

test('drives a real page', { skip: chrome ? false : 'no Chrome installed' }, async (t) => {
  const server = http.createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `127.0.0.1:${server.address().port}/`;
  const browser = spawn(chrome, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(tmp, 'profile')}`,
    '--headless=new', '--no-first-run', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-allow-origins=*', 'about:blank'], { stdio: 'ignore' });
  t.after(() => { browser.kill(); server.close(); });
  for (let i = 0; i < 120; i++) {   // up to 30 s: a CI runner starts Chrome slowly
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }

  let r = await run('open', url);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Sign up/);
  assert.match(r.stdout, /button "Save"/);

  r = await run('type', 'Email', 'someone@example.com');
  assert.strictEqual(r.status, 0, r.stderr);
  r = await run('click', 'Save');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match((await run('text')).stdout, /saved someone@example\.com/);

  r = await run('click', 'Open');
  assert.notStrictEqual(r.status, 0, 'two buttons called Open must be an error, not a guess');
  assert.match(r.stderr, /Open/);

  r = await run('click', 'Delete');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Really delete\?/, 'the question is quoted');
  assert.match((await run('text')).stdout, /kept/, 'a confirm is answered no by default');

  r = await run('click', 'Delete', '--accept');
  assert.match((await run('text')).stdout, /deleted/);

  assert.strictEqual((await run('close')).status, 0);
});
