// The markdown dialect: GitHub's (GFM, math, footnotes, emoji) plus Obsidian's
// (wikilinks, embeds, ==highlights==, %%comments%%, #tags, block IDs, image
// sizes, inline footnotes), all at once, as markdown-it plugins. Alerts and
// callouts are DOM passes (render.js).

// Math is parsed into inert placeholders (rules adapted from
// markdown-it-katex, MIT); KaTeX lazy-loads and typesets them after the
// diff. GitHub's delimiters: $…$, $`…`$, $$…$$, and ```math fences (fences
// are handled at the DOM stage). Like GitHub, a $ touching a word on its outer
// side is no delimiter: `$HOME/bin:$PATH` and `US$5` stay text.
const WORD_RE = /[\p{L}\p{N}]/u;

function mathPlugin(md) {
  const isWord = (ch) => ch !== undefined && WORD_RE.test(ch);
  function validDelim(state, pos) {
    const prev = state.src[pos - 1];
    const next = state.src[pos + 1];
    return {
      canOpen: next !== undefined && !/\s/.test(next) && !isWord(prev),
      canClose: !/\s/.test(prev) && !isWord(next),
    };
  }

  function mathInline(state, silent) {
    if (state.src[state.pos] !== '$') return false;
    if (!validDelim(state, state.pos).canOpen) {
      if (!silent) state.pending += '$';
      state.pos += 1;
      return true;
    }
    const start = state.pos + 1;
    let match = start;
    while ((match = state.src.indexOf('$', match)) !== -1) {
      let pos = match - 1;
      while (state.src[pos] === '\\') pos -= 1;
      if ((match - pos) % 2 === 1) break; // unescaped $
      match += 1;
    }
    if (match === -1) {
      if (!silent) state.pending += '$';
      state.pos = start;
      return true;
    }
    if (match - start === 0) {
      if (!silent) state.pending += '$$';
      state.pos = start + 1;
      return true;
    }
    let tex = state.src.slice(start, match);
    const quoted = /^`([^`]+)`$/.exec(tex);
    // A lone backtick inside belongs to a code span, not to math.
    if (!validDelim(state, match).canClose || (!quoted && tex.includes('`'))) {
      if (!silent) state.pending += '$';
      state.pos = start;
      return true;
    }
    if (quoted) tex = quoted[1];
    if (!silent) {
      const token = state.push('math_inline', 'math', 0);
      token.markup = '$';
      token.content = tex;
    }
    state.pos = match + 1;
    return true;
  }

  function mathBlock(state, start, end, silent) {
    let pos = state.bMarks[start] + state.tShift[start];
    let max = state.eMarks[start];
    if (pos + 2 > max || state.src.slice(pos, pos + 2) !== '$$') return false;
    pos += 2;
    let firstLine = state.src.slice(pos, max);
    let lastLine = '';
    let found = false;
    let next = start;
    if (firstLine.trim().slice(-2) === '$$') {
      firstLine = firstLine.trim().slice(0, -2); // single-line $$…$$
      found = true;
    }
    while (!found) {
      next += 1;
      if (next >= end) break;
      pos = state.bMarks[next] + state.tShift[next];
      max = state.eMarks[next];
      if (pos < max && state.tShift[next] < state.blkIndent) break;
      if (state.src.slice(pos, max).trim().slice(-2) === '$$') {
        const lastPos = state.src.slice(0, max).lastIndexOf('$$');
        lastLine = state.src.slice(pos, lastPos);
        found = true;
      }
    }
    if (!found) return false; // unclosed $$: leave the text alone (GitHub does too)
    if (silent) return true;
    const token = state.push('math_block', 'math', 0);
    token.block = true;
    token.content =
      (firstLine.trim() ? firstLine + '\n' : '') +
      state.getLines(start + 1, next, state.tShift[start], true) +
      (lastLine.trim() ? lastLine : '');
    token.map = [start, next + 1];
    token.markup = '$$';
    state.line = next + 1;
    return true;
  }

  md.inline.ruler.after('escape', 'math_inline', mathInline);
  md.block.ruler.after('blockquote', 'math_block', mathBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
  md.renderer.rules.math_inline = (tokens, i) =>
    `<span class="mdpv-math">${md.utils.escapeHtml(tokens[i].content)}</span>`;
  md.renderer.rules.math_block = (tokens, i, opts, env, self) =>
    `<div class="mdpv-math mdpv-math-display"${self.renderAttrs(tokens[i])}>${md.utils.escapeHtml(tokens[i].content)}</div>`;
}

// github-slugger's ids: drop punctuation, symbols and emoji, keep letters (with
// their combining marks), digits, `_` and `-`.
export const slug = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');

// Obsidian image size: `300` or `300x200` after a `|`.
const SIZE_RE = /^(\d+)(?:x(\d+))?$/;

function setSize(token, size) {
  token.attrSet('width', size[1]);
  if (size[2]) token.attrSet('height', size[2]);
}

