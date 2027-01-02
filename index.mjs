// chrome-tab-driver: drive one Chrome tab over the DevTools protocol, the way a person would.
export { configure } from './lib/Config.mjs';
export { WebSurface, startBrowser, normalizeUrl } from './lib/WebSurface.mjs';
export { attach, browserInfo, listPages, newTab, closeTab, openedBy, PORT, ORIGIN } from './lib/Cdp.mjs';
export { pageLib } from './lib/PageLib.mjs';
export { ownTab, withTab, own, adoptTab, closeOwnTab, finishTab, leaveTabOpen, closeOwnTabsSync, markedBlank, blankOwner, isSignInPage } from './lib/OwnTab.mjs';
export { writeHold, dropHold, holderOf, liveHolds, holdDir } from './lib/Holds.mjs';
export * from './lib/Targets.mjs';
export { parseKey } from './lib/Keys.mjs';
export { loadState, saveState, statePath, STATE_DIR } from './lib/State.mjs';
export { openSocket, encodeFrame, decodeFrames } from './lib/MiniWs.mjs';
export { readSecret } from './lib/secret.mjs';
