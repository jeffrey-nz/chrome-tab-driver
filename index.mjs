// chrome-tab-driver: drive one Chrome tab over the DevTools protocol, the way a person would.
export { WebSurface, startBrowser } from './lib/WebSurface.mjs';
export { attach, browserInfo, PORT, ORIGIN } from './lib/Cdp.mjs';
export { ownTab, withTab, closeOwnTab, leaveTabOpen, closeOwnTabsSync } from './lib/OwnTab.mjs';
export { formatView, parseTarget, resolveText, NavError } from './lib/Targets.mjs';
export { parseKey } from './lib/Keys.mjs';
export { loadState, saveState, statePath, STATE_DIR } from './lib/State.mjs';
export { openSocket } from './lib/MiniWs.mjs';
export { readSecret } from './lib/secret.mjs';