// Obsidian wikilinks: [[Page]], [[Page|alias]], [[Page#Heading]],
// [[Page#^block-id]], and ![[img.png]] / ![[img.png|300]] embeds. A target
// without a known extension resolves to <page>.md, so vault-style links go
// through the /f/ route like any relative link. Hrefs pass markdown-it's link
// validation like every other link.
const WIKI_EXT_RE = /\.(md|markdown|png|jpe?g|gif|svg|webp|avif|bmp|ico|pdf|txt|mp[34]|webm|ogg|wav|mov)$/i;
const WIKI_IMG_RE = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;

function wikilinkPlugin(md) {
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    const src = state.src;
    let pos = state.pos;
    const embed = src.charCodeAt(pos) === 0x21; /* ! */
    if (embed) pos += 1;
    if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b /* [[ */) return false;
    const close = src.indexOf(']]', pos + 2);
    if (close === -1) return false;
    const inner = src.slice(pos + 2, close);
    if (!inner.trim() || /[[\]\n]/.test(inner)) return false;
    const bar = inner.indexOf('|');
    const target = (bar === -1 ? inner : inner.slice(0, bar)).trim();
    const alias = bar === -1 ? '' : inner.slice(bar + 1).trim();
    const hashAt = target.indexOf('#');
    const page = (hashAt === -1 ? target : target.slice(0, hashAt)).trim();
    const heading = hashAt === -1 ? '' : target.slice(hashAt + 1).trim();
    if (!page && !heading) return false;
    const block = /^\^[A-Za-z0-9-]+$/.test(heading);
    const hash = !heading ? '' : block ? `#${heading}` : `#${slug(heading)}`;
    const href = (page ? md.normalizeLink(WIKI_EXT_RE.test(page) ? page : `${page}.md`) : '') + hash;
    if (!md.validateLink(href)) return false;
    if (!silent) {
      if (embed && page && WIKI_IMG_RE.test(page)) {
        const size = SIZE_RE.exec(alias);
        const img = state.push('image', 'img', 0);
        img.attrs = [['src', href], ['alt', '']];
        if (size) setSize(img, size);
        const alt = new state.Token('text', '', 0);
        alt.content = (!size && alias) || page;
        img.children = [alt];
      } else {
        // Non-image embeds degrade to a plain link (no transclusion).
        const open = state.push('link_open', 'a', 1);
        open.attrs = [['href', href]];
        open.markup = 'wikilink';
        state.push('text', '', 0).content = alias || target;
        state.push('link_close', 'a', -1);
      }
    }
    state.pos = close + 2;
    return true;
  });
}

