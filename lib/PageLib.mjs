// The half of the web surface that runs INSIDE the page.
//
// `pageLib` is never called from Node: WebSurface sends its source to the tab, where it installs
// `window.__nav` once per document. It is written as a real function rather than a string so the
// linter reads it and a syntax error is caught here, not as "Uncaught" in a tab.
//
// The numbered list a person acts on is `__nav.els` — references to the elements themselves, kept
// in the page. A number therefore means "that element", not "the nth match of a query run again
// later", and it stops meaning anything the moment the document is replaced.

/* eslint-disable no-undef */
export function pageLib() {
  const V = 6;
  if (window.__nav && window.__nav.v === V) return;
  const nav = { v: V, els: [null] };          // 1-based: a person counts from one
  window.__nav = nav;

  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'HEAD', 'META', 'LINK', 'OPTION', 'OPTGROUP']);
  const SEMANTIC = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],'
    + '[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],'
    + '[role=option],[role=combobox],[role=textbox],[role=searchbox],[role=treeitem],[role=slider],'
    + '[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only],[onclick]';
  const CONTROL = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON']);

  const clean = (s, n = 90) => {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
  };
  //[[ A FORM'S CHILDREN MAY NOT BE ITS CHILDREN. A field named "children" shadows form.children ("el.children is
  //   not iterable" on a real sign-up page), so the list is asked of the prototype, which no field can shadow. ]]
  const kidsGetter = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
  const kidsOf = (el) => kidsGetter.call(el);
  const win = (el) => el.ownerDocument.defaultView;
  const css = (el) => win(el).getComputedStyle(el);
  const isFrame = (el) => el.tagName === 'IFRAME' || el.tagName === 'FRAME';
  const frameDoc = (el) => { try { return el.contentDocument; } catch { return null; } };
  const up = (n) => n.parentNode || n.host || null;       // crosses shadow roots
  const within = (outer, inner) => { for (let n = inner; n; n = up(n)) if (n === outer) return true; return false; };

  /** Where `el`'s own document sits inside the tab's viewport — non-zero only inside a frame. */
  const frameOffset = (el) => {
    let x = 0;
    let y = 0;
    for (let f = win(el).frameElement; f; f = win(f).frameElement) {
      const r = f.getBoundingClientRect();
      x += r.left + f.clientLeft;
      y += r.top + f.clientTop;
    }
    return { x, y };
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    const o = frameOffset(el);
    return { x: r.left + o.x, y: r.top + o.y, w: r.width, h: r.height };
  };

  const deepActive = () => {
    let a = document.activeElement;
    for (;;) {
      if (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      else if (a && isFrame(a) && frameDoc(a) && frameDoc(a).activeElement) a = frameDoc(a).activeElement;
      else return a;
    }
  };

  /** All text under a node, through shadow roots. innerText stops at every one of them. */
  const deepText = (el) => {
    const parts = [];
    const walk = (n) => {
      if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) parts.push(t); return; }
      if (n.nodeType !== 1 || SKIP.has(n.tagName)) return;
      if (n.shadowRoot) for (const c of n.shadowRoot.childNodes) walk(c);
      for (const c of n.childNodes) walk(c);
    };
    walk(el);
    return parts.join(' ');
  };

  /** A label's words without the control it wraps — a wrapped <select> would add every option. */
  const labelText = (label) => {
    const parts = [];
    const walk = (n) => {
      if (n.nodeType === 3) parts.push(n.textContent);
      else if (n.nodeType === 1 && !CONTROL.has(n.tagName)) for (const c of n.childNodes) walk(c);
    };
    walk(label);
    return parts.join(' ');
  };

  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const tag = el.tagName;
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return 'select';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'checkbox' || t === 'radio' || t === 'file') return t;
      if (t === 'range') return 'slider';
      if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return 'clickable';
  };

  const nameOf = (el) => {
    const doc = el.ownerDocument;
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return clean(aria);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by.split(/\s+/).map((id) => { const n = doc.getElementById(id); return n ? n.textContent : ''; }).join(' ');
      if (t.trim()) return clean(t);
    }
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      if (el.labels && el.labels.length) { const t = labelText(el.labels[0]); if (t.trim()) return clean(t); }
      if (tag === 'INPUT' && /^(submit|button|reset)$/i.test(el.type)) return clean(el.value || el.type);
      const hint = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt');
      if (hint && hint.trim()) return clean(hint);
      //[[ THE WORDS BESIDE IT, when the field says nothing about itself. Some forms have inputs
      //   with no label, placeholder, id or name at all — one real contact panel is
      //   three of them — and the only thing naming the field is the text a person reads next to
      //   it. The smallest ancestor that has any text is that text. ]]
      for (let n = el.parentElement, k = 0; n && k < 3; n = n.parentElement, k++) {
        const t = clean(labelText(n), 60);
        if (t) return t;
      }
      return clean(el.getAttribute('name') || el.id || '');
    }
    const text = el.innerText || deepText(el);
    if (text && text.trim()) return clean(text);
    const pic = el.querySelector && el.querySelector('img[alt],svg[aria-label],[title]');
    if (pic) {
      const t = pic.getAttribute('alt') || pic.getAttribute('aria-label') || pic.getAttribute('title');
      if (t && t.trim()) return clean(t);
    }
    const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : '';
    return clean(el.getAttribute('title') || el.getAttribute('alt') || el.id || cls);
  };

  const describe = (el) => `${roleOf(el)}${nameOf(el) ? ` "${nameOf(el)}"` : ` <${el.tagName.toLowerCase()}>`}`;

  const stateOf = (el, item) => {
    const tag = el.tagName;
    const type = tag === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
    if (tag === 'INPUT' && (type === 'checkbox' || type === 'radio')) item.checked = el.checked;
    else if (tag === 'INPUT' && type === 'password') item.value = '•'.repeat(Math.min(el.value.length, 12));
    else if (tag === 'INPUT' && !/^(submit|button|reset|image|file)$/.test(type)) item.value = clean(el.value, 70);
    else if (tag === 'TEXTAREA') item.value = clean(el.value, 70);
    else if (tag === 'SELECT') {
      const sel = el.selectedOptions && el.selectedOptions[0];
      item.value = sel ? clean(sel.textContent, 50) : '';
      item.options = [...el.options].slice(0, 14).map((o) => clean(o.textContent, 30));
      if (el.options.length > 14) item.options.push(`+${el.options.length - 14}`);
    }
    const ac = el.getAttribute('aria-checked');
    if (ac === 'true' || ac === 'false') item.checked = ac === 'true';
    const ae = el.getAttribute('aria-expanded');
    if (ae === 'true' || ae === 'false') item.expanded = ae === 'true';
    if (tag === 'SUMMARY' && el.parentElement && el.parentElement.tagName === 'DETAILS') item.expanded = el.parentElement.open;
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') || el.getAttribute('aria-pressed') === 'true') item.selected = true;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
  };

  /**
   * Everything a person could act on, in reading order, plus the headings that say where they
   * are. Crosses open shadow roots and same-origin frames; a cross-origin frame is reported, not
   * read.
   */
  nav.collect = () => {
    nav.els = [null];
    const items = [];
    const frames = [];
    const dialogs = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const active = deepActive();
    const whereOf = (r) => (r.y + r.h <= 0 ? 'above' : r.y >= vh ? 'below' : r.x + r.w <= 0 || r.x >= vw ? 'side' : 'view');

    const visit = (el, inside, inDialog) => {
      if (SKIP.has(el.tagName)) return;
      const cs = css(el);
      if (cs.display === 'none') return;
      // visibility:hidden is undone by a visible child, so the walk goes on beneath it.
      const hidden = cs.visibility === 'hidden' || cs.visibility === 'collapse';
      let recorded = false;

      if (!hidden) {
        const role = el.getAttribute('role');
        if ((el.tagName === 'DIALOG' && el.open) || role === 'dialog' || role === 'alertdialog' || el.getAttribute('aria-modal') === 'true') {
          const r = rectOf(el);
          if (r.w > 3 && r.h > 3) {
            const title = el.querySelector('h1,h2,h3,[role=heading]');
            dialogs.push(clean(el.getAttribute('aria-label') || (title && title.textContent) || 'dialog', 60));
            inDialog = true;
          }
        }
        if (/^H[1-6]$/.test(el.tagName) || role === 'heading') {
          const r = rectOf(el);
          const text = clean(el.innerText || deepText(el), 100);
          if (text && r.w > 0 && r.h > 0) {
            items.push({ kind: 'heading', level: Number(el.tagName[1]) || Number(el.getAttribute('aria-level')) || 2, text, where: whereOf(r) });
          }
        }

        const isHiddenInput = el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'hidden';
        const semantic = !isHiddenInput && (el.matches(SEMANTIC) || (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1'));
        //[[ A POINTER CURSOR IS A PROMISE THAT CLICKING DOES SOMETHING. Frameworks attach their
        //   handlers in script, so a card or a table row that responds to a click carries no
        //   attribute that says so — the cursor is the only thing in the page that does, and it
        //   is the same thing a person goes by. `cursor` is inherited, so only the OUTERMOST
        //   element that sets it counts; and a label is left to the control it belongs to. ]]
        const pointer = !semantic && !inside && cs.cursor === 'pointer'
          && !(el.tagName === 'LABEL' && el.control)
          && !(el.parentElement && css(el.parentElement).cursor === 'pointer');

        if (semantic || pointer) {
          let clickEl = el;
          let r = rectOf(el);
          //[[ CLICK THE LABEL, NOT THE INPUT . A styled checkbox hides
          //   the real <input> — zero-sized or transparent — and draws its own box in the label.
          //   The input is still what holds the state, so it is what gets listed; the label is
          //   where a person's click actually lands. ]]
          if (el.tagName === 'INPUT' && el.labels && el.labels.length && (r.w < 4 || r.h < 4 || Number(cs.opacity) === 0)) {
            clickEl = el.labels[0];
            r = rectOf(clickEl);
          }
          if (r.w >= 4 && r.h >= 4) {                    // rule 4: something with a box
            const item = { kind: 'el', n: nav.els.length, role: roleOf(el), name: nameOf(el), where: whereOf(r) };
            stateOf(el, item);
            if (active && (active === el || active === clickEl)) item.focused = true;
            if (inDialog) item.inDialog = true;
            nav.els.push({ el, clickEl });
            items.push(item);
            recorded = true;
          }
        }
      }

      const nextInside = inside || recorded;
      if (el.shadowRoot) for (const c of el.shadowRoot.children) visit(c, nextInside, inDialog);
      if (isFrame(el)) {
        const d = frameDoc(el);
        if (d && d.documentElement) visit(d.documentElement, false, inDialog);
        else if (!hidden) frames.push(clean(el.getAttribute('title') || el.src || 'frame', 100));
        return;
      }
      for (const c of kidsOf(el)) visit(c, nextInside, inDialog);
    };
    visit(document.documentElement, false, false);

    const se = document.scrollingElement || document.documentElement;
    return {
      title: document.title, url: location.href,
      scrollY: Math.round(window.scrollY), scrollMax: Math.max(0, Math.round(se.scrollHeight - vh)),
      vw, vh, items, frames, dialogs,
    };
  };

  /** The topmost element at a point of the tab's viewport, through shadow roots and frames. */
  const deepHit = (x, y) => {
    let doc = document;
    let hit = null;
    for (;;) {
      let e = doc.elementFromPoint(x, y);
      if (!e) break;
      while (e.shadowRoot) {
        const inner = e.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === e) break;
        e = inner;
      }
      hit = e;
      const d = isFrame(e) ? frameDoc(e) : null;
      if (!d) break;
      const r = e.getBoundingClientRect();
      x -= r.left + e.clientLeft;
      y -= r.top + e.clientTop;
      doc = d;
    }
    return hit;
  };

  /**
   * Scroll item `n` into view and find a point on it that a click would actually reach.
   *
   * Returns { x, y, desc } or { err }. 'covered' means something else is on top at every point
   * tried — a cookie banner, a modal, a sticky header — and names it: a click sent anyway would
   * land on that and report success.
   */
  nav.point = async (n) => {
    const rec = nav.els[n];
    if (!rec) return { err: 'stale' };
    const el = rec.clickEl;
    if (!el.isConnected) return { err: 'gone' };
    const desc = describe(rec.el);
    const disabled = Boolean(rec.el.disabled || rec.el.getAttribute('aria-disabled') === 'true');
    let blocker = null;
    let fallback = null;
    // Centred first; then the other places it can sit, because a sticky header or a fixed bar
    // covers one band of the window and a person would simply scroll the thing out from under it.
    for (const block of ['center', 'start', 'end', 'nearest']) {
      el.scrollIntoView({ block, inline: 'center', behavior: 'instant' });
      await new Promise((r) => setTimeout(r, block === 'center' ? 250 : 120));

      const o = frameOffset(el);
      const br = el.getBoundingClientRect();
      const first = [...el.getClientRects()].find((r) => r.width >= 2 && r.height >= 2);
      const tries = [[br.left + br.width / 2, br.top + br.height / 2]];
      if (first) tries.push([first.left + first.width / 2, first.top + first.height / 2]);   // a link that wraps
      tries.push([br.left + Math.min(12, br.width / 2), br.top + Math.min(12, br.height / 2)]);

      for (const [cx, cy] of tries) {
        const x = cx + o.x;
        const y = cy + o.y;
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
        if (!fallback) fallback = { x, y };
        const hit = deepHit(x, y);
        const label = hit && hit.closest ? hit.closest('label') : null;
        if (hit && (within(el, hit) || within(rec.el, hit) || (label && label.control === rec.el))) return { x, y, desc, disabled };
        blocker = hit || blocker;
      }
    }
    const by = blocker ? `<${blocker.tagName.toLowerCase()}>${nameOf(blocker) ? ` "${clean(nameOf(blocker), 50)}"` : ''}` : 'nothing — it is outside the window';
    return { err: 'covered', by, desc, disabled, ...(fallback || {}) };
  };

  nav.describe = (n) => {
    const rec = nav.els[n];
    return rec && rec.el.isConnected ? describe(rec.el) : null;
  };

  /**
   * Get ready to type: make sure the caret is in a field, and unless appending, select what is
   * there so the typing replaces it. Without that a second run appends to the first run's text.
   */
  nav.prepType = (n, append) => {
    let a = deepActive();
    if (n) {
      const rec = nav.els[n];
      if (!rec || !rec.el.isConnected) return { err: 'stale' };
      if (a !== rec.el && !within(rec.el, a)) { rec.el.focus(); a = deepActive(); }
    }
    if (!a || a === document.body || a === document.documentElement) return { err: 'nofocus' };
    const field = a.tagName === 'INPUT' || a.tagName === 'TEXTAREA';
    if (!field && !a.isContentEditable) return { err: 'notfield', desc: describe(a) };
    if (a.readOnly || a.disabled) return { err: 'readonly', desc: describe(a) };
    if (field) {
      if (append) { try { a.setSelectionRange(a.value.length, a.value.length); } catch { /* email/number fields have no range */ } }
      else a.select();
    } else {
      const sel = win(a).getSelection();
      sel.selectAllChildren(a);
      if (append) sel.collapseToEnd();
    }
    return { ok: true, desc: describe(a), had: field ? a.value.length : (a.innerText || '').length, secret: a.type === 'password' };
  };

  /** What the focused field holds now — read back, because "typed" is a claim until it is. */
  nav.readBack = () => {
    const a = deepActive();
    if (!a) return null;
    return a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' ? String(a.value) : String(a.innerText || '');
  };

  //[[ A NATIVE <select> IS THE ONE THING HERE THAT IS NOT CLICKED. Its list is drawn by the
  //   operating system, outside the page: there is nothing in the DOM to find and nothing in a
  //   screenshot to point at. So the option is set and the same `input` and `change` events a
  //   pick fires are sent. A custom dropdown (a combobox, a Material select) IS in the page —
  //   click it, look, click the option. ]]
  nav.select = (n, want) => {
    const rec = nav.els[n];
    if (!rec || !rec.el.isConnected) return { err: 'stale' };
    const el = rec.el;
    if (el.tagName !== 'SELECT') return { err: 'notselect', desc: describe(el) };
    const opts = [...el.options];
    const w = String(want).toLowerCase().trim();
    const text = (o) => o.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
    const hit = opts.find((o) => text(o) === w) || opts.find((o) => o.value.toLowerCase() === w)
      || opts.find((o) => text(o).startsWith(w)) || opts.find((o) => text(o).includes(w));
    if (!hit) return { err: 'nooption', options: opts.map((o) => clean(o.textContent, 40)) };
    if (hit.disabled) return { err: 'optiondisabled' };
    el.value = hit.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, chose: clean(hit.textContent, 60), desc: describe(el) };
  };

  nav.isFileInput = (n) => {
    const rec = nav.els[n];
    if (!rec || !rec.el.isConnected) return { err: 'stale' };
    const el = rec.el;
    if (el.tagName === 'INPUT' && el.type === 'file') return { ok: true, desc: describe(el) };
    return { err: 'notfile', desc: describe(el) };
  };

  /** Resolve when the page has stopped changing for `quiet` ms, or after `max`. */
  nav.settle = (quiet, max) => new Promise((resolve) => {
    let timer = setTimeout(done, quiet);
    const cap = setTimeout(done, max);
    const mo = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, quiet); });
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    function done() { clearTimeout(timer); clearTimeout(cap); mo.disconnect(); resolve(true); }
  });

  /** The words on the page, a line per line of the layout. `all` reads past the viewport. */
  nav.text = (all) => {
    const vh = window.innerHeight;
    const lines = [];
    let lastTop = null;
    const walk = (n, o) => {
      if (n.nodeType === 3) {
        const t = n.textContent.replace(/\s+/g, ' ').trim();
        if (!t) return;
        const range = n.ownerDocument.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const top = r.top + o.y;
        if (!all && (top + r.height <= 0 || top >= vh)) return;
        if (lastTop !== null && Math.abs(top - lastTop) <= 4) lines[lines.length - 1] += ` ${t}`;
        else lines.push(t);
        lastTop = top;
        return;
      }
      if (n.nodeType !== 1 || SKIP.has(n.tagName)) return;
      const cs = css(n);
      if (cs.display === 'none') return;
      if (n.shadowRoot) for (const c of n.shadowRoot.childNodes) walk(c, o);
      if (isFrame(n)) {
        const d = frameDoc(n);
        if (d && d.body) { const r = n.getBoundingClientRect(); walk(d.body, { y: o.y + r.top + n.clientTop }); }
        return;
      }
      if (cs.visibility === 'hidden') { for (const c of kidsOf(n)) walk(c, o); return; }
      for (const c of n.childNodes) walk(c, o);
    };
    walk(document.body, { y: 0 });
    return lines.join('\n');
  };

  /** Draw (or clear) a numbered box over every listed item in view, for a marked screenshot. */
  nav.marks = (on) => {
    const old = document.getElementById('__nav_marks');
    if (old) old.remove();
    if (!on) return 0;
    const layer = document.createElement('div');
    layer.id = '__nav_marks';
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    let count = 0;
    nav.els.forEach((rec, n) => {
      if (!rec || !rec.clickEl.isConnected) return;
      const r = rectOf(rec.clickEl);
      if (r.w < 4 || r.h < 4 || r.y + r.h <= 0 || r.y >= window.innerHeight || r.x + r.w <= 0 || r.x >= window.innerWidth) return;
      const box = document.createElement('div');
      box.style.cssText = `position:absolute;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;outline:2px solid #e6007a;outline-offset:-1px;`;
      const tag = document.createElement('div');
      tag.textContent = String(n);
      tag.style.cssText = `position:absolute;left:${Math.max(0, r.x)}px;top:${Math.max(0, r.y - 2)}px;background:#e6007a;color:#fff;font:bold 11px/13px monospace;padding:0 3px;border-radius:2px;`;
      layer.append(box, tag);
      count++;
    });
    document.documentElement.append(layer);
    return count;
  };
}
