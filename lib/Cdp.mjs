// Chrome's DevTools port, one tab at a time.
//
// Raw CDP on a single target, never playwright's connectOverCDP: that attaches to every page in
// the browser, and the Chrome on the port is often shared with other automation (an AI bridge, another
// agent) whose tabs are mid-task. Everything here addresses one target id.

import { openSocket } from './MiniWs.mjs';
import { config } from './Config.mjs';

export const PORT = Number(process.env.CDP_PORT || 9222);
export const ORIGIN = `http://127.0.0.1:${PORT}`;

// A refused connection says which Chrome was missing, where fetch only says "fetch failed".
const http = async (path, { port = PORT, ...init } = {}) => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(8000), ...init }).catch((e) => {
  if (e?.name === 'TimeoutError') throw e;
  throw new Error(`no Chrome answering on :${port} (${e?.cause?.code || e?.message}): ${config.startHint}, or set CDP_PORT to the port it uses`);
});

// Each of these takes `{ port }` for a Chrome other than CDP_PORT's.

/** Is a Chrome listening? Resolves to its /json/version, or null. */
export async function browserInfo({ port = PORT, timeout = 3000 } = {}) {
  try {
    const r = await http('/json/version', { port, signal: AbortSignal.timeout(timeout) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export async function listPages({ port = PORT, timeout = 8000 } = {}) {
  return (await (await http('/json/list', { port, signal: AbortSignal.timeout(timeout) })).json()).filter((t) => t.type === 'page');
}

/**
 * Open a tab. PUT, not GET — current Chrome answers a GET with a plain-text refusal.
 * The wait is long because giving up does not cancel it: a busy Chrome opens the tab later all the same.
 */
export async function newTab(url, { port = PORT } = {}) {
  const r = await http(`/json/new?${encodeURIComponent(url)}`, { port, method: 'PUT', signal: AbortSignal.timeout(45000) });
  if (!r.ok) throw new Error(`could not open a tab on :${port} (HTTP ${r.status})`);
  return r.json();
}

export async function closeTab(id, { port = PORT } = {}) {
  await http(`/json/close/${id}`, { port }).catch(() => {});
}

/**
 * A session on one websocket endpoint.
 *
 *   const cdp = await attach(target.webSocketDebuggerUrl);
 *   await cdp.send('Page.enable');
 *   cdp.on('Page.javascriptDialogOpening', (params) => …);
 *   cdp.on('closed', () => …);      the connection ended, whoever ended it
 *   cdp.close();
 *
 * A command Chrome refuses rejects, with its reply's `error` as the error's `cdp`. `{ timeout: 0 }` waits for ever.
 */
export async function attach(wsUrl, { timeout = 15000 } = {}) {
  const sock = await openSocket(wsUrl, { timeout });
  let nextId = 0;
  const waits = new Map();
  const listeners = new Map();
  let closed = false;

  sock.onMessage = (text) => {
    let d;
    try { d = JSON.parse(text); } catch { return; }
    if (d.id && waits.has(d.id)) {
      const { resolve, reject, timer, method } = waits.get(d.id);
      waits.delete(d.id);
      clearTimeout(timer);
      if (d.error) reject(Object.assign(new Error(`${method}: ${d.error.message}`), { cdp: d.error }));
      else resolve(d.result || {});
    } else if (d.method) {
      for (const fn of listeners.get(d.method) || []) fn(d.params || {});
    }
  };
  sock.onClose = () => {
    closed = true;
    for (const { reject, timer, method } of waits.values()) { clearTimeout(timer); reject(new Error(`${method}: the tab's connection closed`)); }
    waits.clear();
    for (const fn of listeners.get('closed') || []) fn();
  };

  const session = {
    send(method, params = {}, { timeout = 30000 } = {}) {
      if (closed) return Promise.reject(new Error(`${method}: the tab's connection is closed`));
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = timeout && setTimeout(() => {
          if (!waits.has(id)) return;
          waits.delete(id);
          const err = new Error(`${method} timed out after ${Math.round(timeout / 1000)}s`);
          err.timeout = true;
          reject(err);
        }, timeout);
        waits.set(id, { resolve, reject, timer, method });
        sock.send(JSON.stringify({ id, method, params }));
      });
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    close() { if (!closed) { closed = true; sock.close(); } },
  };
  if (config.onAttach) {
    try { await config.onAttach(session); } catch (e) { session.close(); throw e; }
  }
  return session;
}

/**
 * Tabs that `openerId` opened. Asked of the BROWSER endpoint, because /json/list carries no
 * opener: diffing the tab list before and after a click would adopt whatever tab another
 * session happened to open in the same second.
 */
export async function openedBy(openerId) {
  const info = await browserInfo();
  if (!info?.webSocketDebuggerUrl) return [];
  const cdp = await attach(info.webSocketDebuggerUrl);
  try {
    const { targetInfos = [] } = await cdp.send('Target.getTargets', {}, { timeout: 8000 });
    return targetInfos.filter((t) => t.type === 'page' && t.openerId === openerId).map((t) => t.targetId);
  } catch {
    return [];
  } finally {
    cdp.close();
  }
}
