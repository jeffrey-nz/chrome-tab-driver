// Key names. Pure.
//
//   parseKey('Ctrl+A') → what Input.dispatchKeyEvent needs

import { NavError } from './Targets.mjs';

const NAMED = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
};
for (let i = 1; i <= 12; i++) NAMED[`f${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };

const MODIFIERS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

//[[ A SHORTCUT NEEDS ITS EDITING COMMAND NAMED. A synthesised Ctrl+A reaches the page as a key
//   event and the page's own handlers see it, but the browser's built-in "select all" is bound
//   below that and does not fire unless `commands` says so. Found typing over an existing field:
//  : without it the new text was appended to the old. ]]
const COMMANDS = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo', y: 'redo' };

/** 'Enter', 'Shift+Tab', 'Ctrl+A', 'x' → the fields of a CDP key event. */
export function parseKey(spec) {
  const raw = String(spec ?? '');
  if (!raw) throw new NavError('no key given — e.g. Enter, Tab, Escape, ArrowDown, Ctrl+A', 2);
  const parts = raw === '+' ? ['+'] : raw.split('+').map((p) => p.trim()).filter(Boolean);
  const main = parts.pop();
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIERS[m.toLowerCase()];
    if (!bit) throw new NavError(`"${m}" is not a modifier — use Ctrl, Shift, Alt or Meta`, 2);
    modifiers |= bit;
  }
  let def = NAMED[main.toLowerCase()];
  if (!def) {
    if ([...main].length !== 1) throw new NavError(`"${main}" is not a key this knows — try Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, F1–F12, or one character`, 2);
    const upper = main.toUpperCase();
    def = {
      key: modifiers & 8 ? upper : main,
      code: /[a-z]/i.test(main) ? `Key${upper}` : /\d/.test(main) ? `Digit${main}` : '',
      vk: /[a-z0-9]/i.test(main) ? upper.charCodeAt(0) : 0,
      text: main,
    };
  }
  const chord = modifiers & (1 | 2 | 4);          // with Ctrl/Alt/Meta held a key types nothing
  const out = { key: def.key, code: def.code, vk: def.vk, modifiers, text: chord ? undefined : def.text };
  const command = modifiers & (2 | 4) ? COMMANDS[String(def.key).toLowerCase()] : null;
  if (command) out.commands = [command];
  return out;
}

