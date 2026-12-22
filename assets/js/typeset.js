// Lazy typesetting: KaTeX (math) and Mermaid (diagrams); code highlights in
// the render pass (highlight.js).
//
// Both are vendored but fetched only the first time a document needs
// them (CSP script-src 'self' allows same-origin injection). Work is async;
// `current()` tells a pass whether its render is still the newest, so a slow
// pass never touches a newer one. URLs resolve relative to this module, so
// they inherit the asset version in its path.

import { OCTICON } from './icons.js';
import { isDark } from './scheme.js';
import { load, root } from './util.js';

const vendor = (path) => new URL(`../vendor/${path}`, import.meta.url).href;

const once = (fn) => {
  let p = null;
  return () => (p ??= fn());
};

const loadKatex = once(() =>
  Promise.all([
    load('script', { src: vendor('katex/katex.min.js') }),
    load('link', { rel: 'stylesheet', href: vendor('katex/katex.min.css') }),
  ]),
);

// Diagrams: GitHub's look is Mermaid's stock themes; the Obsidian style feeds
// its own palette to Mermaid's `base` theme.
const probe = document.createElement('span');
function color(token) {
  probe.style.color = `var(${token})`;
  article.append(probe); // resolves light-dark() to the rgb() Mermaid can parse
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}

function mermaidConfig() {
  const config = { startOnLoad: false, securityLevel: 'strict', theme: isDark() ? 'dark' : 'default' };
  if (root.dataset.style !== 'obsidian') return config;
  const [bg, surface, raised, line, text, muted, accent] = [
    '--background-primary',
    '--background-secondary',
    '--background-tertiary',
    '--diagram-line',
    '--text-normal',
    '--text-muted',
    '--interactive-accent',
  ].map(color);
  return {
    ...config,
    theme: 'base',
    themeVariables: {
      darkMode: isDark(),
      fontFamily: getComputedStyle(article).fontFamily,
      fontSize: '15px',
      background: bg,
      primaryColor: raised,
      primaryTextColor: text,
      primaryBorderColor: accent,
      secondaryColor: surface,
      secondaryTextColor: text,
      secondaryBorderColor: line,
      tertiaryColor: surface,
      tertiaryTextColor: text,
      tertiaryBorderColor: line,
      lineColor: line,
      textColor: text,
      titleColor: text,
      clusterBkg: surface,
      clusterBorder: line,
      edgeLabelBackground: bg,
      noteBkgColor: surface,
      noteTextColor: muted,
      noteBorderColor: line,
    },
  };
}

const article = document.getElementById('content');
let mermaidLoaded = null;
const loadMermaid = once(
  () =>
    (mermaidLoaded = Promise.all([load('script', { src: vendor('mermaid.min.js') }), document.fonts.ready]).then(() =>
      window.mermaid.initialize(mermaidConfig()),
    )),
);

function typesetMath(article, current, options) {
  const nodes = article.querySelectorAll('.mdpv-math:not(.mdpv-typeset)');
  if (nodes.length === 0) return;
  loadKatex().then(() => {
    if (!current()) return;
    for (const el of nodes) {
      const src = el.dataset.mdpvSrc ?? el.textContent;
      try {
        window.katex.render(src, el, {
          ...options,
          displayMode: el.classList.contains('mdpv-math-display'),
          throwOnError: false, // invalid TeX renders in red, like a typo should
          // KaTeX writes \gdef definitions into the macros object it's given;
          // a copy per block keeps rendering order-independent.
          macros: options.macros ? { ...options.macros } : undefined,
        });
      } catch {
        el.textContent = src;
      }
      el.classList.add('mdpv-typeset');
    }
  }, () => {});
}

