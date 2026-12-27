// The help index: TOMLIN OS's own words, read from the source at build time, for Assistant's Help (search_help and the
// passages a plain help question is sent with: src/ai/help/search.ts). Nothing is written by hand for it: each app's
// menus (every item as "Menu › Item", with its keys), its toolbar buttons and other buttons' titles, its dialogs' titles,
// texts and buttons, the Keys lists (CAD Draft's Help › Keys, Photo Editor's, the desktop's Keyboard shortcuts), CAD
// Draft's Help › What CAD Draft does, and the README. So each release's answers name that release's places.
//
// The source is read as text, not run: a small reader skips strings, comments and regular expressions to find the
// matching bracket, and takes only plain string literals (a label worked out by code is left out, not guessed).
//   node tools/help-index.mjs [out-file]      (tools/build.mjs writes it into out/app/help-index.json)
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The most letters one passage holds; a longer list or section is cut into parts at line or paragraph ends. */
export const PART_LETTERS = 900;

// ---- Reading source text ----

const PAIRS = { '(': ')', '[': ']', '{': '}' };

/** The last character before `i` that is not white space ('' at the start). */
function before(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  return j < 0 ? '' : src[j];
}

/** Where a string that starts at `i` ends (one past its closing quote). A template's ${...} parts are skipped whole. */
function endOfString(src, i) {
  const q = src[i];
  i++;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (q === '`' && c === '$' && src[i + 1] === '{') {
      i = closeOf(src, i + 1) + 1;
      continue;
    }
    if (c === q) return i + 1;
    if (c === '\n' && q !== '`') return i;
    i++;
  }
  return i;
}

function endOfRegex(src, i) {
  i++;
  let inClass = false;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '\n') return i;
    if (inClass) {
      if (c === ']') inClass = false;
    } else if (c === '[') inClass = true;
    else if (c === '/') {
      i++;
      while (/[a-z]/i.test(src[i] ?? '')) i++;
      return i;
    }
    i++;
  }
  return i;
}

/** One past a string, comment or regular expression starting at `i`; -1 when none starts there. */
function skip(src, i) {
  const c = src[i];
  if (c === '"' || c === "'" || c === '`') return endOfString(src, i);
  if (c !== '/') return -1;
  if (src[i + 1] === '/') {
    const n = src.indexOf('\n', i);
    return n < 0 ? src.length : n;
  }
  if (src[i + 1] === '*') {
    const n = src.indexOf('*/', i + 2);
    return n < 0 ? src.length : n + 2;
  }
  const b = before(src, i);
  if (b === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(b) || /\b(?:return|typeof|case)\s*$/.test(src.slice(Math.max(0, i - 10), i))) return endOfRegex(src, i);
  return -1;
}

/** The index of the bracket that closes the one at `open`. */
export function closeOf(src, open) {
  const stack = [PAIRS[src[open]]];
  let i = open + 1;
  while (i < src.length) {
    const s = skip(src, i);
    if (s >= 0) {
      i = s;
      continue;
    }
    const c = src[i];
    if (PAIRS[c]) stack.push(PAIRS[c]);
    else if (c === ')' || c === ']' || c === '}') {
      stack.pop();
      if (!stack.length) return i;
    }
    i++;
  }
  return src.length - 1;
}

/** The parts of a bracketed list (an array, an object, a call's arguments), split at its own commas. */
export function partsOf(text) {
  const t = text.trim();
  const out = [];
  let depth = 0;
  let from = 1;
  let i = 1;
  const end = closeOf(t, 0);
  while (i < end) {
    const s = skip(t, i);
    if (s >= 0) {
      i = s;
      continue;
    }
    const c = t[i];
    if (PAIRS[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(bare(t.slice(from, i)));
      from = i + 1;
    }
    i++;
  }
  const last = bare(t.slice(from, end));
  if (last) out.push(last);
  return out;
}

/** A part without the comments before it. */
const bare = part => part.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/, '').trim();

/** Where a top-level `mark` (such as "=>" or "?") is in an expression; -1 when it is not there outside brackets. */
function topLevel(t, mark) {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const s = skip(t, i);
    if (s >= 0) {
      i = s - 1;
      continue;
    }
    const c = t[i];
    if (PAIRS[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && t.startsWith(mark, i)) return i;
  }
  return -1;
}

