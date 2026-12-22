// Markdown -> GitHub-shaped DOM, diffed into the page.
//
// Pipeline: markdown-it (syntax.js) -> DOMPurify (only when the source carries
// raw HTML) -> DOM passes that reshape the output into the markup GitHub emits
// (alerts/callouts, heading anchors, footnotes), so github-markdown-css styles
// it 1:1 -> patch.js, which diffs it into the live article block by block.

import { splitFrontmatter } from './frontmatter.js';
import { highlightCode } from './highlight.js';
import { OCTICON } from './icons.js';
import { patch } from './patch.js';
import { schemePictures } from './scheme.js';
import { createParser, slug } from './syntax.js';

// --- GitHub-shaped DOM passes ------------------------------------------------

function addHeadingAnchors(root) {
  const seen = new Map(); // id -> suffixes handed out; suffixed ids count as taken
  for (const h of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const base = slug(h.textContent || '');
    if (!base) continue;
    let id = base;
    while (seen.has(id)) {
      seen.set(base, seen.get(base) + 1);
      id = `${base}-${seen.get(base)}`;
    }
    seen.set(id, 0);
    h.id = id;
    const a = document.createElement('a');
    a.className = 'anchor';
    a.href = `#${id}`;
    a.setAttribute('aria-hidden', 'true');
    a.tabIndex = -1;
    a.innerHTML = OCTICON.link;
    h.prepend(a);
  }
}

// > [!NOTE] blockquotes -> GitHub's <div class="markdown-alert ..."> markup.
// GitHub's five alerts render exactly as on GitHub; the rest of Obsidian's
// callout vocabulary rides on the same markup, as do Obsidian's extras on
// every type: a custom title, [!type]- / [!type]+ folding into <details>,
// and nesting. Where the vocabularies collide, GitHub wins.
const CALLOUT_ICON = {
  note: 'info',
  tip: 'lightBulb',
  important: 'report',
  warning: 'alert',
  caution: 'stop',
  abstract: 'note',
  info: 'info',
  todo: 'checklist',
  success: 'checkCircle',
  question: 'question',
  failure: 'xCircle',
  danger: 'zap',
  bug: 'bug',
  example: 'listUnordered',
  quote: 'quote',
};
const CALLOUT_ALIAS = {
  summary: 'abstract',
  tldr: 'abstract',
  hint: 'tip',
  check: 'success',
  done: 'success',
  help: 'question',
  faq: 'question',
  attention: 'warning',
  fail: 'failure',
  missing: 'failure',
  error: 'danger',
  cite: 'quote',
};
const CALLOUT_RE = /^\[!([A-Za-z]+)(?:\|[^\]\n]*)?\]([-+]?)(?:[ \t]+|(?=\r?\n|$))/;

// Detach the rest of the marker line — the custom title, which may hold
// inline markup. The line ends at a softbreak "\n" in a text node or a <br>.
function detachTitleLine(p) {
  const frag = document.createDocumentFragment();
  while (p.firstChild) {
    const node = p.firstChild;
    if (node.nodeType === Node.TEXT_NODE) {
      const cut = node.nodeValue.search(/\r?\n/);
      if (cut !== -1) {
        frag.appendChild(document.createTextNode(node.nodeValue.slice(0, cut)));
        node.nodeValue = node.nodeValue.slice(cut).replace(/^\r?\n/, '');
        break;
      }
    } else if (node.nodeName === 'BR') {
      node.remove();
      break;
    }
    frag.appendChild(node);
  }
  return frag;
}

function transformCallouts(root) {
  for (const bq of root.querySelectorAll('blockquote')) {
    const first = bq.firstElementChild;
    const text = first?.tagName === 'P' ? first.firstChild : null;
    const m = text?.nodeType === Node.TEXT_NODE ? CALLOUT_RE.exec(text.nodeValue) : null;
    if (!m) continue;
    const raw = m[1].toLowerCase();
    const kind = CALLOUT_ICON[raw] ? raw : CALLOUT_ALIAS[raw];
    if (!kind) continue; // unknown type: stays a blockquote, like on GitHub

    text.nodeValue = text.nodeValue.slice(m[0].length);
    const custom = detachTitleLine(first);
    if (!first.textContent.trim() && first.children.length === 0) first.remove();
    // What's left of the paragraph starts on the line after the marker.
    else if (first.dataset.sourceLine) first.dataset.sourceLine = String(+first.dataset.sourceLine + 1);

    const fold = m[2];
    const box = document.createElement(fold ? 'details' : 'div');
    box.className = `markdown-alert markdown-alert-${kind}`;
    const line = bq.getAttribute('data-source-line');
    if (line) box.setAttribute('data-source-line', line);
    if (bq.id) box.id = bq.id; // block ID
    if (fold === '+') box.open = true;

    const title = document.createElement(fold ? 'summary' : 'p');
    title.className = 'markdown-alert-title';
    title.innerHTML = OCTICON[CALLOUT_ICON[kind]];
    if (custom.textContent.trim()) {
      // One <span> flex item keeps the spaces between inline elements.
      title.appendChild(document.createElement('span')).appendChild(custom);
    } else {
      title.append(m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase());
    }
    if (fold) title.insertAdjacentHTML('beforeend', OCTICON.chevronDown);

    box.appendChild(title);
    box.append(...bq.childNodes);
    bq.replaceWith(box);
  }
}

