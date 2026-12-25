// Find and replace in Write: every place the words are found (match case and whole words as asked), shown in
// yellow with the current one in orange, and a replace that keeps the formatting where it happens. Searching is done
// paragraph by paragraph on the document itself (a match never runs from one paragraph into the next); a picture or a
// kept part counts as one character that no word matches.
import type { EditorState, Plugin, PluginKey, PMNode, Transaction } from './prosemirror-types.ts';
import type { PM } from './schema.ts';

export interface FindOptions {
  matchCase: boolean;
  wholeWord: boolean;
}

export interface Hit {
  from: number;
  to: number;
}

/** What the find plugin keeps: the search, its places, and which one is current (-1: none). */
export interface FindState {
  query: string;
  opts: FindOptions;
  hits: Hit[];
  current: number;
}

/** Most places found (more are not marked: a search for "e" in a long book stays quick). */
export const MOST_HITS = 5000;

// An accent typed as a mark of its own after its letter (a decomposed é: e and U+0301) is part of the word.
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}\p{M}_]/u.test(c);
/** True for a mark that sits on the letter before it (an accent typed on its own). */
const isMark = (c: string | undefined) => !!c && /\p{M}/u.test(c);

/** The character that ends just before `i` (a letter outside the basic plane is two UTF-16 units, taken together). */
const charBefore = (s: string, i: number): string | undefined => {
  if (i <= 0) return undefined;
  const low = s.charCodeAt(i - 1);
  if (low >= 0xdc00 && low <= 0xdfff && i >= 2) {
    const high = s.charCodeAt(i - 2);
    if (high >= 0xd800 && high <= 0xdbff) return s.slice(i - 2, i);
  }
  return s[i - 1];
};
/** The character that starts at `i` (both halves of one outside the basic plane). */
const charAt = (s: string, i: number): string | undefined => {
  const cp = s.codePointAt(i);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
};

/** A letter in small letters, the same in every language (a Turkish browser's own small I is dotless ı). */
function small(ch: string): string {
  const low = ch.toLowerCase();
  // A capital whose small form is two letters (İ is i and a dot) becomes its first; a final sigma is a sigma.
  const one = low.length === ch.length || [...low].length === 1 ? low : String.fromCodePoint(low.codePointAt(0)!);
  return one === 'ς' ? 'σ' : one;
}

/**
 * Text as Find compares it (`hay`), and where its places are in the text: each letter that is not one place in both
 * (an accent typed on its own, a letter whose small form is longer) is four numbers in `spans`, its start and end in
 * hay and in the text; between them, a place in hay is the same distance on in the text.
 */
interface Folded {
  hay: string;
  spans: number[];
}

const PLAIN = /^[\x00-\x7f]*$/;

/**
 * Each letter with its accents (é typed as one letter, or as e and a separate mark) in its one-letter form where it
 * has one, and in small letters unless case is to match. Null for plain text (A to Z and the like), which is compared
 * as it is, at the same places.
 */
function folded(text: string, matchCase: boolean): Folded | null {
  if (PLAIN.test(text)) return null;
  let hay = '';
  const spans: number[] = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    // A run of letters below U+0300 (no accent mark is, and each but İ is one small letter): taken at once.
    let j = i;
    while (j < n) {
      const c = text.charCodeAt(j);
      if (c >= 0x300 || c === 0x130) break;
      j++;
    }
    // The run's last letter is taken with its marks when marks follow it.
    if (j < n && j > i && isMark(charAt(text, j))) j--;
    if (j > i) {
      const run = text.slice(i, j);
      hay += matchCase ? run : run.toLowerCase();
      i = j;
      continue;
    }
    // One letter and the marks that sit on it.
    let end = i + (charAt(text, i)?.length ?? 1);
    while (end < n && text.charCodeAt(end) >= 0x300 && isMark(charAt(text, end))) end += charAt(text, end)!.length;
    let out = end === i + 1 ? text[i] : text.slice(i, end).normalize('NFC');
    if (!matchCase) {
      let low = '';
      for (const ch of out) low += small(ch);
      out = low;
    }
    if (out.length !== 1 || end - i !== 1) spans.push(hay.length, hay.length + out.length, i, end);
    hay += out;
    i = end;
  }
  return { hay, spans };
}

