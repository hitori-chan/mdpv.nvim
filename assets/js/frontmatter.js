// YAML frontmatter. GitHub's file view renders it as a table, keys as the
// header row; the Obsidian style lays the same table out as Properties.
//
// A practical subset is read: `key: value`, block and inline lists, nested
// maps (joined as "sub: value"), folded and literal text. Anything else shows
// as a YAML code block, so nothing in the file goes missing.

const BLOCK_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const KEY_RE = /^([\w][\w .-]*|"[^"]+"|'[^']+'):(?:[ \t]+(.*))?$/;

const unquote = (v) => v.replace(/^(['"])(.*)\1$/, '$2');

/** @returns {[string, string[] | string][] | null} null: not in the subset */
function parsePairs(yaml) {
  const pairs = [];
  let text = false; // inside a folded (>) or literal (|) block
  for (const raw of yaml.split(/\r?\n/)) {
    const line = raw.trim();
    const last = pairs[pairs.length - 1];
    if (/^\s/.test(raw) || /^-(\s|$)/.test(raw) || (text && !line)) {
      if (!line || (!text && line.startsWith('#'))) continue;
      if (!last) return null;
      const item = text ? null : /^-(?:\s+(.*))?$/.exec(line);
      if (item) last[1] = [...(Array.isArray(last[1]) ? last[1] : []), unquote(item[1] ?? '')];
      else if (!text && KEY_RE.test(line)) {
        const [, key, value = ''] = KEY_RE.exec(line);
        const items = Array.isArray(last[1]) ? last[1] : [];
        const outer = items.at(-1)?.endsWith(': ') ? items.pop() : ''; // a map in a map: "a: b: 1"
        last[1] = [...items, `${outer}${unquote(key)}: ${unquote(value)}`];
      } else if (Array.isArray(last[1])) last[1][last[1].length - 1] += ` ${line}`;
      else last[1] = last[1] ? `${last[1]} ${line}` : line; // continued text
      continue;
    }
    text = false;
    if (!line || line.startsWith('#')) continue;
    const kv = KEY_RE.exec(line);
    if (!kv) return null;
    let value = (kv[2] ?? '').trim();
    if (/^[|>][+-]?\d*$/.test(value)) {
      text = true;
      value = '';
    }
    const list = /^\[(.*)\]$/.exec(value);
    pairs.push([unquote(kv[1]), list ? list[1].split(',').map((s) => unquote(s.trim())).filter(Boolean) : unquote(value)]);
  }
  return pairs.length ? pairs : null;
}

/** Split `src` into frontmatter and body. `offset`: source lines before the body. */
export function splitFrontmatter(src) {
  const m = src.startsWith('---') ? BLOCK_RE.exec(src) : null;
  // No `key:` line at all: a thematic break, not frontmatter.
  if (!m || !m[1].split(/\r?\n/).some((l) => KEY_RE.test(l.trimEnd()))) return { body: src, offset: 0, node: null };
  const pairs = parsePairs(m[1]);
  return {
    body: src.slice(m[0].length),
    offset: m[0].split('\n').length - 1,
    node: pairs ? table(pairs) : code(m[1]),
  };
}

function table(pairs) {
  const el = document.createElement('table');
  el.dataset.tableType = 'yaml-metadata'; // GitHub's marker for this table
  const head = el.createTHead().insertRow();
  const row = el.createTBody().insertRow();
  for (const [key, value] of pairs) {
    head.appendChild(document.createElement('th')).textContent = key;
    const cell = row.insertCell();
    if (!Array.isArray(value)) {
      cell.textContent = value;
      continue;
    }
    value.forEach((v, i) => {
      if (i) cell.append(', ');
      const item = cell.appendChild(document.createElement('span'));
      item.className = 'mdpv-item';
      item.textContent = v;
    });
  }
  return el;
}

function code(yaml) {
  const pre = document.createElement('pre');
  const el = pre.appendChild(document.createElement('code'));
  el.className = 'language-yaml';
  el.textContent = `${yaml}\n`;
  return pre;
}
