#!/usr/bin/env node
/**
 * chrome-tab: look at a web page and act on it by clicking and typing, like a person.
 *
 *   chrome-tab <command> [arguments] [--flags]
 *
 * It drives a tab of the Chrome listening on CDP_PORT (default 9222), and only a tab this
 * session opened itself: never one another tool or person is using.
 *
 * GETTING THERE
 *   start [--headless]       start Chrome with the DevTools port open, if none is running
 *   open <address>           the one command that takes a URL (example.com, localhost:3000/admin)
 *   close [--all]            close this session's tab
 *   adopt <word>             take over a tab left for this session (title or address contains word)
 *   who                      which Chrome, and which tab this session is on
 *
 * LOOKING (changes nothing)
 *   look [word] [--all]      the page as a numbered list; with a word, only what mentions it
 *   text [--all]             the words on the page
 *   shot [file] [--marks]    a screenshot (prints its path); --marks draws the numbers on
 *   wait "<text>" [--gone] [--timeout 20]
 *
 * ACTING: each prints what it did and then the new page (--quiet for just the first line)
 *   click <target>           also --double, --right, --force
 *   type [<target>] "<text>" replaces what is in the field; --append adds, --enter submits
 *   type <target> --secret NAME   the value of $NAME (or NAME= in ./.env); never printed
 *   key <key>                Enter, Tab, Escape, ArrowDown, Ctrl+A …
 *   scroll <up|down|left|right|top|bottom> [--over <target>] [--by <pixels>]
 *   back · forward · reload
 *   hover <target>
 *   select <target> "<option>"   a native drop-down list
 *   upload <target> <file…>      a file field
 *
 * WHEN THE PAGE ASKS (a confirm, a prompt, "leave this page?") the answer is NO unless the
 * command says otherwise, and the report quotes the question. --accept says yes;
 * --answer "<text>" fills in a prompt.
 *
 * A TARGET is a number from the last look (7), the visible name (Save), a role and a name
 * (button:Save), or a point (@640,300). A name is matched whole; end it with * for a prefix
 * ("Senior Software*"). A name that fits two things, or none exactly, is an error listing them.
 *
 * --session <name> (or CHROME_TAB_SESSION) keeps two agents out of each other's tab.
 * Exit codes: 0 done · 1 the action failed · 2 usage · 3 blocked (no browser, no tab, a dialog).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserInfo, PORT } from '../lib/Cdp.mjs';
import { loadState, saveState, shotPath } from '../lib/State.mjs';
import { formatView, NavError } from '../lib/Targets.mjs';
import { startBrowser, WebSurface } from '../lib/WebSurface.mjs';
import { readSecret } from '../lib/secret.mjs';

const SELF = fileURLToPath(import.meta.url);
const header = () => fs.readFileSync(SELF, 'utf8').match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, '').trim();
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`\n${header()}\n`);
  process.exit(0);
}

const VALUE_FLAGS = new Set(['session', 'over', 'by', 'timeout', 'times', 'answer', 'secret']);

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const name = a.slice(2);
      if (VALUE_FLAGS.has(name)) {
        if (argv[i + 1] === undefined) throw new NavError(`--${name} needs a value`, 2);
        flags[name] = argv[++i];
      } else flags[name] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

const need = (value, what) => {
  if (value === undefined || value === '') throw new NavError(`${what}: see \`chrome-tab --help\``, 2);
  return value;
};

async function main() {
  const { flags, pos } = parseArgs(process.argv.slice(2));
  const [cmd, ...args] = pos;
  if (!cmd) { console.log(`\n${header()}\n`); return 0; }

  if (cmd === 'start') {
    const r = await startBrowser({ headless: Boolean(flags.headless) });
    console.log(r.already ? `✓ Chrome is already up on :${PORT} (${r.browser})` : `✓ started ${r.browser} on :${PORT}, profile ${r.profile}`);
    return 0;
  }

  const session = flags.session || process.env.CHROME_TAB_SESSION || 'default';
  const state = loadState(session);
  const surface = new WebSurface(state, { accept: Boolean(flags.accept) || flags.answer !== undefined, answer: flags.answer });

  const show = async (line) => {
    if (line) console.log(`✓ ${line}`);
    for (const d of surface.takeDialogs?.() || []) console.log(`◆ ${d}`);
    if (flags.quiet) return;
    if (line) console.log('');
    console.log(formatView(await surface.view()));
  };

  try {
    switch (cmd) {
      case 'look':
      case 'find':
        console.log(formatView(await surface.view(), { all: Boolean(flags.all), filter: args.join(' ') }));
        break;
      case 'text':
        console.log(await surface.text({ all: Boolean(flags.all) }));
        break;
      case 'shot': {
        const file = path.resolve(args[0] || shotPath(session, 'web'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await surface.shot(file, { marks: Boolean(flags.marks) });
        console.log(`✓ screenshot: ${file}`);
        if (flags.marks && !flags.quiet) console.log(`\n${formatView(await surface.view())}`);
        break;
      }
      case 'wait':
        console.log(`✓ ${await surface.wait(need(args[0], 'wait for what text?'), { gone: Boolean(flags.gone), timeout: Number(flags.timeout) || 20 })}`);
        break;
      case 'click':
        await show(await surface.click(need(args[0], 'click what?'), flags));
        break;
      case 'type': {
        need(args[0], 'type what?');
        if (flags.secret) {
          // The value is never printed, not even in the read-back of a field that is not type=password.
          const secret = readSecret(flags.secret);
          const said = await surface.type(args[0], secret, flags);
          flags.quiet = true;
          await show(said.split(secret).join(`<${flags.secret}>`));
          break;
        }
        const [target, text] = args.length >= 2 ? [args[0], args.slice(1).join(' ')] : [null, args[0]];
        await show(await surface.type(target, text, flags));
        break;
      }
      case 'key':
      case 'press':
        await show(await surface.key(need(args[0], 'press which key?'), { times: Number(flags.times) || 1 }));
        break;
      case 'scroll':
        await show(await surface.scroll(args[0] || 'down', flags));
        break;
      case 'back':
        await show(await surface.history(-1));
        break;
      case 'forward':
        await show(await surface.history(1));
        break;
      case 'reload':
        await show(await surface.reload());
        break;
      case 'open':
        await show(await surface.open(need(args[0], 'open which address?')));
        break;
      case 'adopt':
        await show(await surface.adopt(need(args[0], 'adopt which tab?')));
        break;
      case 'close':
        console.log(`✓ ${await surface.closeTabs({ all: Boolean(flags.all) })}`);
        break;
      case 'hover':
        await show(await surface.hover(need(args[0], 'hover over what?')));
        break;
      case 'select':
        await show(await surface.select(need(args[0], 'select in which list?'), need(args.slice(1).join(' '), 'select which option?')));
        break;
      case 'upload':
        await show(await surface.upload(need(args[0], 'upload to which field?'), args.slice(1).length ? args.slice(1) : need(undefined, 'upload which file?')));
        break;
      case 'who': {
        const info = await browserInfo();
        const tab = info ? await surface.currentTab() : null;
        console.log(info ? `Chrome on :${PORT}: ${info.Browser}` : `no Chrome on :${PORT}`);
        console.log(tab ? `session "${session}" is on: ${tab.title || '(untitled)'} (${tab.url})` : `session "${session}" has no tab open`);
        break;
      }
      default:
        throw new NavError(`no command "${cmd}": see \`chrome-tab --help\``, 2);
    }
    return 0;
  } finally {
    saveState(session, state);
    surface.close();
  }
}

main().then((code) => process.exit(code), (e) => {
  console.error(`✗ ${e.message}`);
  process.exit(e instanceof NavError ? e.code : 1);
});
