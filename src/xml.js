// @ts-check
// Lenient XML reader. The game's XML files are not always well formed
// (several top level elements, stray closing tags, odd comments), so a
// strict DOMParser is not an option. This builds a small tree instead.

/**
 * @typedef {{tag: string, attrs: Record<string, string>, children: XNode[], text: string}} XNode
 */

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** @param {string} s */
export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[/** @type {keyof typeof ENTITIES} */ (e)] ?? m;
  });
}

/** @param {string} s */
function parseAttrs(s) {
  /** @type {Record<string, string>} */
  const attrs = {};
  const re = /([^\s=\/]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>\/]+))/g;
  let m;
  while ((m = re.exec(s))) attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  return attrs;
}

/**
 * @param {string} text
 * @returns {XNode}
 */
export function parseXml(text) {
  /** @type {XNode} */
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  /** @type {XNode[]} */
  const stack = [root];
  const n = text.length;
  let i = 0;
  const addText = (/** @type {string} */ t) => {
    const top = stack[stack.length - 1];
    top.text += t;
  };
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      addText(decodeEntities(text.slice(i)));
      break;
    }
    if (lt > i) addText(decodeEntities(text.slice(i, lt)));
    if (text.startsWith('<!--', lt)) {
      const e = text.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const e = text.indexOf(']]>', lt);
      addText(text.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (text[lt + 1] === '?' || text[lt + 1] === '!') {
      const e = text.indexOf('>', lt);
      i = e < 0 ? n : e + 1;
      continue;
    }
    let j = lt + 1;
    /** @type {string | null} */
    let q = null;
    for (; j < n; j++) {
      const c = text[j];
      if (q) {
        if (c === q) q = null;
      } else if (c === '"' || c === "'") q = c;
      else if (c === '>') break;
    }
    const raw = text.slice(lt + 1, j);
    i = j + 1;
    if (raw[0] === '/') {
      const name = raw.slice(1).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClose = raw.trimEnd().endsWith('/');
    const body = selfClose ? raw.trimEnd().slice(0, -1) : raw;
    const m = /^\s*([^\s\/>]+)/.exec(body);
    if (!m) continue;
    /** @type {XNode} */
    const node = { tag: m[1], attrs: parseAttrs(body.slice(m[0].length)), children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

/** @param {XNode | undefined} node @param {string} tag */
export function child(node, tag) {
  return node?.children.find((c) => c.tag === tag);
}

/** @param {XNode | undefined} node @param {string} tag */
export function kids(node, tag) {
  return node ? node.children.filter((c) => c.tag === tag) : [];
}

/** Text of a child element, trimmed, or undefined. @param {XNode | undefined} node @param {string} tag */
export function childText(node, tag) {
  const c = child(node, tag);
  return c ? c.text.trim() : undefined;
}

/** Numeric child value with a default. @param {XNode | undefined} node @param {string} tag @param {number} def */
export function childNum(node, tag, def = 0) {
  const t = childText(node, tag);
  const v = t === undefined ? NaN : parseFloat(t);
  return Number.isFinite(v) ? v : def;
}

/** @param {string | undefined} s @param {number} def */
export function num(s, def = 0) {
  const v = s === undefined ? NaN : parseFloat(s);
  return Number.isFinite(v) ? v : def;
}

/**
 * All elements with the given tag, searching through wrapper elements
 * (newer versions wrap each file in a root element) but not inside matches.
 * @param {XNode} node @param {string} tag @param {XNode[]} [out]
 */
export function findAll(node, tag, out = []) {
  for (const c of node.children) {
    if (c.tag === tag) out.push(c);
    else findAll(c, tag, out);
  }
  return out;
}