// Obsidian comments: %%inline%% and %%-delimited blocks render nothing. A %%
// right after a word is text (`100%%` in a printf), so nothing goes missing.
function commentPlugin(md) {
  md.inline.ruler.before('emphasis', 'comment', (state) => {
    const pos = state.pos;
    if (state.src.charCodeAt(pos) !== 0x25 || state.src.charCodeAt(pos + 1) !== 0x25 /* %% */) return false;
    if (pos > 0 && /[\p{L}\p{N}%]/u.test(state.src[pos - 1])) return false;
    const close = state.src.indexOf('%%', pos + 2);
    if (close === -1) return false;
    state.pos = close + 2;
    return true;
  });

  // A block opens with %% at the start of a line and runs, blank lines
  // included, to a %% that ends a line.
  md.block.ruler.before(
    'fence',
    'comment',
    (state, start, end, silent) => {
      if (state.sCount[start] - state.blkIndent >= 4) return false;
      const open = state.bMarks[start] + state.tShift[start];
      if (state.src.charCodeAt(open) !== 0x25 || state.src.charCodeAt(open + 1) !== 0x25) return false;
      for (let line = start, from = open + 2; line < end; line += 1) {
        if (line > start) {
          if (!state.isEmpty(line) && state.sCount[line] < state.blkIndent) return false; // left the container
          from = state.bMarks[line] + state.tShift[line];
        }
        const close = state.src.indexOf('%%', from);
        if (close === -1) return false;
        const max = state.eMarks[line];
        if (close + 2 > max) continue;
        if (state.src.slice(close + 2, max).trim()) return false; // text after: inline comment
        if (!silent) state.line = line + 1;
        return true;
      }
      return false;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  );
}

// Obsidian tags: #tag, #nested/tag after whitespace or at the start of a
// block; at least one non-digit (#1984 stays text).
const TAG_RE = /#([\p{L}\p{N}_/-]+)/uy;

function tagPlugin(md) {
  md.inline.ruler.before('emphasis', 'tag', (state, silent) => {
    const pos = state.pos;
    if (state.src.charCodeAt(pos) !== 0x23 /* # */) return false;
    if (pos > 0 && !md.utils.isWhiteSpace(state.src.charCodeAt(pos - 1))) return false;
    TAG_RE.lastIndex = pos;
    const m = TAG_RE.exec(state.src);
    if (!m || /^\d+$/.test(m[1])) return false;
    if (!silent) {
      state.push('tag_open', 'span', 1).attrs = [['class', 'mdpv-tag']];
      state.push('text', '', 0).content = m[0];
      state.push('tag_close', 'span', -1);
    }
    state.pos += m[0].length;
    return true;
  });
}

// Obsidian image size in markdown images: ![alt|300](img.png).
function imageSizePlugin(md) {
  md.core.ruler.after('inline', 'image_size', (state) => {
    for (const block of state.tokens) {
      if (block.type !== 'inline') continue;
      for (const t of block.children) {
        const bar = t.type === 'image' ? t.content.lastIndexOf('|') : -1;
        const size = bar === -1 ? null : SIZE_RE.exec(t.content.slice(bar + 1).trim());
        if (!size) continue;
        setSize(t, size);
        const alt = new state.Token('text', '', 0);
        alt.content = t.content = t.content.slice(0, bar).trimEnd();
        t.children = [alt];
      }
    }
  });
}

// Obsidian block IDs. A trailing " ^id" names its paragraph (or tight list
// item); a "^id" paragraph of its own names the block before it. The marker
// is hidden; the block gets id="^id", the target of [[#^id]].
const BLOCK_ID_RE = /(?:^|[ \t])\^([A-Za-z0-9-]+)$/;

function blockIdPlugin(md) {
  // The open token of the block that ends at tokens[i] (or is tokens[i]).
  const blockOpen = (tokens, i) => {
    if (tokens[i].nesting === 0) return tokens[i];
    for (let j = i - 1; j >= 0; j -= 1) {
      if (tokens[j].nesting === 1 && tokens[j].level === tokens[i].level) return tokens[j];
    }
    return null;
  };

  md.core.ruler.after('inline', 'block_id', (state) => {
    const tokens = state.tokens;
    for (let i = 1; i < tokens.length; i += 1) {
      const t = tokens[i];
      const open = tokens[i - 1];
      if (t.type !== 'inline' || open.type !== 'paragraph_open' || !t.children.length) continue;
      const last = t.children[t.children.length - 1];
      const m = last.type === 'text' ? BLOCK_ID_RE.exec(last.content) : null;
      // Starts the text: only after a line break or as the whole paragraph.
      if (!m || (m[0][0] === '^' && t.children.length > 1 && t.children.at(-2).type !== 'softbreak')) continue;
      const id = `^${m[1]}`;

      // Standalone: names the previous sibling block, if there is one.
      if (t.children.length === 1 && m.index === 0) {
        const prev = i >= 2 && tokens[i - 2].nesting !== 1 ? blockOpen(tokens, i - 2) : null;
        if (!prev) continue;
        prev.attrSet('id', id);
        tokens.splice(i - 1, 3);
        i -= 2;
        continue;
      }

      // Trailing: names the paragraph, or the list item a tight list hides it in.
      last.content = last.content.slice(0, m.index);
      if (!last.content && t.children.at(-2)?.type === 'softbreak') t.children.splice(-2, 2);
      let target = open;
      if (open.hidden) {
        target = null;
        for (let j = i - 2; j >= 0 && !target; j -= 1) {
          if (tokens[j].nesting === 1 && tokens[j].level === open.level - 1) target = tokens[j];
        }
      }
      target?.attrSet('id', id);
    }
  });
}

// Every block element carries its markdown source line, so the page can
// scroll to the editor cursor and map clicks back to the source.
// env.lineOffset accounts for a frontmatter block removed before parsing.
function sourceLinePlugin(md) {
  md.core.ruler.push('mdpv_source_lines', (state) => {
    const offset = 1 + (state.env.lineOffset || 0);
    for (const t of state.tokens) {
      if (t.map && t.nesting !== -1) t.attrSet('data-source-line', String(t.map[0] + offset));
    }
  });
}

// Bare links, GitHub's way: only with a scheme or a leading `www.` (and email
// addresses). linkify-it would also take any word ending in a country code:
// README.md, main.rs, deploy.sh.
function autolinks(md) {
  let host;
  md.linkify.set({ fuzzyLink: false });
  md.linkify.add('www.', {
    validate(text, pos, self) {
      host ??= new RegExp(`^${self.re.src_host_port_strict}${self.re.src_path}`, 'i');
      return host.exec(text.slice(pos))?.[0].length ?? 0;
    },
    normalize(match) {
      match.url = `http://${match.url}`;
    },
  });
}

/** The markdown-it instance for `features` (the editor's feature flags);
 *  `tasks`: task checkboxes are clickable. */
export function createParser(features, { tasks }) {
  const md = window
    .markdownit({ html: true, linkify: true, typographer: false })
    .use(window.markdownitTaskLists, { enabled: tasks })
    .use(window.markdownitFootnote)
    .use(window.markdownitMark)
    .use(autolinks)
    .use(wikilinkPlugin)
    .use(commentPlugin)
    .use(tagPlugin)
    .use(imageSizePlugin)
    .use(blockIdPlugin);
  // :shortcodes: only: GitHub leaves emoticons alone, and `:/` is a path.
  if (features.emoji !== false && window.markdownitEmoji) md.use(window.markdownitEmoji, { shortcuts: {} });
  if (features.math !== false) md.use(mathPlugin);
  return md.use(sourceLinePlugin);
}
