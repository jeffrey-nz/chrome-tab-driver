// A browser tab, driven the way a person drives one: look at it, click what is there, type.
//
// The page-side half is PageLib.mjs; this is the half that holds the mouse and the keyboard.
// Chrome is reached over its DevTools port (Cdp.mjs) and input goes in as real mouse and key
// events, not element.click() — framework components listen for pointer events and ignore the
// synthetic kind.
//
//[[ THIS SESSION OWNS ITS TABS AND NO OTHERS.
//
//   The Chrome on the port is often shared: an AI bridge working in some tabs, other agents
//   driving other sites in others. A driver that adopts "the tab that looks like mine" ends up
//   typing into a sibling session's form, and both report success. So a tab is only ever one this session opened —
//   recorded by target id in the session's state file — or one that such a tab opened itself.
//
//   The tab is NOT closed on exit: every command is a new process and
//   the tab is the thing that persists between them. `nav web close` closes it, and `open` reuses
//   it, so a session holds one tab however many commands it runs. ]]

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as cdp from './Cdp.mjs';
import { pageLib } from './PageLib.mjs';
import { config } from './Config.mjs';
import { parseKey } from './Keys.mjs';
import { NavError, parseTarget, resolveText } from './Targets.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new NavError('no Chrome found — set CHROME_PATH to the browser binary', 3);
  return found;
}

/**
 * Start a Chrome with its DevTools port open, if none is listening.
 *
 * The profile is CHROME_USER_DATA_DIR, else ~/.chrome-tab-driver/chrome-profile: sign in once
 * there and every later session has those sign-ins. Point it at browser-ai-bridge's profile
 * (~/.browser-ai-bridge/chrome-profile) to share one browser with it. Whoever starts second attaches to whoever started first.
 */
export async function startBrowser({ headless = false } = {}) {
  const up = await cdp.browserInfo();
  if (up) return { already: true, browser: up.Browser };
  const profile = process.env.CHROME_USER_DATA_DIR
    ? path.resolve(process.env.CHROME_USER_DATA_DIR)
    : config.profileDir || path.join(os.homedir(), '.chrome-tab-driver', 'chrome-profile');
  fs.mkdirSync(profile, { recursive: true });
  const args = [
    `--remote-debugging-port=${cdp.PORT}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`,
    '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-features=Translate,CalculateNativeWinOcclusion', '--window-size=1366,900',
    ...config.chromeArgs,
  ];
  if (headless) args.push('--headless=new');
  spawn(chromeBinary(), args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const info = await cdp.browserInfo();
    if (info) return { already: false, browser: info.Browser, profile };
  }
  throw new NavError(`Chrome was started but nothing answered on :${cdp.PORT} — is that profile already open in a Chrome without the port?`, 3);
}

