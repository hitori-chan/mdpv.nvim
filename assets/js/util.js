// Shared helpers: editor POSTs, page preferences, programmatic scrolling,
// binary search over document-ordered elements, corner-parking drags.

export const root = document.documentElement;

// --- Editor messages ---------------------------------------------------------

let token = '';
export const setToken = (t) => {
  token = t;
};

/** Fire-and-forget JSON POST to an editor route (/sync, /prefs). */
export function post(route, body) {
  fetch(`/${route}/${token}`, { method: 'POST', body: JSON.stringify(body) }).catch(() => {});
}

// --- Preferences -------------------------------------------------------------
// The editor owns them (see lua/mdpv/prefs.lua) and renders the page with the
// current values on <html> as data-* attributes, which CSS reads directly.
// A change here is applied in place, POSTed back, and the editor echoes it to
// every other open tab (applyPrefs).

const listeners = {};

export const pref = (key) => root.dataset[key];
export const flag = (key) => root.dataset[key] === '1';
export const onPref = (key, fn) => (listeners[key] ??= []).push(fn);

// Preferences that reflow the page: applying one keeps the reader's place.
const REFLOW = new Set(['style', 'wide', 'outline']);

export function setPref(key, value, persist = true) {
  if (root.dataset[key] === value) return;
  const apply = () => {
    root.dataset[key] = value;
    for (const fn of listeners[key] ?? []) fn(value);
  };
  if (REFLOW.has(key)) {
    keepPlace(apply);
    startGlide(200); // the scroll it causes isn't the reader's
  } else apply();
  if (persist) post('prefs', { [key]: value });
}

export const togglePref = (key) => setPref(key, flag(key) ? '0' : '1');

export function applyPrefs(prefs) {
  for (const [key, value] of Object.entries(prefs)) setPref(key, value, false);
}

// --- Scrolling ---------------------------------------------------------------

// Smooth scrolls the page starts itself (follow cursor, outline jumps) must
// not be mistaken for the reader scrolling: scroll sync and the outline spy
// stand down until the glide has settled.
let glideUntil = 0;
let glideId = 0;

function startGlide(ms) {
  glideUntil = performance.now() + ms;
  glideId += 1;
  return glideId;
}

/** Is a glide (or the one glide() returned as `id`) under way? */
export const gliding = (id = glideId) => id === glideId && performance.now() < glideUntil;

export function glide(top, behavior = 'smooth') {
  const id = startGlide(behavior === 'smooth' ? 1200 : 200);
  window.scrollTo({ top: Math.max(0, top), behavior });
  return id;
}

// The reader taking over ends a glide: nothing scrolls them back.
for (const event of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
  addEventListener(event, () => (glideUntil = 0), { capture: true, passive: true });
}

// Where scroll sync and the outline spy aim in the viewport: the upper
// third, which is where your eyes are.
export const ANCHOR = 0.35;

/** Document y of an element's top edge. */
export const pageY = (el) => el.getBoundingClientRect().top + window.scrollY;

/** Run `change` (a reflow, a new rendering) without moving what the reader is
 *  looking at: the block under the viewport anchor stays put, at the same
 *  point within it. Browser scroll anchoring can't: margins and widths change
 *  around it, and it gives up when its node goes away. */
export function keepPlace(change) {
  const probe = innerHeight * ANCHOR;
  const spots = []; // the blocks above the anchor, nearest first
  if (scrollY > 0) {
    const blocks = document.querySelectorAll('#content [data-source-line]');
    for (let i = bisect(blocks, probe, (b) => b.getBoundingClientRect().top); i >= 0 && spots.length < 8; i -= 1) {
      const rect = blocks[i].getBoundingClientRect();
      if (rect.height > 0) spots.push({ el: blocks[i], rect }); // else folded away
    }
  }
  root.style.overflowAnchor = 'none';
  change();
  const spot = spots.find(({ el }) => el.isConnected && el.getBoundingClientRect().height > 0);
  if (spot) {
    const { rect } = spot;
    const now = spot.el.getBoundingClientRect();
    const into = Math.min(probe - rect.top, rect.height) / rect.height;
    const past = Math.max(0, probe - rect.bottom); // anchor in the gap below it
    const by = now.top + into * now.height + past - probe;
    if (Math.abs(by) >= 1) window.scrollBy({ top: by, behavior: 'instant' });
  }
  requestAnimationFrame(() => {
    root.style.overflowAnchor = '';
  });
}

/** Rightmost index in `els` whose measure(el) <= limit, or -1. */
export function bisect(els, limit, measure) {
  let lo = 0;
  let hi = els.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (measure(els[mid]) <= limit) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

// --- Lazy assets -------------------------------------------------------------

export function load(tag, attrs) {
  return new Promise((resolve, reject) => {
    const el = document.createElement(tag);
    Object.assign(el, attrs, { onload: resolve, onerror: reject });
    document.head.appendChild(el);
  });
}

// --- Corner parking ----------------------------------------------------------

export const EDGE = 20; // px from the viewport edges, every corner

/**
 * Drag `el` by `handle` and park it in the nearest corner, stored as pref
 * `key` (CSS anchors the element from it). Under 5px of travel a press stays
 * a click; past it the element follows the pointer, then glides to the
 * corner. Moves are tracked on window without pointer capture: capture
 * would retarget the closing click away from the element under the pointer,
 * and handle-scoped listeners lose fast drags.
 * Returns wasDrag(): true once for the click that ends a drag.
 */
export function cornerDrag(el, handle, key, { onStart, offset = () => 0 } = {}) {
  let drag = null;
  let dragged = false;
  handle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    dragged = false;
    const r = el.getBoundingClientRect();
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, dx: ev.clientX - r.left, dy: ev.clientY - r.top, moved: false };
  });
  window.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 5) return;
      drag.moved = true;
      el.classList.add('dragging');
      onStart?.();
    }
    el.style.inset = `${Math.max(0, Math.min(ev.clientY - drag.dy, innerHeight - el.offsetHeight))}px auto auto ${Math.max(0, Math.min(ev.clientX - drag.dx, innerWidth - el.offsetWidth))}px`;
  });
  const end = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    dragged = drag.moved;
    drag = null;
    el.classList.remove('dragging');
    if (!dragged) return;
    const corner = (ev.clientY < innerHeight / 2 ? 't' : 'b') + (ev.clientX < innerWidth / 2 ? 'l' : 'r');
    const dy = EDGE + offset(corner);
    el.classList.add('snapping');
    el.style.inset = `${corner[0] === 't' ? dy : innerHeight - el.offsetHeight - dy}px auto auto ${corner[1] === 'l' ? EDGE : innerWidth - el.offsetWidth - EDGE}px`;
    setTimeout(() => {
      el.classList.remove('snapping');
      el.style.inset = '';
      setPref(key, corner);
    }, 160);
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  return () => {
    const was = dragged;
    dragged = false;
    return was;
  };
}
