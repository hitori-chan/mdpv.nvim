// Diff a fresh rendering into the live article, block by block.
//
// Top-level blocks are matched by content first, so one that didn't change
// keeps its node wherever it moved: diagrams aren't redrawn, images don't
// reload, open <details> stay open, and nothing below an insertion is touched.
// Only blocks that did change go through morphdom, against the block they
// replace.

const LINE_RE = / data-source-line="\d+"/g;
const keys = new WeakMap(); // live block -> the markup it was rendered from

const keyOf = (node) => (node.nodeType === Node.ELEMENT_NODE ? node.outerHTML.replace(LINE_RE, '') : node.nodeValue);
const sameKind = (a, b) => a.nodeName === b.nodeName && a.classList?.[0] === b.classList?.[0];

/** Same markup, possibly on other source lines: copy the line numbers. */
function renumber(live, fresh) {
  const line = fresh.getAttribute('data-source-line');
  if (line && live.getAttribute('data-source-line') !== line) live.setAttribute('data-source-line', line);
  const a = live.querySelectorAll('[data-source-line]');
  const b = fresh.querySelectorAll('[data-source-line]');
  for (let i = 0; i < b.length && i < a.length; i += 1) {
    if (a[i].dataset.sourceLine !== b[i].dataset.sourceLine) a[i].dataset.sourceLine = b[i].dataset.sourceLine;
  }
}

// morphdom hook: keep what is expensive to rebuild or owned by the reader.
function onBeforeElUpdated(from, to) {
  const keep = () => {
    const line = to.getAttribute('data-source-line');
    if (line) from.setAttribute('data-source-line', line);
    return false;
  };
  if (from.classList.contains('mdpv-typeset') && from.dataset.mdpvSrc === to.dataset.mdpvSrc) return keep();
  // An edited diagram keeps its drawing until the new one replaces it.
  if (from.classList.contains('mdpv-mermaid') && to.classList.contains('mdpv-mermaid') && from.querySelector('svg')) {
    from.dataset.mdpvSrc = to.dataset.mdpvSrc;
    from.classList.remove('mdpv-typeset');
    return keep();
  }
  if (from.tagName === 'DETAILS' && from.open !== to.open) to.open = from.open; // reader-toggled
  if (from.classList.contains('mdpv-table')) {
    to.className = from.className; // scroll state (tables.js)
    to.style.cssText = from.style.cssText;
  }
  return !from.isEqualNode(to);
}

export function patch(article, next) {
  const fresh = [...next.childNodes].filter(
    (n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim()),
  );
  const freshKeys = fresh.map(keyOf);
  const live = [...article.childNodes];

  // Unchanged blocks. The document's start and end pair up in place, so an
  // edit among repeated blocks (rules, equal paragraphs) doesn't shift every
  // later copy by one; what is left between them pairs up by content.
  const liveKeys = live.map((node) => keys.get(node));
  const matches = new Array(fresh.length).fill(-1);
  const claimed = new Set();
  const claim = (n, i) => {
    matches[n] = i;
    claimed.add(i);
  };
  const shortest = Math.min(live.length, fresh.length);
  let start = 0;
  while (start < shortest && liveKeys[start] === freshKeys[start]) claim(start, start++);
  let end = 0;
  while (end < shortest - start && liveKeys.at(-1 - end) === freshKeys.at(-1 - end)) {
    end += 1;
    claim(fresh.length - end, live.length - end);
  }
  const pool = new Map();
  for (let i = start; i < live.length - end; i += 1) {
    if (liveKeys[i] === undefined) continue;
    if (pool.has(liveKeys[i])) pool.get(liveKeys[i]).push(i);
    else pool.set(liveKeys[i], [i]);
  }
  for (let n = start; n < fresh.length - end; n += 1) {
    const i = pool.get(freshKeys[n])?.shift();
    if (i !== undefined) claim(n, i);
  }

  // Each changed block morphs the unclaimed live one sitting in its gap.
  let at = 0;
  const nodes = fresh.map((node, n) => {
    const m = matches[n];
    if (m !== -1) {
      if (m >= at) at = m + 1;
      if (node.nodeType === Node.ELEMENT_NODE) renumber(live[m], node);
      return live[m];
    }
    for (let i = at; i < live.length && !claimed.has(i); i += 1) {
      if (live[i].nodeType !== Node.ELEMENT_NODE || !sameKind(live[i], node)) continue;
      claimed.add(i);
      at = i + 1;
      return window.morphdom(live[i], node, { onBeforeElUpdated });
    }
    return node;
  });

  live.forEach((node, i) => {
    if (!claimed.has(i)) node.remove();
  });
  let cursor = article.firstChild;
  nodes.forEach((node, n) => {
    if (node === cursor) cursor = cursor.nextSibling;
    else article.insertBefore(node, cursor);
    keys.set(node, freshKeys[n]);
  });
}