const ESCAPES = { n: '\n', t: '\t', r: '', '\\': '\\', "'": "'", '"': '"', '`': '`' };

/** A plain string literal's text ('...', "..." or `...`); a template's ${...} parts become "…" only when `loose`. Else null. */
export function literal(text, loose = false) {
  let t = String(text ?? '').trim().replace(/\s+as\s+const$/, '');
  if (!t || !`'"\``.includes(t[0]) || endOfString(t, 0) !== t.length) {
    // 'a' + 'b' (and, when loose, 'Tools: ' + something worked out): the pieces joined.
    const plus = t.split(/\s*\+\s*(?=['"`])|(?<=['"`])\s*\+\s*/);
    if (plus.length > 1 && plus.every(p => literal(p, loose) !== null)) return plus.map(p => literal(p, loose)).join('');
    return null;
  }
  const q = t[0];
  let body = t.slice(1, -1);
  if (q === '`') {
    let out = '';
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '\\') {
        out += body.slice(i, i + 2);
        i++;
      } else if (body[i] === '$' && body[i + 1] === '{') {
        if (!loose) return null;
        out += '…';
        i = closeOf(body, i + 1);
      } else out += body[i];
    }
    body = out;
  }
  return body.replace(/\\u\{?([0-9a-fA-F]{2,6})\}?|\\(.)/g, (_, hex, ch) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ESCAPES[ch] ?? ch));
}

