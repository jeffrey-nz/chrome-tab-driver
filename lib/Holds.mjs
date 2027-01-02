// Which process is on which tab.
//
// Several scripts can share one Chrome, and something usually sweeps up the tabs they leave. Chrome cannot tell it which
// tabs are in use: `attached` is true for every page as soon as one client attaches to the whole browser. So a script
// writes a small file for each tab it is on, and the sweep reads them. Off until a folder is set, with
// configure({ holdDir }) or CHROME_TAB_HOLD_DIR.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './Config.mjs';

export const holdDir = () => process.env.CHROME_TAB_HOLD_DIR || config.holdDir || null;
const holdFile = (id) => path.join(holdDir(), `${String(id).replace(/[^A-Za-z0-9]/g, '')}.json`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** Say this process (or `pid`) is on the tab. A hold that cannot be written is not an error: only the sweep's courtesy is lost. */
export function writeHold(id, { pid = process.pid, script = path.basename(process.argv[1] || 'node') } = {}) {
  if (!holdDir()) return;
  try { fs.mkdirSync(holdDir(), { recursive: true }); fs.writeFileSync(holdFile(id), JSON.stringify({ id, pid: Number(pid), script, since: Date.now() })); } catch { /* soft */ }
}

/** Drop a hold, but only this process's own (or `pid`'s), never another run's. */
export function dropHold(id, pid = process.pid) {
  if (!holdDir() || read(holdFile(id))?.pid !== Number(pid)) return;
  try { fs.unlinkSync(holdFile(id)); } catch { /* gone already */ }
}

/** The live holder of a tab, `{ id, pid, script, since }`, or null. */
export function holderOf(id) {
  const hold = holdDir() && read(holdFile(id));
  return hold && alive(hold.pid) ? hold : null;
}

/** `{ <id>: "script (pid N)" }` for every hold whose process is alive. A dead process's file is removed. */
export function liveHolds() {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(holdDir() || ''); } catch { return out; }
  for (const name of names.filter((n) => n.endsWith('.json'))) {
    const file = path.join(holdDir(), name);
    const hold = read(file);
    if (!hold) continue;   // half-written: the next reader gets it
    if (alive(hold.pid)) out[hold.id] = `${hold.script} (pid ${hold.pid})`;
    else try { fs.unlinkSync(file); } catch { /* gone already */ }
  }
  return out;
}
