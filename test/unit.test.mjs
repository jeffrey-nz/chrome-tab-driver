// The pure half: no browser. What is expensive to get wrong is asserted here:
// a name that fits two things is an error naming both, never a guess.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as T from '../lib/Targets.mjs';
import * as K from '../lib/Keys.mjs';
import * as W from '../lib/MiniWs.mjs';
import { readSecret } from '../lib/secret.mjs';
import { config, configure } from '../lib/Config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const items = [
  { kind: 'heading', level: 1, text: 'Library' },
  { kind: 'el', n: 1, role: 'button', name: 'Save', where: 'view' },
  { kind: 'el', n: 2, role: 'button', name: 'Save draft', where: 'view' },
  { kind: 'el', n: 3, role: 'link', name: 'Save', where: 'below' },
  { kind: 'el', n: 4, role: 'button', name: 'Delete', where: 'view', disabled: true },
  { kind: 'el', n: 5, role: 'button', name: 'Delete', where: 'view' },
  { kind: 'el', n: 6, role: 'button', name: 'Open', where: 'view' },
  { kind: 'el', n: 7, role: 'button', name: 'Open', where: 'view' },
  { kind: 'el', n: 8, role: 'textbox', name: 'Search', value: 'bach', where: 'view', focused: true },
];

test('a target is a number, a point, a role:name or a name', () => {
  assert.deepStrictEqual(T.parseTarget('7'), { kind: 'n', n: 7 });
  assert.deepStrictEqual(T.parseTarget('@120,340'), { kind: 'point', x: 120, y: 340 });
  assert.deepStrictEqual(T.parseTarget('button:Save'), { kind: 'text', role: 'button', text: 'Save' });
  assert.deepStrictEqual(T.parseTarget('Note: read me'), { kind: 'text', text: 'Note: read me' });
});

test('an exact name wins over a longer one, and what is in view over what is not', () => {
  assert.strictEqual(T.resolveText(items, { text: 'save' }).n, 1);
  assert.strictEqual(T.resolveText(items, { text: 'Save', role: 'link' }).n, 3);
});

test('part of a name is never enough by itself: it is an error that offers the near ones', () => {
  const login = [{ kind: 'el', n: 2, role: 'button', name: 'Continue with Google' }];
  assert.throws(() => T.resolveText(login, { text: 'Continue' }), (e) => /exactly "Continue"/.test(e.message) && /2/.test(e.message));
  assert.throws(() => T.resolveText(items, { text: 'Save d' }), /exactly/);
});

test('a trailing * asks for a prefix on purpose, falling back to "contains"', () => {
  assert.strictEqual(T.resolveText(items, { text: 'Save d*' }).n, 2);
  assert.strictEqual(T.resolveText(items, { text: 'draft*' }).n, 2);
});

test('an enabled thing is preferred to a disabled one of the same name', () => {
  assert.strictEqual(T.resolveText(items, { text: 'Delete' }).n, 5);
});

test('two things with one name is an error that lists both numbers', () => {
  assert.throws(() => T.resolveText(items, { text: 'Open' }), (e) => e instanceof T.NavError && /\[6\]/.test(e.message) && /\[7\]/.test(e.message));
});

test('a name nothing has is an error, not the nearest thing', () => {
  assert.throws(() => T.resolveText(items, { text: 'Publish' }), /nothing on this screen/);
});

test('the view lists what is on screen and counts what is not', () => {
  const out = T.formatView({ header: ['web'], items });
  assert.ok(out.includes('# Library') && out.includes('[8] textbox "Search" = "bach"  (focused)'));
  assert.ok(!out.includes('[3] link'));
  assert.match(out, /\+ 1 below/);
  assert.ok(T.formatView({ header: [], items }, { all: true }).includes('[3] link "Save" ↓'));
  assert.strictEqual(T.formatView({ header: [], items }, { filter: 'draft' }).trim(), '[2] button "Save draft"');
});

test('keys: names, chords and the editing command a chord needs', () => {
  assert.strictEqual(K.parseKey('Enter').text, '\r');
  assert.strictEqual(K.parseKey('Shift+Tab').modifiers, 8);
  const a = K.parseKey('Ctrl+A');
  assert.deepStrictEqual([a.modifiers, a.text, a.commands], [2, undefined, ['selectAll']]);
  assert.strictEqual(K.parseKey('x').code, 'KeyX');
  assert.throws(() => K.parseKey('Hyper+A'), /not a modifier/);
});

test('websocket frames survive being split across chunks', () => {
  const server = (payload) => {
    const len = payload.length;
    let head;
    if (len < 126) head = Buffer.from([0x81, len]);
    else if (len < 65536) head = Buffer.from([0x81, 126, len >> 8, len & 255]);
    else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
    return Buffer.concat([head, payload]);
  };
  const wire = Buffer.concat([server(Buffer.from('hi')), server(Buffer.alloc(70000, 120)), server(Buffer.alloc(300, 122))]);
  const first = W.decodeFrames(wire.subarray(0, 1000));
  assert.strictEqual(first.frames.length, 1);
  const rest = W.decodeFrames(Buffer.concat([first.rest, wire.subarray(1000)]));
  assert.deepStrictEqual(rest.frames.map((f) => f.payload.length), [70000, 300]);
  assert.strictEqual(rest.rest.length, 0);
  assert.strictEqual(W.encodeFrame(1, Buffer.from('hello'))[1] & 0x80, 0x80, 'a client frame is masked');
});

