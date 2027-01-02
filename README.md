# chrome-tab-driver

Drive one Chrome tab the way a person does: **look** at the page, **click** what is
there by its visible name, **type**. It works from the command line, which suits an AI agent
or a shell script, and from Node.

```
$ chrome-tab open example.com/signup
✓ opened https://example.com/signup

web  "Sign up"
     https://example.com/signup
# Sign up
[1] textbox "Email"
[2] textbox "Password"
[3] checkbox "Remember me"
[4] button "Create account"
+ 3 below

$ chrome-tab type Email someone@example.com
$ chrome-tab type Password --secret SIGNUP_PASSWORD
$ chrome-tab click "Create account"
```

It talks to Chrome's DevTools port directly, with **zero dependencies**: no Puppeteer, no
Playwright, not even `ws`.

## What it refuses to do

The rules come from things going wrong in real use. Each refusal is there because the
quiet alternative reported success and did the wrong thing.

- **It never guesses between two things.** `click Open` when two buttons say "Open" is an
  error listing both numbers. `click Continue` when only "Continue with Google" is on screen
  is an error too, offering the near match. A name is matched whole; end it with `*` to ask
  for a prefix on purpose.
- **It only touches tabs it opened.** The browser on the port is often shared: an AI bridge
  in some tabs, other agents or a person in others. A driver that adopts "the tab that looks
  like mine" types into someone else's form. Each session records its own tab ids, plus any
  tab those tabs open. `adopt <word>` is the one deliberate exception.
- **"Are you sure?" is answered no** unless the command says `--accept`, and the report
  quotes the question so you see what was asked.
- **Real input events**, not `element.click()`. Framework components listen for pointer
  events and ignore synthetic clicks. It clicks a styled checkbox's label, not the hidden
  input.
- **A secret is never printed**: `type <field> --secret NAME` reads `$NAME` (or `NAME=` in
  `./.env`) and the report shows `<NAME>` in its place.

## Install

```
npm install -g chrome-tab-driver   # or: npx chrome-tab-driver …
chrome-tab start                   # a Chrome with the DevTools port open, if none is running
```

`start` uses the profile in `CHROME_USER_DATA_DIR`, else `~/.chrome-tab-driver/chrome-profile`.
Sign in to sites once there and every later session has those sign-ins. To share one browser
with [browser-ai-bridge](https://github.com/jeffrey-nz/browser-ai-bridge), point it at that
profile (`~/.browser-ai-bridge/chrome-profile`), or just run both on the same port.

## Commands

| | |
|---|---|
| `open <address>` | the one command that takes a URL: where to begin, not how to move |
| `look [word] [--all]` | the page as a numbered list; with a word, only what mentions it |
| `text`, `shot [file] [--marks]` | the words on the page; a screenshot, optionally with the numbers drawn on |
| `wait "<text>" [--gone]` | until text appears (or goes) |
| `click <target>` | `--double`, `--right`, `--force` |
| `type [<target>] "<text>"` | replaces the field; `--append`, `--enter`, `--secret NAME` |
| `key <key>` | `Enter`, `Tab`, `Escape`, `ArrowDown`, `Ctrl+A` … |
| `scroll <dir>`, `hover`, `select`, `upload` | |
| `back`, `forward`, `reload`, `close [--all]`, `adopt <word>`, `who` | |

A **target** is a number from the last `look` (`7`), a visible name (`Save`), a role and a
name (`button:Save`), or a point (`@640,300`).

Every acting command prints what it did and then the new page, so an agent sees the result
without asking again (`--quiet` for just the first line). `--session <name>` (or
`CHROME_TAB_SESSION`) keeps two agents in two tabs. Exit codes: `0` done, `1` the action
failed, `2` usage, `3` blocked (no browser, no tab).

## From Node

```js
import { WebSurface, loadState, saveState, formatView } from 'chrome-tab-driver';

const state = loadState('my-agent');
const tab = new WebSurface(state);
try {
  await tab.open('example.com');
  console.log(formatView(await tab.view()));
  await tab.click('More information*');
} finally {
  saveState('my-agent', state);
  tab.close();
}
```

### A tab that always gets closed

Since 1.1.0. A tab opened over DevTools outlives the script that opened it, and `finally` does not run on
`process.exit()` or Ctrl+C. `withTab` and `ownTab` close theirs whichever way the process ends:

```js
import { withTab } from 'chrome-tab-driver';

const title = await withTab('https://example.com', async (cdp) => {
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.title' });
  return result.value;
});
```

| | |
|---|---|
| `withTab(url, fn)` | open, run `fn(cdp, tab)`, close; returns what `fn` returned |
| `ownTab(url)` | open a tab for the rest of the run, closed at exit; `attach(tab.webSocketDebuggerUrl)` to drive it |
| `closeOwnTab(id)` | close it sooner |
| `leaveTabOpen(id, why)` | keep it after the run, for a sign-in a person has to finish; `why` is printed |
| `own(id)`, `adoptTab(tab)` | the same care for a tab opened some other way, or already open (1.3.0) |
| `finishTab(id)` | as `closeOwnTab`, but a page `leaveOpen` names stays, and a line says so (1.3.0) |

Both reject if the page cannot be reached, or is not read within `{ timeout: 30000 }` ms; `{ wait: false }` does
not wait for the page. `{ port }` is a Chrome other than `CDP_PORT`'s. A `kill -9`
still leaves the tab, and so does any kill from another process on Windows.

### One Chrome, many scripts

Since 1.3.0. When something sweeps up old tabs, it needs to know which ones are in use, and Chrome cannot say: once a
client is attached to the whole browser, every page reads `attached`. Give the package a folder and each script says
which tabs it is on while it runs:

```js
import { configure, liveHolds, isSignInPage } from 'chrome-tab-driver';

configure({ holdDir: '/path/to/holds', leaveOpen: isSignInPage });
liveHolds();   // { '<tab id>': 'upload.mjs (pid 812)' }; a hold whose process has gone is removed
```

`leaveOpen` is asked about each tab's address when the process ends: `true` leaves that tab for a person.
A blank tab carries its owner's pid in its address, and `blankOwner(url)` reads it.

### Building on it

Since 1.2.0. `configure()` sets what a project with its own rules needs to change, once, before the first tab:

```js
import { configure } from 'chrome-tab-driver';

configure({
  // every new session, before the page's own scripts run: here, keep automation out of your analytics
  onAttach: async (session) => {
    await session.send('Page.enable');
    await session.send('Page.addScriptToEvaluateOnNewDocument', { source: "window['ga-disable-G-XXXX'] = true" });
  },
  profileDir: '/path/to/chrome-profile',   // unless CHROME_USER_DATA_DIR is set
  chromeArgs: ['--mute-audio'],            // added to startBrowser()'s own
  holdDir: '/path/to/holds',               // or CHROME_TAB_HOLD_DIR
  leaveOpen: (url) => isSignInPage(url),   // pages left for a person
  onOwn: (id, port) => {},                 // a tab was taken, or let go: for a registry of your own
  onLetGo: (id, port) => {},
  startHint: 'start one with `mytool start`',
  openHint: '`mytool open <address>` first',
});
```

## Environment

`CDP_PORT` (9222), `CHROME_PATH`, `CHROME_USER_DATA_DIR`, `CHROME_TAB_SESSION`,
`CHROME_TAB_STATE_DIR` (per-session state; the OS temp dir by default).

Node 20+. The tests start a headless Chrome and drive a real page (`npm test`).

## Licence

MIT: see [LICENSE](LICENSE).