/** Where place `p` of hay is in the text, and whether it is inside a letter (between a letter and its accent). */
function placeOf(f: Folded, p: number): { at: number; inside: boolean } {
  // The last letter in spans that starts at or before p.
  let lo = 0;
  let hi = f.spans.length / 4 - 1;
  let k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (f.spans[mid * 4] <= p) {
      k = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (k < 0) return { at: p, inside: false };
  const [hs, he, ts, te] = f.spans.slice(k * 4, k * 4 + 4);
  if (p < he) return { at: ts, inside: p !== hs };
  return { at: te + (p - he), inside: false };
}

/** The search as Find compares it (as text is in `folded`). */
function foldQuery(query: string, matchCase: boolean): string {
  if (PLAIN.test(query)) return matchCase ? query : query.toLowerCase();
  return folded(query, matchCase)!.hay;
}

/** Every place `query` is found in the document, up to `most` (marking stops at MOST_HITS; Replace all wants them all). */
export function findAll(doc: Pick<PMNode, 'descendants'>, query: string, opts: FindOptions, most = MOST_HITS): Hit[] {
  const hits: Hit[] = [];
  if (!query) return hits;
  const needle = foldQuery(query, opts.matchCase);
  if (!needle) return hits;
  doc.descendants((node, pos) => {
    if (hits.length >= most) return false;
    if (!node.isTextblock) return true;
    // The paragraph's text, one character per position (anything not text stands as one character no word matches).
    // Where those stand-ins are: a search never matches one (even for the same character typed as text), so a Replace
    // never takes out a picture or a kept part.
    let text = '';
    const objects: Array<[number, number]> = [];
    node.forEach(child => {
      if (child.isText) text += child.text;
      else {
        objects.push([text.length, text.length + child.nodeSize]);
        text += '￼'.repeat(child.nodeSize);
      }
    });
    const onObject = (from: number, to: number) => objects.some(([a, b]) => a < to && b > from);
    const f = folded(text, opts.matchCase);
    const hay = f ? f.hay : opts.matchCase ? text : text.toLowerCase();
    let at = hay.indexOf(needle);
    while (at >= 0 && hits.length < most) {
      const stop = at + needle.length;
      // Back to places in the text. A find starts and ends at whole letters: "cafe" is not in "café" however its accent
      // was typed, and a Replace never leaves an accent on the new word.
      let from = at;
      let end = stop;
      let whole = true;
      if (f) {
        const a = placeOf(f, at);
        const b = placeOf(f, stop);
        whole = !a.inside && !b.inside;
        from = a.at;
        end = b.at;
      }
      if (whole && !onObject(from, end) && (!opts.wholeWord || (!isWordChar(charBefore(text, from)) && !isWordChar(charAt(text, end))))) hits.push({ from: pos + 1 + from, to: pos + 1 + end });
      at = hay.indexOf(needle, at + Math.max(1, needle.length));
    }
    return false;
  });
  return hits;
}

/** The plugin that marks what is found: its state is the search, set by the window with a transaction meta. */
export function findPlugin(pm: PM): { plugin: Plugin<FindState>; key: PluginKey<FindState> } {
  const key = new pm.PluginKey<FindState>('wp-find');
  const plugin = new pm.Plugin<FindState>({
    key,
    state: {
      init: () => ({ query: '', opts: { matchCase: false, wholeWord: false }, hits: [], current: -1 }),
      apply(tr, value) {
        const meta = tr.getMeta(key) as FindState | undefined;
        if (meta) return meta;
        if (!tr.docChanged || !value.query) return value;
        const hits = findAll(tr.doc, value.query, value.opts);
        return { ...value, hits, current: Math.min(value.current, hits.length - 1) };
      },
    },
    props: {
      decorations(state) {
        const s = key.getState(state);
        if (!s?.hits.length) return null;
        return pm.DecorationSet.create(state.doc, s.hits.map((h, i) => pm.Decoration.inline(h.from, h.to, { class: i === s.current ? 'wp-found wp-found-now' : 'wp-found' })));
      },
    },
  });
  return { plugin, key };
}

/** Replaces every hit (from the end, so the places before stay right), keeping each hit's own formatting. */
export function replaceAll(state: EditorState, hits: Hit[], text: string): Transaction {
  const tr = state.tr;
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    const marks = state.doc.resolve(h.from + 1 <= h.to ? h.from + 1 : h.from).marks();
    if (text) tr.replaceWith(h.from, h.to, state.schema.text(text, marks));
    else tr.delete(h.from, h.to);
  }
  // Its own Undo, even straight after typing (which otherwise joins steps less than half a second apart). The history
  // plugin's "close the group" flag, set by the name its key has in the editor bundle (which does not export closeHistory).
  tr.setMeta('closeHistory$', true);
  return tr;
}