/** A URL as a person types one: `example.com`, `localhost:3001`, `intranet.local/admin`. */
export function normalizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) throw new NavError('open what? — give an address', 2);
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[\w.-]+:\d+/.test(s)) return s;
  const host = s.split(/[/:?#]/)[0];
  const plain = host === 'localhost' || /\.(local|test|localhost)$/.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  return `${plain ? 'http' : 'https'}://${s}`;
}

export class WebSurface {
  constructor(state, { accept = false, answer } = {}) {
    this.name = 'web';
    this.state = state;
    this.state.web = this.state.web || { tabs: [] };
    this.web = this.state.web;
    this.cdp = null;
    this.tabId = null;
    this.dialogPolicy = { accept, answer };
    this.dialogs = [];          // what the page asked during this command, and what it was told
  }

  // ── tabs ──────────────────────────────────────────────────────────────────────────────────

  async requireBrowser() {
    if (!(await cdp.browserInfo())) throw new NavError(`no Chrome is listening on :${cdp.PORT} — ${config.startHint}`, 3);
  }

  /** The tab this session is on: the newest one it owns that still exists. */
  async currentTab() {
    await this.requireBrowser();
    const pages = await cdp.listPages();
    this.web.tabs = (this.web.tabs || []).filter((id) => pages.some((p) => p.id === id));
    const id = this.web.tabs[this.web.tabs.length - 1];
    return id ? pages.find((p) => p.id === id) : null;
  }

  async connect() {
    if (this.cdp) return;
    const tab = await this.currentTab();
    if (!tab) throw new NavError(`this session has no tab open — ${config.openHint}`, 3);
    await this.attachTo(tab);
  }

  async attachTo(tab) {
    if (this.cdp) this.cdp.close();
    this.cdp = await cdp.attach(tab.webSocketDebuggerUrl);
    this.tabId = tab.id;
    //[[ A DIALOG IS ANSWERED BY THE COMMAND THAT CAUSED IT, IN THE SAME BREATH.
    //
    //   The first design left an alert/confirm showing and had a later `dialog accept` command
    //   answer it. That cannot work: Chrome hands a JavaScript dialog to the DevTools session
    //   that was attached when it opened, and once that session is gone a new one is told "No
    //   dialog is showing" while the page stays frozen behind it — measured on headless Chrome
    //   154, where the tab then answered nothing at all until it was closed.
    //
    //   So the answer is decided before the click. The default is the one that changes nothing:
    //   a confirm, a prompt and a "leave this page?" are DISMISSED, and the report quotes what
    //   was asked, so saying yes is a deliberate second command with --accept. An alert has only
    //   an OK button and is acknowledged. ]]
    this.cdp.on('Page.javascriptDialogOpening', (p) => {
      const accept = p.type === 'alert' ? true : this.dialogPolicy.accept;
      const params = { accept };
      if (accept && p.type === 'prompt') params.promptText = this.dialogPolicy.answer ?? p.defaultPrompt ?? '';
      this.dialogs.push({ type: p.type, message: p.message, accept });
      this.cdp.send('Page.handleJavaScriptDialog', params).catch(() => {});
    });
    //[[ RETRY THE FIRST CALL . Even on one tab the browser can be
    //   saturated while other automation works in it; the second ask is answered. ]]
    for (let attempt = 1; ; attempt++) {
      try {
        await this.cdp.send('Page.enable', {}, { timeout: 15000 });
        await this.cdp.send('Runtime.enable', {}, { timeout: 15000 });
        break;
      } catch (e) {
        if (attempt >= 3) {
          throw new NavError(`the tab is not answering (${e.message}). A dialog may have opened on it while nothing was attached — \`nav web close\`, then open the page again.`, 3);
        }
        // A dialog that opened with nobody attached. A headed Chrome can still dismiss it.
        await this.cdp.send('Page.handleJavaScriptDialog', { accept: false }, { timeout: 4000 }).catch(() => {});
        await sleep(3000);
      }
    }
    // Lets the page believe it has focus without raising its window over whatever a person, or
    // another tool, has in front. Menus that close on blur stay open; nobody's tab is stolen.
    await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    //[[ A TAB IN A MINIMISED WINDOW HAS NO VIEWPORT. Opened on the desk's Chrome while its
    //   window was minimised, a new tab reported 0×0: every element was "below", `look` listed
    //   nothing, and a click had no point on screen to land on. Nothing was wrong with the page.
    //   So a tab with no size is given one for as long as this command is attached — the
    //   override ends with the connection, which is why it is checked on every attach. ]]
    const size = await this.cdp.send('Runtime.evaluate', { expression: 'innerWidth * innerHeight', returnByValue: true }, { timeout: 8000 }).catch(() => null);
    if (size && !size.result?.value) {
      await this.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
    }
  }

  send(method, params, opts) {
    return this.cdp.send(method, params, opts);
  }

  /** What the page asked during this command, as lines for the report. Empties the list. */
  takeDialogs() {
    const out = this.dialogs.map((d) => {
      const said = `the page ${d.type === 'alert' ? 'said' : 'asked'} (${d.type}): "${clip(d.message || '', 200)}"`;
      if (d.type === 'alert') return `${said} — acknowledged`;
      return d.accept ? `${said} — ACCEPTED` : `${said} — DISMISSED, so nothing was confirmed. To say yes, repeat the command with --accept`;
    });
    this.dialogs = [];
    return out;
  }

  async evaluate(expression, { timeout = 30000 } = {}) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, { timeout });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`page error: ${(d.exception?.description || d.text || 'unknown').split('\n')[0].slice(0, 300)}`);
    }
    return r.result?.value;
  }

  /** Call `window.__nav.<method>(…args)` in the page, installing the library if it is not there. */
  call(method, ...args) {
    return this.evaluate(`(${pageLib})(); window.__nav.${method}(...${JSON.stringify(args)})`);
  }

  /** Wait for the page to load and then to stop changing. Survives the document being replaced. */
  async settle(max = 12000) {
    const started = Date.now();
    await sleep(120);
    while (Date.now() - started < max) {
      try {
        if (await this.evaluate('document.readyState', { timeout: 5000 }) === 'complete') {
          await this.call('settle', 400, 4000);
          return true;
        }
      } catch {
        // a navigation tears the context down mid-call; ask again
      }
      await sleep(250);
    }
    return false;
  }

  close() { if (this.cdp) this.cdp.close(); }

  // ── looking ───────────────────────────────────────────────────────────────────────────────

  async view() {
    await this.connect();
    const v = await this.call('collect');
    const header = [
      `web  "${v.title || '(untitled)'}"`,
      `     ${v.url}`,
      `     ${v.scrollMax > 0 ? `scrolled ${v.scrollY} of ${v.scrollMax}px` : 'fits the window'} · ${v.vw}×${v.vh}`,
    ];
    const notes = [];
    if (v.dialogs.length) header.push(`     ◆ a dialog is open: ${v.dialogs.map((d) => `"${d}"`).join(', ')}`);
    for (const f of v.frames) notes.push(`(a frame from another site cannot be read: ${f} — use \`shot\` and \`click @x,y\`)`);
    return { header, items: v.items, notes };
  }

  async text({ all = false } = {}) {
    await this.connect();
    return this.call('text', all);
  }

  async shot(file, { marks = false } = {}) {
    await this.connect();
    if (marks) { await this.call('collect'); await this.call('marks', true); }
    try {
      let r;
      try {
        r = await this.send('Page.captureScreenshot', { format: 'png' }, { timeout: 12000 });
      } catch (e) {
        if (!e.timeout) throw e;
        // A tab behind another one can decline to paint. Raising it is the one time this does.
        await this.send('Page.bringToFront');
        r = await this.send('Page.captureScreenshot', { format: 'png' }, { timeout: 20000 });
      }
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      return file;
    } finally {
      if (marks) await this.call('marks', false).catch(() => {});
    }
  }

  // ── finding the thing ─────────────────────────────────────────────────────────────────────

  /**
   * A typed target → { n } or { x, y }. A number refers to the last `look` and is NOT re-listed:
   * the element it names is held in the page, so it is that element or nothing. A name is
   * resolved against the page as it is now.
   */
  async resolve(raw) {
    const t = parseTarget(raw);
    if (t.kind === 'point') return { x: t.x, y: t.y, desc: `the point ${t.x},${t.y}` };
    if (t.kind === 'n') return { n: t.n };
    const v = await this.call('collect');
    return { n: resolveText(v.items, t).n };
  }

  /** Where to put the mouse for a target, or a NavError saying why not. */
  async pointFor(raw, { force = false } = {}) {
    await this.connect();
    const t = await this.resolve(raw);
    if (t.x !== undefined) return t;
    const p = await this.call('point', t.n);
    if (p.err === 'stale' || p.err === 'gone') {
      throw new NavError(`[${t.n}] is no longer on the page — the numbers come from the last \`look\`, and the page has changed since. Look again.`);
    }
    if (p.disabled && !force) throw new NavError(`${p.desc} is disabled — it cannot be used yet (\`--force\` clicks it anyway)`);
    if (p.err === 'covered') {
      if (force && p.x !== undefined) return { ...p, n: t.n };
      throw new NavError(`${p.desc} is covered by ${p.by} — deal with that first (close it, or scroll), or \`--force\` to click through`);
    }
    return { ...p, n: t.n };
  }

  // ── acting ────────────────────────────────────────────────────────────────────────────────

  async mouse(x, y, { button = 'left', count = 1 } = {}) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let c = 1; c <= count; c++) {
      await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: c });
      await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: c });
    }
  }

  /** If the click opened a new tab, move to it — that is where a person's eyes go. */
  async followNewTab() {
    const opened = (await cdp.openedBy(this.tabId)).filter((id) => !this.web.tabs.includes(id));
    if (!opened.length) return false;
    this.web.tabs.push(opened[opened.length - 1]);
    const tab = (await cdp.listPages()).find((p) => p.id === opened[opened.length - 1]);
    if (!tab) { this.web.tabs.pop(); return false; }
    await this.attachTo(tab);
    return true;
  }

  async click(raw, { force = false, double = false, right = false } = {}) {
    const p = await this.pointFor(raw, { force });
    await this.mouse(p.x, p.y, { button: right ? 'right' : 'left', count: double ? 2 : 1 });
    await sleep(350);
    const newTab = await this.followNewTab();
    await this.settle();
    return `${double ? 'double-clicked' : right ? 'right-clicked' : 'clicked'} ${p.n ? `[${p.n}] ` : ''}${p.desc}${newTab ? ' — it opened a new tab, now showing' : ''}`;
  }

  async hover(raw) {
    const p = await this.pointFor(raw, { force: true });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await this.settle(4000);
    return `pointer over ${p.n ? `[${p.n}] ` : ''}${p.desc}`;
  }

  async pressKey(spec) {
    const k = parseKey(spec);
    const base = {
      key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: k.modifiers,
      ...(k.commands ? { commands: k.commands } : {}),
    };
    await this.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async key(spec, { times = 1 } = {}) {
    await this.connect();
    for (let i = 0; i < times; i++) { await this.pressKey(spec); await sleep(60); }
    await this.settle(8000);
    return `pressed ${spec}${times > 1 ? ` ×${times}` : ''}`;
  }

  /**
   * Type into a field — the one named, or wherever the caret already is.
   *
   * Clicks the field first (so the page sees what it would see from a person), replaces what was
   * there unless `append`, and READS THE FIELD BACK: a form library is free to reject, reformat
   * or truncate what arrives, and "typed" is only true if the field says so.
   *
   * `secret` (truthy) reports the read-back as a count even when the field is not a password
   * field, as it already is for one.
   */
  async type(raw, text, { append = false, enter = false, force = false, secret = false } = {}) {
    await this.connect();
    let n = null;
    if (raw !== null && raw !== undefined) {
      const p = await this.pointFor(raw, { force });
      await this.mouse(p.x, p.y);
      await sleep(200);
      n = p.n || null;
    }
    const ready = await this.call('prepType', n, append);
    if (ready.err === 'nofocus') throw new NavError('nothing has the caret — name the field: `type <field> "text"`');
    if (ready.err === 'notfield') throw new NavError(`${ready.desc} is not something you can type into`);
    if (ready.err === 'readonly') throw new NavError(`${ready.desc} is read-only`);
    if (ready.err) throw new NavError('that field is no longer on the page — look again');

    if (text === '' && !append) { if (ready.had) await this.pressKey('Backspace'); }
    else await this.send('Input.insertText', { text });
    await sleep(250);

    const got = await this.call('readBack');
    // A password is never echoed: the count is enough to tell "went in" from "did not". Nor is
    // a secret typed into a plain field: the caller can mask the exact value in the report, but
    // not the first 79 characters of a long one that clip() cut, nor what a field kept of it.
    const reads = (s) => (ready.secret || secret ? `${s.length} characters` : `"${clip(s)}"`);
    const same = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
    let verdict;
    if (got === null) verdict = 'could not read the field back';
    else if (append ? got.endsWith(text) : same(got, text)) verdict = `it now holds ${reads(got)}`;
    else verdict = `BUT the field holds ${reads(got)} against ${text.length} characters typed — the page changed or refused it`;

    if (enter) { await this.pressKey('Enter'); await sleep(300); await this.followNewTab(); }
    await this.settle(enter ? 12000 : 5000);
    return `typed into ${ready.desc} — ${verdict}${enter ? ', then Enter' : ''}`;
  }

  async select(raw, option) {
    await this.connect();
    const t = await this.resolve(raw);
    if (!t.n) throw new NavError('select needs a list, not a point on the screen', 2);
    const r = await this.call('select', t.n, option);
    if (r.err === 'notselect') throw new NavError(`${r.desc} is not a native list — click it, look, and click the option you want`);
    if (r.err === 'nooption') throw new NavError(`no option like "${option}" — it offers: ${r.options.join(' | ')}`);
    if (r.err === 'optiondisabled') throw new NavError(`"${option}" is there but disabled`);
    if (r.err) throw new NavError('that list is no longer on the page — look again');
    await this.settle(8000);
    return `chose "${r.chose}" in ${r.desc}`;
  }

  async upload(raw, files) {
    await this.connect();
    for (const f of files) if (!fs.existsSync(f)) throw new NavError(`no such file: ${f}`, 2);
    const t = await this.resolve(raw);
    if (!t.n) throw new NavError('upload needs a file field, not a point on the screen', 2);
    const ok = await this.call('isFileInput', t.n);
    if (ok.err === 'notfile') throw new NavError(`${ok.desc} is not a file field — look for the one with role "file"`);
    if (ok.err) throw new NavError('that field is no longer on the page — look again');
    const ref = await this.send('Runtime.evaluate', { expression: `window.__nav.els[${t.n}].el`, returnByValue: false });
    await this.send('DOM.setFileInputFiles', { files: files.map((f) => path.resolve(f)), objectId: ref.result.objectId });
    await this.settle(8000);
    return `gave ${files.length} file${files.length === 1 ? '' : 's'} to ${ok.desc}`;
  }

  /** Turn the wheel over the page, or over one thing in it — a panel scrolls only under the pointer. */
  async scroll(direction, { over = null, by = null } = {}) {
    await this.connect();
    const dir = String(direction || 'down').toLowerCase();
    const size = await this.evaluate('({ w: innerWidth, h: innerHeight, x: scrollX, y: scrollY })');
    if (dir === 'top' || dir === 'bottom') {
      await this.evaluate(`window.scrollTo(0, ${dir === 'top' ? 0 : '(document.scrollingElement || document.documentElement).scrollHeight'})`);
    } else {
      if (!['up', 'down', 'left', 'right'].includes(dir)) throw new NavError('scroll up, down, left, right, top or bottom', 2);
      let x = size.w / 2;
      let y = size.h / 2;
      if (over) { const p = await this.pointFor(over, { force: true }); x = p.x; y = p.y; }
      const horizontal = dir === 'left' || dir === 'right';
      const amount = (by ? Number(by) : Math.round((horizontal ? size.w : size.h) * 0.8)) * (dir === 'up' || dir === 'left' ? -1 : 1);
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: horizontal ? amount : 0, deltaY: horizontal ? 0 : amount });
    }
    await sleep(450);
    await this.settle(5000);
    const after = await this.evaluate('({ x: scrollX, y: scrollY })');
    const moved = Math.round(Math.abs(after.y - size.y) + Math.abs(after.x - size.x));
    if (moved) return `scrolled ${dir} ${moved}px`;
    return over
      ? `turned the wheel ${dir} over that — the page itself did not move, so check whether the panel did`
      : `the page did not move ${dir} — it is at the end, or the part that scrolls is a panel: \`scroll ${dir} --over <something in it>\``;
  }

  async history(delta) {
    await this.connect();
    const { currentIndex, entries } = await this.send('Page.getNavigationHistory');
    const to = entries[currentIndex + delta];
    if (!to) throw new NavError(delta < 0 ? 'there is nothing to go back to in this tab' : 'there is nothing to go forward to');
    await this.send('Page.navigateToHistoryEntry', { entryId: to.id });
    await this.settle();
    return delta < 0 ? 'went back' : 'went forward';
  }

  async reload() {
    await this.connect();
    await this.send('Page.reload');
    await this.settle();
    return 'reloaded';
  }

  /** Go to an address: in this session's tab if it has one, otherwise in a new tab of its own. */
  async open(raw) {
    const url = normalizeUrl(raw);
    await this.requireBrowser();
    const tab = await this.currentTab();
    if (tab) {
      await this.attachTo(tab);
      const r = await this.send('Page.navigate', { url });
      if (r.errorText) throw new NavError(`could not open ${url}: ${r.errorText}`);
    } else {
      const made = await cdp.newTab(url);
      this.web.tabs.push(made.id);
      await this.attachTo(made);
      // A new tab is "complete" at once — as about:blank, before the address it was opened
      // for has begun to load. Without this the first look after `open` described an empty
      // page (a site whose / redirects before anything renders).
      for (let i = 0; i < 40 && url !== 'about:blank'; i++) {
        const at = await this.evaluate('location.href', { timeout: 5000 }).catch(() => 'about:blank');
        if (at && at !== 'about:blank') break;
        await sleep(250);
      }
    }
    await this.settle(20000);
    return `opened ${url}`;
  }

  /**
   * Take over a tab this session did not open — one a person or an earlier session left for it.
   *
   * The exception to "own tabs only", and deliberately a command of its own: nothing else in this
   * file will ever touch a tab it did not open. The word must pick out exactly one tab.
   */
  async adopt(word) {
    await this.requireBrowser();
    const w = String(word).toLowerCase();
    const pages = (await cdp.listPages()).filter((p) => !this.web.tabs.includes(p.id));
    const hits = pages.filter((p) => `${p.title} ${p.url}`.toLowerCase().includes(w));
    const list = (tabs) => tabs.map((p) => `  ${p.title || '(untitled)'} — ${p.url.slice(0, 80)}`).join('\n');
    if (!hits.length) throw new NavError(`no other tab mentions "${word}". Open tabs:\n${list(pages)}`);
    if (hits.length > 1) throw new NavError(`"${word}" fits ${hits.length} tabs — be more exact:\n${list(hits)}`);
    this.web.tabs.push(hits[0].id);
    await this.attachTo(hits[0]);
    return `took over the tab "${hits[0].title}"`;
  }

  /** Close this session's current tab (or all of them) and step back to the one before. */
  async closeTabs({ all = false } = {}) {
    await this.requireBrowser();
    await this.currentTab();
    const closing = all ? [...this.web.tabs] : this.web.tabs.slice(-1);
    if (!closing.length) return 'this session has no tab open';
    if (this.cdp) { this.cdp.close(); this.cdp = null; }
    for (const id of closing) await cdp.closeTab(id);
    this.web.tabs = this.web.tabs.filter((id) => !closing.includes(id));
    return `closed ${closing.length} tab${closing.length === 1 ? '' : 's'}${this.web.tabs.length ? ' — back on the one before' : ''}`;
  }

  async wait(text, { gone = false, timeout = 20 } = {}) {
    await this.connect();
    const want = String(text).toLowerCase();
    const started = Date.now();
    while (Date.now() - started < timeout * 1000) {
      const has = (await this.call('text', true).catch(() => '')).toLowerCase().includes(want);
      if (has !== gone) return gone ? `"${text}" is gone` : `"${text}" is on the page`;
      await sleep(500);
    }
    throw new NavError(gone ? `"${text}" was still there after ${timeout}s` : `"${text}" did not appear within ${timeout}s`);
  }
}

const clip = (s, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
