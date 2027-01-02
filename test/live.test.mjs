// The real thing: a headless Chrome on a spare port, a page served from here, and the CLI.
// Skipped when no Chrome is installed (set CHROME_PATH to point at one).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHROMES = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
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
<form><input name="children" aria-label="Children"><button type="button">Inside</button></form>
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
  assert.match(r.stdout, /button "Inside"/, 'a field named "children" does not hide the form');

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

  // Tabs a script owns: gone however the script ends, unless it says to leave one.
  const pages = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((p) => p.type === 'page').length;
  const script = (body, onLine) => new Promise((resolve) => {
    const code = `import { ownTab, withTab, leaveTabOpen, adoptTab, finishTab, closeOwnTab, newTab, attach, configure, isSignInPage, liveHolds, writeHold, listPages } from ${JSON.stringify(pathToFileURL(path.join(here, '../index.mjs')).href)};
      const url = 'http://${url}';\n${body}`;
    const child = execFile(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, CDP_PORT: PORT } },
      (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr }));
    if (onLine) child.stdout.once('data', () => onLine(child));
  });
  const before = await pages();

  let s = await script(`console.log(await withTab(url, async (cdp) => (await cdp.send('Runtime.evaluate', { expression: 'document.title' })).result.value));`);
  assert.strictEqual(s.stdout.trim(), 'Form', s.stderr);
  assert.strictEqual(await pages(), before, 'withTab closes its tab');

  s = await script(`configure({ onAttach: async (c) => { await c.send('Page.enable'); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.mark = 1' }); } });
    console.log(await withTab(url, async (cdp) => (await cdp.send('Runtime.evaluate', { expression: 'window.mark' })).result.value));`);
  assert.strictEqual(s.stdout.trim(), '1', `onAttach runs before the page's own scripts: ${s.stderr}`);

  s = await script(`await withTab(url, () => { throw new Error('mine'); });`);
  assert.match(s.stderr, /mine/);
  assert.strictEqual(await pages(), before, 'a throw closes it');

  s = await script(`await ownTab(url); await ownTab(url); process.exit(7);`);
  assert.strictEqual(s.status, 7, s.stderr);
  assert.strictEqual(await pages(), before, 'process.exit() closes them');

  s = await script(`await ownTab('http://127.0.0.1:1/').catch((e) => console.log(e.message));`);
  assert.match(s.stdout, /could not open .*ERR_/);
  assert.strictEqual(await pages(), before, 'an address that fails leaves nothing');

  if (process.platform !== 'win32') {   // Windows has no signal another process can send and this one catch
    s = await script(`await ownTab(url); console.log('up'); setInterval(() => {}, 1000);`, (c) => c.kill('SIGTERM'));
    assert.strictEqual(s.status, 143, s.stderr);
    assert.strictEqual(await pages(), before, 'SIGTERM closes it');

    s = await script(`process.on('SIGTERM', () => setTimeout(() => process.exit(5), 50)); await ownTab(url); console.log('up'); setInterval(() => {}, 1000);`, (c) => c.kill('SIGTERM'));
    assert.strictEqual(s.status, 5, 'a program that handles the signal keeps its own ending');
    assert.strictEqual(await pages(), before);
  }

  // Another Chrome port, holds, adopted tabs, and pages left for a person.
  const holds = path.join(tmp, 'holds');
  const shared = `configure({ holdDir: ${JSON.stringify(holds)}, leaveOpen: isSignInPage });\n`;
  const held = () => (fs.existsSync(holds) ? fs.readdirSync(holds).length : 0);

  s = await script(`await ownTab(url, { wait: false }); console.log(JSON.stringify(Object.values(liveHolds()))); process.exit(0);`);
  assert.strictEqual(s.stdout.trim(), '[]', 'no folder, no holds');
  assert.strictEqual(await pages(), before, 'a tab nobody waited for is closed too');

  s = await script(`${shared}await ownTab(url); console.log(Object.values(liveHolds()).length); process.exit(0);`);
  assert.strictEqual(s.stdout.trim(), '1', s.stderr);
  assert.strictEqual(held(), 0, 'the hold goes with the tab');
  assert.strictEqual(await pages(), before);

  s = await script(`const seen = []; configure({ onOwn: (id, port) => seen.push('own ' + port), onLetGo: (id, port) => seen.push('let go ' + port) });
    const t = await ownTab(url); await closeOwnTab(t.id); await closeOwnTab(t.id); console.log(seen.join(', '));`);
  assert.strictEqual(s.stdout.trim(), `own ${PORT}, let go ${PORT}`, s.stderr);

  s = await script(`${shared}adoptTab(await newTab(url));`);
  assert.strictEqual(await pages(), before, 'an adopted tab is closed');

  s = await script(`${shared}const t = await newTab(url); writeHold(t.id, { pid: ${process.pid} }); adoptTab(t); await closeOwnTab(t.id); console.log(t.id);`);
  assert.strictEqual(await pages(), before + 1, 'a tab another live process holds is only used');
  await fetch(`http://127.0.0.1:${PORT}/json/close/${s.stdout.trim()}`);

  s = await script(`${shared}await ownTab(url + 'login'); await ownTab(url);`);
  assert.match(s.stdout, /LEFT OPEN for a person/);
  let left = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((p) => p.url.endsWith('/login'));
  assert.strictEqual(left.length, 1, 'the sign-in page stays, the other goes');
  assert.strictEqual(await pages(), before + 1);
  await fetch(`http://127.0.0.1:${PORT}/json/close/${left[0].id}`);

  s = await script(`${shared}await finishTab((await ownTab(url + 'login')).id); await finishTab((await ownTab(url)).id);`);
  left = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((p) => p.url.endsWith('/login'));
  assert.strictEqual(left.length, 1, s.stderr);
  assert.strictEqual(await pages(), before + 1, 'finishTab leaves the sign-in page only');
  await fetch(`http://127.0.0.1:${PORT}/json/close/${left[0].id}`);

  // CDP_PORT names a port with nothing on it: only { port } reaches the browser.
  s = await new Promise((resolve) => execFile(process.execPath, ['--input-type=module', '-e', `import { ownTab, listPages } from ${JSON.stringify(pathToFileURL(path.join(here, '../index.mjs')).href)};
    await ownTab('http://${url}', { port: ${PORT} }); console.log((await listPages({ port: ${PORT} })).length); process.exit(0);`],
  { env: { ...process.env, CDP_PORT: '1' } }, (err, stdout, stderr) => resolve({ stdout, stderr })));
  assert.strictEqual(s.stdout.trim(), String(before + 1), s.stderr);
  assert.strictEqual(await pages(), before, 'closed at exit on its own port');

  s = await script(`await withTab(url, async (cdp) => { await cdp.send('No.such').catch((e) => console.log(e.cdp.code)); cdp.on('closed', () => console.log('closed')); });`);
  assert.match(s.stdout, /^-\d+\s+closed/, s.stderr);

  s = await script(`leaveTabOpen((await ownTab(url)).id);`);
  assert.strictEqual(s.status, 0, s.stderr);
  assert.strictEqual(await pages(), before + 1, 'a tab left on purpose stays');
});
