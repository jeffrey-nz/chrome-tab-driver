// What a project that builds on this package may change, in one place. Call configure() before the first tab is used.
//
//   import { configure } from 'chrome-tab-driver';
//   configure({
//     onAttach: (session) => { … },      run on every new session, before the caller gets it
//     profileDir: '/path/to/profile',    the profile startBrowser() uses when CHROME_USER_DATA_DIR is not set
//     chromeArgs: ['--mute-audio'],      added to the flags startBrowser() starts Chrome with
//     startHint: 'start one with …',     how the error for "no Chrome is listening" says to start one
//     openHint: '`mytool open <address>` first',   the same for "no tab open"
//   });

const DEFAULTS = {
  onAttach: null,
  profileDir: null,
  chromeArgs: [],
  startHint: 'start one with `chrome-tab start`',
  openHint: '`chrome-tab open <address>` first',
};

export const config = { ...DEFAULTS };

/** Change some settings; the rest keep their values. An unknown name throws, so a misspelling is not ignored. */
export function configure(options = {}) {
  for (const key of Object.keys(options)) {
    if (!(key in DEFAULTS)) throw new TypeError(`chrome-tab-driver has no setting "${key}"; it has ${Object.keys(DEFAULTS).join(', ')}`);
  }
  for (const [key, value] of Object.entries(options)) config[key] = value === undefined ? DEFAULTS[key] : value;
}