test('a secret comes from .env without quotes; a missing one is a usage error', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-'));
  const env = path.join(tmp, '.env');
  fs.writeFileSync(env, 'OTHER=x\nCTD_TEST_SECRET="p@ss w0rd"\n');
  assert.strictEqual(readSecret('CTD_TEST_SECRET', env), 'p@ss w0rd');
  assert.throws(() => readSecret('CTD_TEST_ABSENT', env), (e) => e.code === 2);
});

test('a .env value loses the spaces after it, quoted or not, as dotenv reads it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-'));
  const env = path.join(tmp, '.env');
  fs.writeFileSync(env, 'CTD_QUOTED="p@ss w0rd"  \nCTD_BARE=abc \t\nCTD_CRLF=xyz\r\n');
  assert.strictEqual(readSecret('CTD_QUOTED', env), 'p@ss w0rd');
  assert.strictEqual(readSecret('CTD_BARE', env), 'abc');
  assert.strictEqual(readSecret('CTD_CRLF', env), 'xyz');
});

const cli = (...a) => spawnSync(process.execPath, [path.join(here, '../bin/chrome-tab.mjs'), ...a],
  { encoding: 'utf8', env: { ...process.env, CDP_PORT: '1', CHROME_TAB_STATE_DIR: os.tmpdir() } });

test('--help describes the command and does nothing else', () => {
  const r = cli('close', '--all', '--help');
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /look at a web page and act on it/);
  assert.doesNotMatch(r.stdout, /closed/);
});

test('an unknown command or a missing target is a usage error; no browser is "blocked"', () => {
  assert.strictEqual(cli('fly').status, 2);
  assert.strictEqual(cli('click').status, 2);
  assert.strictEqual(cli('look').status, 3);
});

test('a secret typed into a plain field is never read back, not even cut short', async () => {
  const { WebSurface } = await import('../lib/WebSurface.mjs');
  const secret = `tok_${'x'.repeat(120)}`;
  const surface = new WebSurface({});
  // No browser: everything that would reach the page answers as a plain text field would.
  Object.assign(surface, {
    connect: async () => {},
    pointFor: async () => ({ x: 1, y: 1, n: 3, desc: 'textbox "API key"' }),
    mouse: async () => {},
    send: async () => ({}),
    settle: async () => true,
    call: async (method) => (method === 'prepType' ? { ok: true, desc: 'textbox "API key"', had: 0, secret: false } : secret.slice(0, 100)),
  });
  const said = await surface.type('API key', secret, { secret: 'API_KEY' });
  assert.doesNotMatch(said, /x{10}/, said);
  assert.match(said, /100 characters/);
  const plain = await surface.type('API key', 'hello', {});
  assert.match(plain, /"tok_x{20}/, 'without secret the read-back is still quoted');
});

test('configure changes what it names, undefined restores it, and a misspelling throws', () => {
  const hint = config.startHint;
  configure({ startHint: 'start mine' });
  assert.strictEqual(config.startHint, 'start mine');
  assert.strictEqual(config.onAttach, null);
  configure({ startHint: undefined });
  assert.strictEqual(config.startHint, hint);
  assert.throws(() => configure({ starthint: 'x' }), /no setting "starthint"; it has onAttach/);
});

test('a sign-in page is told from its address, and a blank tab from its owner', async () => {
  const { isSignInPage, markedBlank, blankOwner } = await import('../index.mjs');
  for (const url of ['https://accounts.google.com/v3/x', 'https://example.com/login', 'https://example.com/sign-in', 'https://example.com/two-factor',
    'https://example.com/account/2fa', 'https://example.com/captcha?x=1', 'https://consent.example.com/m']) assert.ok(isSignInPage(url), url);
  for (const url of ['https://example.com/dashboard', 'https://example.com/products/a/edit', 'about:blank', '', null]) assert.ok(!isSignInPage(url), String(url));
  assert.strictEqual(blankOwner(markedBlank(812)), 812);
  assert.notStrictEqual(markedBlank(), markedBlank());
  assert.strictEqual(blankOwner('about:blank'), null);
});

test('a hold is live while its process is, belongs to its writer, and does nothing without a folder', async () => {
  const { configure, writeHold, dropHold, holderOf, liveHolds } = await import('../index.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-holds-'));
  writeHold('NONE');
  assert.strictEqual(holderOf('NONE'), null);
  configure({ holdDir: dir });
  try {
    writeHold('LIVE', { script: 'up.mjs' });
    writeHold('DEAD', { pid: 2 ** 22 + 12345, script: 'gone.mjs' });
    assert.strictEqual(holderOf('LIVE').pid, process.pid);
    assert.strictEqual(holderOf('DEAD'), null);
    assert.deepStrictEqual(liveHolds(), { LIVE: `up.mjs (pid ${process.pid})` });
    assert.ok(!fs.existsSync(path.join(dir, 'DEAD.json')));
    dropHold('LIVE', process.pid + 1);
    assert.ok(holderOf('LIVE'));
    dropHold('LIVE');
    assert.strictEqual(holderOf('LIVE'), null);
  } finally { configure({ holdDir: undefined }); fs.rmSync(dir, { recursive: true, force: true }); }
});
