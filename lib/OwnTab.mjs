// Open a tab, use it, always close it.
//
// A tab over CDP belongs to nobody: when the script that opened it ends, Chrome keeps it. A `finally`
// is not enough, because process.exit(), Ctrl+C and a kill all skip it, and in a Chrome that runs for
// weeks the leftovers add up (47 open tabs, one in use, on the machine this came from). So a tab opened
// here is closed when the process ends, whatever ends it. Only kill -9 (on Windows, any kill from
// another process) and a power cut escape.

import { spawnSync } from 'node:child_process';
import { ORIGIN, attach, closeTab, newTab } from './Cdp.mjs';

const owned = new Set();   // tab ids to close at exit
const asked = new Set();   // blank addresses asked for and not yet answered: a busy Chrome may open them late
let blanks = 0;
let hooked = false;

// Run by a second Node, because an 'exit' handler may not wait for anything asynchronous.
const CLOSER = `
const [origin, ids, late] = JSON.parse(process.argv[1]);
const get = (p) => fetch(origin + p, { signal: AbortSignal.timeout(4000) });
(async () => {
  const pages = late.length ? await (await get('/json/list')).json() : [];
  const all = [...ids, ...pages.filter((p) => late.includes(p.url)).map((p) => p.id)];
  await Promise.allSettled(all.map((id) => get('/json/close/' + id)));
})().catch(() => {}).finally(() => process.exit(0));`;

/** Close every tab this process owns, now and synchronously. Runs by itself when the process ends. */
export function closeOwnTabsSync() {
  if (!owned.size && !asked.size) return;
  const job = JSON.stringify([ORIGIN, [...owned], [...asked]]);
  owned.clear();
  asked.clear();
  spawnSync(process.execPath, ['--input-type=commonjs', '-e', CLOSER, job], { stdio: 'ignore', timeout: 10000, windowsHide: true });
}

function hook() {
  if (hooked) return;
  hooked = true;
  process.on('exit', closeOwnTabsSync);
  // A signal's default ending skips 'exit'. When the program handles the signal itself, the ending is its to choose.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(signal, () => { if (process.listenerCount(signal) === 1) process.exit(code); });
  }
}

/**
 * Open a tab that is closed when this process ends. Resolves when the page's HTML has been read (DOMContentLoaded).
 * Rejects, and closes the tab, when the page cannot be reached or takes longer than `timeout` ms.
 * Returns Chrome's own description of the tab: `id`, `webSocketDebuggerUrl` and so on.
 */
export async function ownTab(url = 'about:blank', { timeout = 30000 } = {}) {
  hook();
  // Opened blank, under an address only this process uses: a tab that Chrome opens after we stopped waiting can
  // still be told from everyone else's, and closed at exit.
  const blank = `about:blank#own-tab-${process.pid}-${++blanks}`;
  asked.add(blank);
  const tab = await newTab(blank);
  owned.add(tab.id);
  asked.delete(blank);
  if (url === 'about:blank') return tab;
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

/** Close one owned tab now. A tab this process does not own is left alone. */
export async function closeOwnTab(id) {
  if (!owned.has(id)) return;
  await closeTab(id);
  owned.delete(id);
}

/** Leave an owned tab open after this process ends, on purpose: a sign-in for a person to finish, say. */
export function leaveTabOpen(id) {
  owned.delete(id);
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