// Pan/zoom on rendered diagrams: hover controls (+ / − / reset), drag to pan
// while zoomed, double-click to reset. The transform lives on the <svg>
// inside the morphdom-preserved node, so the view survives edits elsewhere
// and resets when the diagram itself changes.
function addDiagramControls(div) {
  const svg = div.querySelector('svg');
  if (!svg) return;
  const view = { x: 0, y: 0, k: 1 };
  const apply = () => {
    const idle = view.k === 1 && view.x === 0 && view.y === 0;
    svg.style.transform = idle ? '' : `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    div.classList.toggle('mdpv-zoomed', !idle);
  };
  const zoom = (f) => {
    view.k = Math.min(8, Math.max(0.25, view.k * f));
    apply();
  };
  const reset = () => {
    Object.assign(view, { x: 0, y: 0, k: 1 });
    apply();
  };
  const controls = document.createElement('div');
  controls.className = 'mdpv-diagram-controls';
  for (const [icon, title, fn] of [
    [OCTICON.plus, 'Zoom in', () => zoom(1.25)],
    [OCTICON.dash, 'Zoom out', () => zoom(0.8)],
    [OCTICON.sync, 'Reset view', reset],
  ]) {
    const b = controls.appendChild(document.createElement('button'));
    b.type = 'button';
    b.title = title;
    b.innerHTML = icon;
    b.addEventListener('click', fn);
  }
  div.appendChild(controls);
  let pan = null;
  svg.addEventListener('pointerdown', (ev) => {
    if (view.k === 1 || ev.button !== 0) return;
    pan = { x: ev.clientX - view.x, y: ev.clientY - view.y };
    svg.setPointerCapture(ev.pointerId);
    ev.preventDefault(); // no text selection while panning
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!pan) return;
    view.x = ev.clientX - pan.x;
    view.y = ev.clientY - pan.y;
    apply();
  });
  const endPan = () => {
    pan = null;
  };
  svg.addEventListener('pointerup', endPan);
  svg.addEventListener('pointercancel', endPan);
  div.ondblclick = reset; // the div outlives redraws: replace, don't stack
}

let mermaidSeq = 0;

function typesetMermaid(article, current) {
  const blocks = article.querySelectorAll('.mdpv-mermaid:not(.mdpv-typeset)');
  if (blocks.length === 0) return;
  loadMermaid().then(async () => {
    for (const div of blocks) {
      if (!current()) return;
      const id = `mdpv-mermaid-${++mermaidSeq}`;
      try {
        const { svg } = await window.mermaid.render(id, div.dataset.mdpvSrc ?? div.textContent);
        if (!current()) return;
        div.innerHTML = svg; // vendored mermaid in strict mode
        div.classList.remove('mdpv-zoomed'); // a re-theme replaces a zoomed view
        addDiagramControls(div);
        div.classList.remove('mdpv-error');
        delete div.dataset.error;
      } catch (err) {
        document.getElementById(`d${id}`)?.remove(); // mermaid's error scratch node
        if (!current()) return;
        // Mid-edit the last good drawing stays, dimmed; with none, the source shows.
        if (!div.querySelector('svg')) div.textContent = div.dataset.mdpvSrc;
        div.classList.add('mdpv-error');
        div.dataset.error = String(err?.message ?? err).split('\n').slice(0, 3).join('\n');
      }
      div.classList.add('mdpv-typeset');
    }
  }, () => {});
}

/** Typeset whatever `article` needs; `current()` is false once superseded. */
export function typeset(article, features, current) {
  if (features.math !== false) typesetMath(article, current, typeof features.math === 'object' ? features.math : {});
  if (features.mermaid !== false) typesetMermaid(article, current);
}

/** Color scheme or style changed: redraw diagrams in the matching theme.
 *  Each keeps its old drawing until the new one replaces it (no reflow);
 *  failed ones show source, which has no theme. */
export function retheme(article, current) {
  mermaidLoaded?.then(() => {
    window.mermaid.initialize(mermaidConfig());
    for (const div of article.querySelectorAll('.mdpv-mermaid.mdpv-typeset:not(.mdpv-error)')) {
      div.classList.remove('mdpv-typeset');
    }
    typesetMermaid(article, current);
  });
}
