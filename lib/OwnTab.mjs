// Open a tab, use it, always close it.
//
// A tab over CDP belongs to nobody: when the script that opened it ends, Chrome keeps it. A `finally`
// is not enough, because process.exit(), Ctrl+C and a kill all skip it, and in a Chrome that runs for
// weeks the leftovers add up (47 open tabs, one in use, on the machine this came from). So a tab opened
// here is closed when the process ends, whatever ends it. Only kill -9 (on Windows, any kill from
// another process) and a power cut escape.
//
// What a project can add, with configure(): `holdDir` says which process is on which tab (Holds.mjs), and
// `leaveOpen` names the pages that are left for a person when the process ends (isSignInPage, say).

import { spawnSync } from 'node:child_process';
import { PORT, attach, closeTab, listPages, newTab } from './Cdp.mjs';
import { config } from './Config.mjs';
import { dropHold, holderOf, writeHold } from './Holds.mjs';

const owned = new Map();   // tab id -> { port, close }: closed at exit, or only held
const asked = new Map();   // blank address -> port: asked for and not yet answered, and a busy Chrome may open it late
let blanks = 0;
let hooked = false;

/** A blank page's address that names the process that asked for it, so a tab whose owner has gone is known at sight. */
export const markedBlank = (pid = process.pid) => `about:blank#tab-${pid}-${++blanks}`;
export const blankOwner = (url) => Number((/^about:blank#tab-(\d+)-/.exec(String(url || '')) || [])[1]) || null;

/** Is this a sign-in, two-factor, CAPTCHA or consent page? One a person has to finish, by its address. */
export function isSignInPage(url) {
  const u = String(url || '');
  if (/^https?:\/\/([a-z0-9-]+\.)*(accounts\.google\.com|appleid\.apple\.com|idmsa\.apple\.com)([/:?#]|$)/i.test(u)) return true;
  return /log[-_]?in|sign[-_]?in|challenge|captcha|consent|checkpoint|two[-_]?factor|(^|[/.?=&#_-])(2fa|mfa|otp|verify)([/.?=&#_-]|$)/i.test(u);
}

const say = (id, url) => console.log(`  tab ${String(id).slice(0, 8)} is LEFT OPEN for a person (a sign-in or challenge page): ${String(url).split('?')[0]}`);

// Run by a second Node, because an 'exit' handler may not wait for anything asynchronous.
const ASK = `
const paths = JSON.parse(process.argv[1]);
Promise.allSettled(paths.map(([port, p]) => fetch('http://127.0.0.1:' + port + p, { signal: AbortSignal.timeout(8000) }).then((r) => r.text())))
  .then((all) => process.stdout.write(JSON.stringify(all.map((r) => r.value ?? null)), () => process.exit(0)));`;
function askSync(paths) {
  const r = spawnSync(process.execPath, ['--input-type=commonjs', '-e', ASK, JSON.stringify(paths)], { encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'], timeout: 12000, windowsHide: true });
  try { return JSON.parse(r.stdout); } catch { return paths.map(() => null); }
}

/** Close every tab this process owns (or leave it: `leaveOpen`), now and synchronously. Runs by itself when the process ends. */
export function closeOwnTabsSync() {
  const tabs = [...owned].map(([id, t]) => ({ id, ...t }));
  const late = [...asked].map(([url, port]) => ({ url, port }));
  owned.clear();
  asked.clear();
  for (const t of tabs) letGo(t.id, t.port);
  const closing = tabs.filter((t) => t.close);
  if (!closing.length && !late.length) return;

  const pages = new Map();   // port -> its pages, or null when Chrome did not answer
  const ports = [...new Set([...(config.leaveOpen ? closing : []), ...late].map((t) => t.port))];
  if (ports.length) {
    askSync(ports.map((port) => [port, '/json/list'])).forEach((text, i) => {
      try { pages.set(ports[i], JSON.parse(text)); } catch { pages.set(ports[i], null); }
    });
  }
  const close = [];
  for (const { id, port } of closing) {
    if (config.leaveOpen) {
      const page = pages.get(port)?.find((p) => p.id === id);
      if (!page) continue;   // closed already; or the page cannot be read, and a sign-in may be on it
      if (config.leaveOpen(page.url)) { say(id, page.url); continue; }
    }
    close.push([port, `/json/close/${id}`]);
  }
  for (const { url, port } of late) for (const p of pages.get(port) || []) if (p.url === url) close.push([port, `/json/close/${p.id}`]);
  if (close.length) askSync(close);
}

function hook() {
  if (hooked) return;
  hooked = true;
  process.on('exit', closeOwnTabsSync);
  // A signal's default ending skips 'exit'. When the program handles the signal itself, the ending is its to choose.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ['SIGALRM', 142]]) {
    try { process.on(signal, () => { if (process.listenerCount(signal) === 1) process.exit(code); }); } catch { /* not on this system */ }
  }
}

function take(id, port, close = true) {
  hook();
  owned.set(id, { port: Number(port), close });
  writeHold(id);
  try { config.onOwn?.(id, Number(port)); } catch { /* a record that fails must not stop the run */ }
}
function letGo(id, port) {
  dropHold(id);
  try { config.onLetGo?.(id, Number(port)); } catch { /* as above */ }
}

/** Take a tab some other way opened as this process's own: closed when the process ends. */
export function own(id, { port = PORT } = {}) { take(id, port); }

/**
 * Use a tab that is already open. Closed at exit like an owned one, unless another live process holds it: then it is
 * only used. Returns the tab.
 */
export function adoptTab(tab, { port = PORT } = {}) {
  const other = holderOf(tab.id);
  if (other && other.pid !== process.pid) { hook(); owned.set(tab.id, { port: Number(port), close: false }); } else take(tab.id, port);
  return tab;
}

/**
 * Open a tab that is closed when this process ends. Resolves when the page's HTML has been read (DOMContentLoaded).
 * Rejects, and closes the tab, when the page cannot be reached or takes longer than `timeout` ms.
 * `wait: false` resolves as soon as the tab exists, whatever the page goes on to do.
 * Returns Chrome's own description of the tab: `id`, `webSocketDebuggerUrl` and so on.
 */
export async function ownTab(url = 'about:blank', { timeout = 30000, wait = true, port = PORT } = {}) {
  hook();
  // Opened blank, under an address only this process uses: a tab that Chrome opens after we stopped waiting can
  // still be told from everyone else's, and closed at exit.
  const marked = wait || url === 'about:blank';
  const at = marked ? markedBlank() : url;
  if (marked) asked.set(at, port);   // never a real address: someone else may have that page open
  const tab = await newTab(at, { port });
  take(tab.id, port);
  asked.delete(at);
  if (!wait || url === 'about:blank') return tab;
  let cdp = null;
  try {
    cdp = await attach(tab.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await goTo(cdp, url, timeout);
  } catch (e) {
    await closeOwnTab(tab.id);
    throw e;
  } finally {
    cdp?.close();
  }
  return { ...tab, url };
}

async function goTo(cdp, url, timeout) {
  let timer;
  const read = new Promise((resolve, reject) => {
    cdp.on('Page.domContentEventFired', resolve);
    timer = setTimeout(() => reject(new Error(`${url} was not read within ${timeout / 1000}s`)), timeout);
  });
  try {
    const opened = cdp.send('Page.navigate', { url }, { timeout }).then((r) => {
      if (r.errorText) throw new Error(`could not open ${url}: ${r.errorText}`);
    });
    await Promise.all([opened, read]);
  } finally {
    clearTimeout(timer);
  }
}

/** Close one owned tab now. A tab this process does not own, or only uses, is left alone. */
export async function closeOwnTab(id) {
  const t = owned.get(id);
  if (!t) return;
  if (t.close) await closeTab(id, { port: t.port });
  owned.delete(id);
  letGo(id, t.port);
}

/** As closeOwnTab, but a page that `leaveOpen` names is left for a person, and a line says so. */
export async function finishTab(id) {
  const t = owned.get(id);
  if (t?.close && config.leaveOpen) {
    const page = (await listPages({ port: t.port }).catch(() => [])).find((p) => p.id === id);
    if (page && config.leaveOpen(page.url)) { leaveTabOpen(id); say(id, page.url); return; }
  }
  await closeOwnTab(id);
}

/** Leave an owned tab open after this process ends, on purpose: a sign-in for a person to finish, say. `why` is printed. */
export function leaveTabOpen(id, why) {
  const t = owned.get(id);
  owned.delete(id);
  letGo(id, t?.port ?? PORT);
  if (why) console.log(`  tab ${String(id).slice(0, 8)} is LEFT OPEN: ${why}`);
}

/** Open a tab, run `fn(cdp, tab)` on it, and close it whatever `fn` does. Returns what `fn` returned. */
export async function withTab(url, fn, options) {
  const tab = await ownTab(url, options);
  let cdp = null;
  try {
    cdp = await attach(tab.webSocketDebuggerUrl);
    return await fn(cdp, tab);
  } finally {
    cdp?.close();
    await closeOwnTab(tab.id);
  }
}