// markdown-it-footnote -> GitHub's footnote markup: <section data-footnotes>
// with an sr-only heading, bare superscript numbers, "↩" backrefs.
function polishFootnotes(root) {
  const section = root.querySelector('section.footnotes');
  if (!section) return;
  section.setAttribute('data-footnotes', '');
  root.querySelector('hr.footnotes-sep')?.remove(); // .footnotes has a border-top
  const label = document.createElement('h2');
  label.className = 'sr-only';
  label.id = 'footnote-label';
  label.textContent = 'Footnotes';
  section.prepend(label);
  for (const ref of root.querySelectorAll('sup.footnote-ref > a')) {
    ref.textContent = ref.textContent.replace(/^\[(\d+)(?::\d+)?\]$/, '$1'); // [1], [1:2] -> 1
    ref.setAttribute('data-footnote-ref', '');
    ref.setAttribute('aria-describedby', 'footnote-label');
  }
  for (const back of root.querySelectorAll('a.footnote-backref')) {
    back.classList.add('data-footnote-backref');
    back.textContent = '↩';
    const nth = /:(\d+)$/.exec(back.getAttribute('href') ?? '');
    if (nth) back.appendChild(document.createElement('sup')).textContent = String(+nth[1] + 1);
  }
}

// Code blocks get a wrapper: it anchors GitHub's hover copy button and the
// language label (data-lang) while the <pre> scrolls. Added to the detached
// copy, so both sides of the diff carry it.
function wrapCode(root) {
  for (const pre of root.querySelectorAll('pre')) {
    const code = pre.querySelector(':scope > code');
    if (!code) continue;
    const wrap = document.createElement('div');
    wrap.className = 'mdpv-pre';
    const lang = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1];
    if (lang) wrap.dataset.lang = lang;
    if (/[\u2500-\u257f]/.test(code.textContent)) wrap.classList.add('mdpv-art'); // box drawings must not wrap
    pre.replaceWith(wrap);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mdpv-copy';
    btn.title = 'Copy';
    btn.setAttribute('aria-label', 'Copy code');
    btn.innerHTML = OCTICON.copy;
    wrap.append(pre, btn);
  }
}

// Tables get a wrapper that scrolls when one is too wide (tables.js), so the
// table itself keeps real table layout.
function wrapTables(root) {
  for (const table of root.querySelectorAll('table:not([data-table-type])')) {
    if (table.parentElement?.closest('table')) continue; // layout tables in raw HTML
    const wrap = document.createElement('div');
    wrap.className = 'mdpv-table';
    table.replaceWith(wrap);
    wrap.append(table);
  }
}