/** An object literal's own properties (name to value text); shorthand and spread parts are left out. */
export function propsOf(text) {
  const out = {};
  for (const part of partsOf(text)) {
    const m = part.match(/^(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*/);
    if (m) out[m[1] ?? m[2] ?? m[3]] = part.slice(m[0].length);
  }
  return out;
}

/** The text of a whole bracketed expression starting at `open`. */
const bracketed = (src, open) => src.slice(open, closeOf(src, open) + 1);

// ---- Where a name is defined ----

/**
 * What a function or constant named `name` gives, as source text: an array literal when it returns or holds one,
 * else its body or value. Searched in each of `sources`, first found wins. Null when not found.
 */
function definition(name, sources) {
  const n = name.replace(/[$]/g, '\\$');
  for (const src of sources) {
    const re = new RegExp(`(?:\\b(?:const|let|var)\\s+${n}\\b[^=;]*?=\\s*|\\bfunction\\s+${n}\\s*(?=[(<]))`, 'g');
    let m;
    while ((m = re.exec(src))) {
      let i = m.index + m[0].length;
      if (src[i] === '<') i = src.indexOf('(', i);
      if (src[i] === '(' && /function\s/.test(m[0])) {
        const close = closeOf(src, i);
        // Past a return type written as an object type ("): { label: string } {").
        let j = close + 1;
        while (/\s/.test(src[j] ?? '')) j++;
        if (src[j] === ':') {
          j++;
          while (/\s/.test(src[j] ?? '')) j++;
          if (src[j] === '{') j = closeOf(src, j) + 1;
        }
        const body = src.indexOf('{', j);
        return bodyValue(bracketed(src, body));
      }
      if (src[i] === '(' || /^async\s*\(/.test(src.slice(i))) {
        if (src[i] !== '(') i = src.indexOf('(', i);
        const close = closeOf(src, i);
        const arrow = src.slice(close + 1).match(/^\s*(?::[^=]*?)?=>\s*/);
        if (!arrow) return src.slice(i, closeOf(src, i) + 1);
        const at = close + 1 + arrow[0].length;
        if (src[at] === '{') return bodyValue(bracketed(src, at));
        return valueAt(src, at);
      }
      return valueAt(src, i);
    }
  }
  return null;
}

/** A function body's returned array (its first `return [`), else its returned object, else the body itself. */
function bodyValue(body) {
  const at = body.search(/\breturn\s*\[/);
  if (at >= 0) return bracketed(body, body.indexOf('[', at));
  const obj = body.search(/\breturn\s*\{/);
  return obj >= 0 ? bracketed(body, body.indexOf('{', obj)) : body;
}

/** The expression starting at `i`, up to its end (a bracket's close, else the end of the statement). */
function valueAt(src, i) {
  if (PAIRS[src[i]]) {
    const close = closeOf(src, i);
    // A call or member after it: "[...].join('\n\n')" is kept whole.
    const tail = src.slice(close + 1).match(/^(?:\.[\w$]+\s*\([^()]*\))+/);
    return src.slice(i, close + 1 + (tail ? tail[0].length : 0));
  }
  let j = i;
  let depth = 0;
  while (j < src.length) {
    const s = skip(src, j);
    if (s >= 0) {
      j = s;
      continue;
    }
    const c = src[j];
    if (PAIRS[c]) depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && c === ';') break;
    else if (depth === 0 && c === '\n') {
      // A new line ends it unless the expression plainly goes on (a ternary, a join, an operator at either end).
      const next = src.slice(j + 1).match(/^\s*(\S)/)?.[1] ?? '';
      if (!/[?:.+|&,]/.test(next) && !/[?:=+|&,(]/.test(before(src, j))) break;
    }
    j++;
  }
  return src.slice(i, j);
}

// ---- Menus ----

/** Calls that only change items from one form to another: their first argument is the list. */
const WRAPPERS = new Set(['fromMenuItems', 'barItems']);

/**
 * The items an expression gives (an array, a function giving one, a call, a spread...): `{ label, keys, sub }`, read
 * from plain literals only.
 */
function itemsOf(expr, sources, depth = 0) {
  const t = String(expr ?? '').trim().replace(/^\.\.\./, '').trim();
  if (!t || depth > 6) return [];
  if (t[0] === '[') {
    const out = [];
    for (const part of partsOf(bracketed(t, 0))) {
      if (part.startsWith('...')) out.push(...itemsOf(part.slice(3), sources, depth + 1));
      else if (part[0] === '{' || /^[A-Za-z_$][\w$]*(?:\(|$)/.test(part)) {
        // An item, or a call or a name that gives one (askItem(shell, app) gives Help › Ask...).
        const obj = itemObject(part, sources);
        if (obj[0] !== '{') continue;
        const p = propsOf(bracketed(obj, 0));
        if (p.separator) continue;
        const label = literal(p.label);
        const sub = p.submenu ? itemsOf(p.submenu, sources, depth + 1) : [];
        if (label) out.push({ label, keys: literal(p.shortcut ?? p.hint) ?? '', sub });
      } else if (topLevel(part, '?') > 0) out.push(...arraysIn(part, sources, depth));
    }
    return out;
  }
  const arrow = topLevel(t, '=>');
  if (arrow > 0) {
    const body = t.slice(arrow + 2).trim();
    return itemsOf(body[0] === '{' ? bodyValue(bracketed(body, 0)) : body, sources, depth + 1);
  }
  if (t[0] === '(') {
    const close = closeOf(t, 0);
    if (close === t.length - 1) return itemsOf(t.slice(1, -1), sources, depth + 1);
  }
  if (topLevel(t, '?') > 0) return arraysIn(t, sources, depth);
  const call = t.match(/^([A-Za-z_$][\w$]*)\s*\(/);
  if (call) {
    const args = partsOf(bracketed(t, t.indexOf('(')));
    if (WRAPPERS.has(call[1])) return itemsOf(args[0], sources, depth + 1);
    const def = definition(call[1], sources);
    if (def && def.trim()[0] === '[') return itemsOf(def, sources, depth + 1);
    return args[0] ? itemsOf(args[0], sources, depth + 1) : [];
  }
  if (/^[A-Za-z_$][\w$]*$/.test(t)) {
    const def = definition(t, sources);
    return def ? itemsOf(def, sources, depth + 1) : [];
  }
  return [];
}

/** The object literal an item is: itself, or what the function it calls or the name it is gives (two steps at most). */
function itemObject(part, sources, depth = 0) {
  const t = String(part ?? '').trim();
  if (t[0] === '{' || depth > 2) return t;
  const name = t.match(/^[A-Za-z_$][\w$]*/)?.[0];
  if (!name) return '';
  return itemObject(definition(name, sources) ?? '', sources, depth + 1);
}

/** Every array at the top of an expression such as `a ? [...] : [...]`, read as items. */
function arraysIn(t, sources, depth) {
  const out = [];
  let d = 0;
  for (let i = 0; i < t.length; i++) {
    const s = skip(t, i);
    if (s >= 0) {
      i = s - 1;
      continue;
    }
    const c = t[i];
    if (c === '[' && d === 0) {
      out.push(...itemsOf(bracketed(t, i), sources, depth + 1));
      i = closeOf(t, i);
    } else if (PAIRS[c]) d++;
    else if (c === ')' || c === ']' || c === '}') d--;
  }
  return out;
}

/** The menus written in `src` (`{ label: 'Edit', items: ... }`), each with its items. `inside`: the function each is in. */
function menusIn(src, sources) {
  const out = [];
  const re = /\{\s*label:\s*(['"])([^'"\n]+)\1\s*,\s*(?:key:\s*'[^']*'\s*,\s*)?items:/g;
  let m;
  while ((m = re.exec(src))) {
    const obj = bracketed(src, m.index);
    const p = propsOf(obj);
    const head = src.slice(0, m.index);
    const fns = [...head.matchAll(/\bexport\s+(?:async\s+)?(?:function|const)\s+([A-Za-z_$][\w$]*)/g)];
    // A name is looked for first in the file the menu is written in.
    out.push({ menu: m[2], items: itemsOf(p.items, [src, ...sources.filter(s => s !== src)]), inside: fns.at(-1)?.[1] ?? null });
  }
  return out;
}

/** "Menu › Item (keys)" lines, submenus one step further in. */
function menuLines(path, items, out = []) {
  for (const it of items) {
    const at = `${path} › ${it.label}`;
    out.push(`${at}${it.keys ? ` (${it.keys})` : ''}`);
    menuLines(at, it.sub, out);
  }
  return out;
}

// ---- Buttons ----

/** Which argument of a local `btn(...)`-style helper is the button's words (its parameter named label or title). */
function labelArgs(src) {
  const out = new Map();
  const re = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(src, open);
    if (!/^\s*(?::[^=]*?)?=>/.test(src.slice(close + 1))) continue;
    const names = partsOf(src.slice(open, close + 1)).map(p => p.split(/[:=?]/)[0].trim());
    const at = names.findIndex(n => n === 'label' || n === 'title');
    if (at >= 0 && /btn|button|tool/i.test(m[1])) out.set(m[1], at);
  }
  return out;
}

/** The toolbar buttons and other buttons' words in `src`: toolbar entries with a label, and titles and aria-labels. */
function buttonsIn(src, skipRanges) {
  const tools = [];
  const others = [];
  const inSkip = i => skipRanges.some(([a, b]) => i >= a && i <= b);
  // Toolbar entries: `{ id: 'x', label: 'Words', ... shortcut: 'K' }` and the app's own btn(...) helpers.
  for (const m of src.matchAll(/\btools:\s*\[/g)) {
    const open = m.index + m[0].length - 1;
    for (const part of partsOf(bracketed(src, open))) {
      if (part[0] !== '{') continue;
      const p = propsOf(bracketed(part, 0));
      const label = literal(p.label);
      if (label) tools.push(`${label}${literal(p.shortcut) ? ` (${literal(p.shortcut)})` : ''}`);
    }
  }
  for (const [name, at] of labelArgs(src)) {
    for (const m of src.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\(`, 'g'))) {
      const open = m.index + m[0].length - 1;
      const args = partsOf(bracketed(src, open));
      const label = literal(args[at]);
      if (!label || /^const\s/.test(src.slice(Math.max(0, m.index - 6), m.index))) continue;
      const more = args.slice(at + 1).find(a => a.trim()[0] === '{');
      const keys = more ? literal(propsOf(bracketed(more.trim(), 0)).shortcut) : null;
      tools.push(`${label}${keys ? ` (${keys})` : ''}`);
    }
  }
  for (const m of src.matchAll(/(?:\btitle|'aria-label'|\blabel):\s*(['"])((?:\\.|(?!\1).)+)\1/g)) {
    if (inSkip(m.index)) continue;
    const words = literal(m[1] + m[2] + m[1]);
    if (words && words.length > 2 && /[a-z]/.test(words)) others.push(words);
  }
  return { tools: [...new Set(tools)], others: [...new Set(others)] };
}

// ---- Dialogs ----

/** A dialog's text: a literal, or an array of literals joined (Photo Editor's help), each "…" where code fills it in. */
function looseText(t) {
  const s = String(t ?? '').trim();
  if (s[0] === '[') return partsOf(bracketed(s, 0)).map(p => literal(p, true)).filter(x => x !== null).join('\n\n');
  return literal(s, true) ?? '';
}

/** The dialogs in `src`: title, text, the box's label, the buttons; and where each call is (to leave its words out of buttonsIn). */
function dialogsIn(src) {
  const out = [];
  for (const m of src.matchAll(/\bdialogs\.(alert|confirm|ask|prompt|choose)\s*(?:<[^>]*>)?\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(src, open);
    const args = partsOf(src.slice(open, close + 1));
    let title = '';
    let text = '';
    const extra = [];
    if (args[0]?.trim()[0] === '{') {
      const p = propsOf(bracketed(args[0].trim(), 0));
      title = literal(p.title, true) ?? '';
      text = looseText(p.text ?? p.message);
      for (const k of ['label', 'ok', 'placeholder']) {
        const v = literal(p[k], true);
        if (v) extra.push(k === 'ok' ? `Button: ${v}` : `Box: ${v}`);
      }
      if (p.buttons?.trim()[0] === '[') {
        const names = partsOf(bracketed(p.buttons.trim(), 0)).map(b => (b.trim()[0] === '{' ? literal(propsOf(bracketed(b.trim(), 0)).label, true) : null)).filter(Boolean);
        if (names.length) extra.push(`Buttons: ${names.join(', ')}`);
      }
    } else {
      title = literal(args[0], true) ?? '';
      text = looseText(args[1]);
    }
    if (title && /[a-z]/i.test(title.replace(/…/g, ''))) out.push({ kind: m[1], title, text, extra, range: [open, close] });
  }
  return out;
}

// ---- Plain lists (CAD Draft's Help and Keys, the desktop's shortcuts) ----

/** The strings of an exported array literal `name` in `src`, one level deep (nested arrays as arrays). */
function arrayOf(src, name) {
  const m = src.match(new RegExp(`export\\s+const\\s+${name}\\b[^=]*=\\s*\\[`));
  if (!m) return [];
  const read = text => partsOf(text).map(p => (p.startsWith('...') ? null : p[0] === '[' ? read(bracketed(p, 0)) : literal(p, true))).filter(x => x !== null);
  return read(bracketed(src, m.index + m[0].length - 1));
}

// ---- Cutting into parts ----

/** Lines (or paragraphs) joined into parts of at most PART_LETTERS letters, never cutting one in two unless it alone is longer. */
export function cutParts(pieces, sep = '\n', most = PART_LETTERS) {
  const out = [];
  let cur = '';
  for (const raw of pieces) {
    let piece = raw.trim();
    if (!piece) continue;
    while (piece.length > most) {
      const at = piece.lastIndexOf('. ', most);
      const cut = at > most / 2 ? at + 1 : most;
      if (cur) {
        out.push(cur);
        cur = '';
      }
      out.push(piece.slice(0, cut).trim());
      piece = piece.slice(cut).trim();
    }
    if (cur && cur.length + sep.length + piece.length > most) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? cur + sep + piece : piece;
  }
  if (cur) out.push(cur);
  return out;
}

const slug = s => s.toLowerCase().replace(/[“”"'’‘…]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';

// ---- The whole index ----

function* walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (name.endsWith('.ts')) yield path;
  }
}

/** The apps in src/apps/catalog.ts: id, title, and whether they are switched off (preview) or hidden. */
function catalog(root) {
  const src = readFileSync(join(root, 'src/apps/catalog.ts'), 'utf8').replace(/\r\n/g, '\n');
  const hidden = arrayOf(readFileSync(join(root, 'src/release.ts'), 'utf8'), 'HIDDEN_APPS');
  const out = [];
  for (const m of src.matchAll(/^\s{2}(\w+):\s*\{\s*id:\s*'(\w+)',\s*title:\s*'([^']+)'(.*)$/gm)) {
    if (/\bpreview:/.test(m[4]) || hidden.includes(m[2])) continue;
    out.push({ id: m[2], title: m[3] });
  }
  return out;
}

/**
 * Every passage: `{ id, app, title, place, kind, text }`. `app` is the app's id ('' for the desktop as a whole and the
 * README); `place` is where it is ("Edit", "Help › Keys", "toolbar"), as the answer and show_me name it.
 */
export function buildHelpIndex(root = ROOT) {
  const apps = catalog(root);
  const appsDir = join(root, 'src/apps');
  const appIds = new Set(apps.map(a => a.id));
  const passages = [];
  const add = (p, parts) => parts.forEach((text, i) => passages.push({ ...p, id: i ? `${p.id}:${i + 1}` : p.id, title: i ? `${p.title} (part ${i + 1})` : p.title, text }));
  const shared = new Map();
  const read = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  for (const app of apps) {
    const file = join(appsDir, `${app.id}.ts`);
    if (!existsSync(file)) continue;
    const main = read(file);
    const folder = join(appsDir, app.id);
    const own = [main, ...(existsSync(folder) ? [...walk(folder)].map(read) : [])];
    // Files of src/apps/ the app imports that are not apps themselves (classic-menus.ts, viewer.ts): their menus count
    // only where the app calls the function they are in (helpMenu, openableViewer).
    const importsOf = text => [...text.matchAll(/from\s+'\.\/([\w-]+)\.ts'/g)].map(m => m[1]).filter(n => !appIds.has(n) && n !== 'catalog' && existsSync(join(appsDir, `${n}.ts`)));
    const imported = importsOf(main);
    // And what those import in turn (viewer.ts uses classic-menus.ts's helpMenu).
    for (let i = 0; i < imported.length; i++) for (const n of importsOf(read(join(appsDir, `${imported[i]}.ts`)))) if (!imported.includes(n)) imported.push(n);
    const others = imported.map(n => {
      if (!shared.has(n)) shared.set(n, read(join(appsDir, `${n}.ts`)));
      return shared.get(n);
    });
    const sources = [...own, ...others];
    const menus = new Map();
    const take = (src, onlyIf, ownText = '') => {
      for (const m of menusIn(src, sources)) {
        if (onlyIf && (!m.inside || !onlyIf.includes(`${m.inside}(`))) continue;
        if (onlyIf && new RegExp(`\\b(?:const|let|function)\\s+${m.inside}\\b`).test(ownText)) continue;
        const lines = menuLines(m.menu, m.items);
        if (!lines.length) continue;
        menus.set(m.menu, [...new Set([...(menus.get(m.menu) ?? []), ...lines])]);
      }
    };
    own.forEach(src => take(src, null));
    // The app's own first items in the shared Help menu: helpMenu(shell, [ ... ]).
    for (const src of own) {
      for (const m of src.matchAll(/\bhelpMenu\(\s*shell\s*,\s*\[/g)) {
        const lines = menuLines('Help', itemsOf(bracketed(src, m.index + m[0].length - 1), [src, ...sources]));
        if (lines.length) menus.set('Help', [...new Set([...lines, ...(menus.get('Help') ?? [])])]);
      }
    }
    // A shared file's menus: only those in a function the app's files call (helpMenu, openableViewer, which itself calls
    // helpMenu), and not when the app has a function of that name of its own (CAD Draft's and Photo Editor's helpMenu).
    const ownText = own.join('\n');
    others.forEach(src => take(src, [ownText, ...others.filter(o => o !== src)].join('\n'), ownText));
    // Help menus of the app's own (CAD Draft and Photo Editor build theirs as a list of items).
    for (const [menu, lines] of menus) {
      add({ id: `${app.id}:menu:${slug(menu)}`, app: app.id, kind: 'menu', place: menu, title: `${app.title}: the ${menu} menu` }, cutParts(lines));
    }
    const dialogs = own.flatMap(src => dialogsIn(src).map(d => ({ ...d, src })));
    const ranges = new Map(own.map(src => [src, dialogs.filter(d => d.src === src).map(d => d.range)]));
    const tools = [];
    const otherWords = [];
    for (const src of own) {
      const b = buttonsIn(src, ranges.get(src) ?? []);
      tools.push(...b.tools);
      otherWords.push(...b.others);
    }
    const menuWords = new Set([...menus.values()].flat().map(l => l.split(' › ').at(-1).replace(/ \([^)]*\)$/, '')));
    const toolList = [...new Set(tools)];
    if (toolList.length) add({ id: `${app.id}:toolbar`, app: app.id, kind: 'toolbar', place: 'toolbar', title: `${app.title}: toolbar buttons` }, cutParts(toolList, '; '));
    const rest = [...new Set(otherWords)].filter(w => !menuWords.has(w) && !toolList.some(t => t.startsWith(w)));
    if (rest.length) add({ id: `${app.id}:labels`, app: app.id, kind: 'labels', place: '', title: `${app.title}: buttons and boxes` }, cutParts(rest, '; '));
    const seen = new Map();
    for (const d of dialogs) {
      const keys = /\bkeys\b/i.test(d.title);
      const id = keys ? `${app.id}:keys` : `${app.id}:dialog:${slug(d.title)}`;
      const body = [d.text, ...d.extra].filter(Boolean).join('\n');
      if (seen.has(id)) {
        const p = seen.get(id);
        if (body && !p.texts.includes(body)) p.texts.push(body);
        continue;
      }
      seen.set(id, { id, title: d.title, keys, texts: body ? [body] : [] });
    }
    for (const d of seen.values()) {
      const paragraphs = d.texts.join('\n\n').split(/\n\n+/);
      add({ id: d.id, app: app.id, kind: d.keys ? 'keys' : 'dialog', place: d.keys ? 'Help › Keys' : '', title: `${app.title}: ${d.keys ? 'Help › Keys' : `the “${d.title}” box`}` }, cutParts(paragraphs.length ? paragraphs : [d.title], '\n\n'));
    }
  }

  // CAD Draft's own Help: What CAD Draft does (a passage a paragraph, named by its first words) and Keys.
  const cadHelp = read(join(appsDir, 'cad/help.ts'));
  arrayOf(cadHelp, 'HELP').forEach((para, i) => {
    const name = para.split(/[:(.]/)[0].trim().slice(0, 50);
    passages.push({ id: `cad:help:${i + 1}`, app: 'cad', kind: 'help', place: 'Help › What CAD Draft does', title: `CAD Draft: ${name}`, text: para });
  });
  add({ id: 'cad:keys', app: 'cad', kind: 'keys', place: 'Help › Keys', title: 'CAD Draft: Help › Keys' }, cutParts(arrayOf(cadHelp, 'KEYS'), '\n'));

  // The desktop's Keyboard shortcuts (shell/keys.ts), a passage a group.
  for (const group of arrayOf(read(join(root, 'src/shell/keys.ts')), 'SHORTCUTS')) {
    if (!Array.isArray(group) || typeof group[0] !== 'string') continue;
    const rows = (group[1] ?? []).filter(Array.isArray).map(([k, what]) => `${k}: ${what}`);
    add({ id: `shortcuts:${slug(group[0])}`, app: 'shortcuts', kind: 'keys', place: 'Help › Keyboard shortcuts', title: `Keyboard shortcuts: ${group[0]}` }, cutParts(rows));
  }

  // The README, a passage a section (its pictures and the build-from-source steps for developers are left out).
  const readme = read(join(root, 'README.md'));
  let heading = 'TOMLIN OS';
  let body = [];
  const flush = () => {
    const paras = body.join('\n').split(/\n\s*\n/).map(p => p.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').replace(/^\s*[-|].*?\|\s*$/gm, l => l.replace(/\|/g, ' ').trim()).replace(/\s+/g, ' ').trim()).filter(p => p && !/^-{3,}$/.test(p));
    if (paras.length && !/^(Screenshots|Licence|Build from source)$/i.test(heading)) add({ id: `readme:${slug(heading)}`, app: '', kind: 'readme', place: '', title: `README: ${heading}` }, cutParts(paras, '\n\n'));
    body = [];
  };
  for (const line of readme.split('\n')) {
    const h = line.match(/^#{1,3}\s+(.*)$/);
    if (h) {
      flush();
      heading = h[1].trim();
    } else body.push(line);
  }
  flush();
  const titles = Object.fromEntries([...apps.map(a => [a.id, a.title])]);
  return { made: 'tools/help-index.mjs', apps: titles, passages };
}

// Run as a command: write the index (default out/app/help-index.json).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = process.argv[2] ?? join(ROOT, 'out/app/help-index.json');
  const ix = buildHelpIndex();
  writeFileSync(target, JSON.stringify(ix));
  console.log(`Help index: ${ix.passages.length} passages into ${relative(process.cwd(), target)}`);
}