// Paths, URLs and identifiers have no spaces to break at: one in a table cell
// would claim its whole length and squeeze every other column. Offer a break
// after each separator; short code in a cell stays in one piece instead.
const LONG = 24;
const LONG_IN_CELL = 16;
const SEPARATOR_RE = /(?<=[/\\._:=&?,@#-])(?=[\p{L}\p{N}])/u;

function softenLongTokens(root) {
  const split = (el) => {
    const text = el.firstChild;
    if (el.childNodes.length !== 1 || text.nodeType !== Node.TEXT_NODE) return;
    const parts = text.nodeValue.split(SEPARATOR_RE);
    if (parts.length > 1) el.replaceChildren(...parts.flatMap((part, i) => (i ? [document.createElement('wbr'), part] : [part])));
  };
  for (const code of root.querySelectorAll(':not(pre) > code')) {
    const inCell = code.closest('td, th');
    if (code.textContent.length > (inCell ? LONG_IN_CELL : LONG)) split(code);
    else if (inCell) code.classList.add('mdpv-nowrap');
  }
  for (const a of root.querySelectorAll('a[href]')) {
    if (a.textContent.length > LONG && !/\s/.test(a.textContent)) split(a);
  }
}

// Relative resources resolve against the file's directory through the /f/
// route, like on GitHub. `bust` (set after the follower switched buffers)
// keeps a same-named image from another directory out of the image cache.
const ABSOLUTE_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i;

function rewriteRelativeUrls(root, base, bust) {
  const rewrite = (el, attr, busted) => {
    const v = el.getAttribute(attr);
    if (!v || ABSOLUTE_RE.test(v)) return;
    const q = busted && bust ? `${v.includes('?') ? '&' : '?'}b=${bust}` : '';
    el.setAttribute(attr, `${base}/${v}${q}`);
  };
  for (const el of root.querySelectorAll('img[src], video[src], audio[src], source[src]')) rewrite(el, 'src', true);
  for (const el of root.querySelectorAll('video[poster]')) rewrite(el, 'poster', true);
  for (const el of root.querySelectorAll('img[srcset], source[srcset]')) {
    // "url descriptor, url descriptor": rewrite each url.
    const set = el.getAttribute('srcset').split(/,\s+/).map((entry) => {
      const [url, ...descriptor] = entry.trim().split(/\s+/);
      return [ABSOLUTE_RE.test(url) ? url : `${base}/${url}`, ...descriptor].join(' ');
    });
    el.setAttribute('srcset', set.join(', '));
  }
  for (const el of root.querySelectorAll('a[href]')) rewrite(el, 'href', false);
}

// Typeset targets become placeholder <div>/<span>s carrying their source in
// data-mdpv-src *before* the diff, so a typeset node and its regenerated
// placeholder share a tag, pair up in morphdom, and skip re-typesetting when
// the source didn't change.
function normalizeTypeset(root, features) {
  const swap = (code, cls) => {
    const div = document.createElement('div');
    div.className = cls;
    div.textContent = code.textContent;
    const line = code.getAttribute('data-source-line');
    if (line) div.setAttribute('data-source-line', line);
    code.parentElement.replaceWith(div);
  };
  if (features.math !== false) {
    for (const code of root.querySelectorAll('pre > code.language-math')) swap(code, 'mdpv-math mdpv-math-display');
  }
  if (features.mermaid !== false) {
    for (const code of root.querySelectorAll('pre > code.language-mermaid')) swap(code, 'mdpv-mermaid');
  }
  for (const el of root.querySelectorAll('.mdpv-math, .mdpv-mermaid')) el.dataset.mdpvSrc = el.textContent;
}

// --- Renderer ----------------------------------------------------------------

// Raw HTML only enters the output through html_block and html_inline tokens.
// Without one, the output is markdown-it's own escaped markup with validated
// links — safe by construction, the html: false guarantee — so the sanitizer,
// the costliest step, is skipped; tags mentioned in code don't count. The page
// CSP stays the backstop either way.
const hasRawHtml = (tokens) =>
  tokens.some((t) => t.type === 'html_block' || t.type === 'html_inline' || (t.children && hasRawHtml(t.children)));
const inert = document.implementation.createHTMLDocument('');
const PURIFY = {
  FORBID_TAGS: ['style'], // GitHub strips <style> from markdown too
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
};

/**
 * Build a renderer for `article`. features: the editor's feature flags;
 * tasks: render task checkboxes clickable (live previews).
 * render(src, {base, bust, readonly}) diffs the new rendering into the page.
 */
export function createRenderer(article, features, { tasks }) {
  const md = createParser(features, { tasks });

  return function render(src, { base, bust = 0, readonly = false }) {
    const { body, offset, node } = splitFrontmatter(src);
    const env = { lineOffset: offset };
    const tokens = md.parse(body, env);
    let html = md.renderer.render(tokens, md.options, env);
    if (hasRawHtml(tokens)) html = window.DOMPurify.sanitize(html, PURIFY);

    // Post-process a copy in an inert document (its images don't load), then
    // diff it into the live article.
    const next = inert.createElement('article');
    next.innerHTML = html;
    if (node) next.prepend(node);
    transformCallouts(next);
    addHeadingAnchors(next);
    polishFootnotes(next);
    rewriteRelativeUrls(next, base, bust);
    schemePictures(next);
    normalizeTypeset(next, features);
    softenLongTokens(next);
    highlightCode(next, { render: true });
    wrapCode(next);
    wrapTables(next);
    if (readonly) {
      // An attribute (not just the property), so the diff carries it.
      for (const box of next.querySelectorAll('input.task-list-item-checkbox')) box.setAttribute('disabled', '');
    }
    patch(article, next);
  };
}
