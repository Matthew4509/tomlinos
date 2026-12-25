// Write's Find and Replace bar (Ctrl+F, Ctrl+H): the words to find and what to put in their place, Match case and
// Whole words, the count, and Previous, Next, Replace and Replace all. Every place found is marked by the find plugin
// (find.ts), whose state the bar sets with a transaction meta; nothing it does goes into the Undo history but a Replace.
import { h, on } from '../../core/dom.ts';
import { findAll, replaceAll, type FindState } from './find.ts';
import type { EditorView, PluginKey } from './prosemirror-types.ts';
import type { PM } from './schema.ts';

export interface FindBar {
  /** The bar (hidden until opened). */
  el: HTMLElement;
  /** Shows the bar (with the Replace row or not), the chosen words in it, and searches. */
  open(replace: boolean): void;
  /** Hides the bar and takes the marks away. */
  close(): void;
}

/** The Find bar of one window's editor. `key`: the find plugin's key; `toast`: says how many were replaced. */
export function findBar(pm: PM, view: EditorView, key: PluginKey<FindState>, signal: AbortSignal, toast: (text: string) => void): FindBar {

  const findInput = h('input', { type: 'text', class: 'field wp-find-input', 'aria-label': 'Find', placeholder: 'Find', spellcheck: false, autocomplete: 'off' });
  const replaceInput = h('input', { type: 'text', class: 'field wp-find-input', 'aria-label': 'Replace with', placeholder: 'Replace with', spellcheck: false, autocomplete: 'off' });
  const caseBox = h('input', { type: 'checkbox' });
  const wordBox = h('input', { type: 'checkbox' });
  const findCount = h('span', { class: 'wp-find-count', role: 'status', 'aria-live': 'polite' });
  const findButton = (text: string, title: string, run: () => void): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: 'btn', title }, text);
    on(b, 'click', run, signal);
    return b;
  };
  const replaceRow = h('div', { class: 'wp-find-row' }, replaceInput,
    findButton('Replace', 'Replace this one, then go to the next', () => replaceOne()),
    findButton('Replace all', 'Replace every one', () => replaceEvery()));
  const findPanel = h('div', { class: 'wp-find-panel', role: 'search', hidden: true },
    h('div', { class: 'wp-find-row' }, findInput,
      findButton('▲', 'Previous (Shift+Enter)', () => go(-1)), findButton('▼', 'Next (Enter)', () => go(1)), findCount,
      h('label', { class: 'chart-check' }, caseBox, ' Match case'), h('label', { class: 'chart-check' }, wordBox, ' Whole words'),
      findButton('×', 'Close (Esc)', () => closeFind())),
    replaceRow);
  const findState = (): FindState => key.getState(view.state)!;
  const showCount = () => {
    const s = findState();
    findCount.textContent = !s.query ? '' : s.hits.length ? `${s.current + 1} of ${s.hits.length.toLocaleString()}` : 'Not found';
  };
  /** Searches again (each change to the words or the ticks), starting from the cursor. */
  function runFind(): void {
    const opts = { matchCase: caseBox.checked, wholeWord: wordBox.checked };
    const query = findInput.value;
    const hits = findAll(view.state.doc, query, opts);
    const from = view.state.selection.from;
    const current = hits.length ? Math.max(0, hits.findIndex(x => x.from >= from)) : -1;
    view.dispatch(view.state.tr.setMeta(key, { query, opts, hits, current }).setMeta('addToHistory', false));
    landed = false;
    showCount();
  }
  /** False until the first Next after a new search: that one goes to the place already marked, not the one after it. */
  let landed = false;
  /** The next (1) or previous (-1) place, chosen in the text and scrolled to. */
  function go(step: number): void {
    const s = findState();
    if (!s.hits.length) {
      showCount();
      return;
    }
    const current = s.current < 0 ? 0 : !landed ? s.current : (s.current + step + s.hits.length) % s.hits.length;
    landed = true;
    const hit = s.hits[current];
    view.dispatch(view.state.tr.setMeta(key, { ...s, current }).setSelection(pm.TextSelection.create(view.state.doc, hit.from, hit.to)).scrollIntoView());
    showCount();
  }
  function replaceOne(): void {
    const s = findState();
    if (!s.hits.length) return;
    const hit = s.hits[Math.max(0, s.current)];
    const sel = view.state.selection;
    // The first press goes to the place; the next replaces it (as in Word).
    if (sel.from !== hit.from || sel.to !== hit.to) {
      go(s.current < 0 ? 1 : 0);
      return;
    }
    view.dispatch(replaceAll(view.state, [hit], replaceInput.value));
    const after = findState();
    const next = after.hits.findIndex(x => x.from >= hit.from + replaceInput.value.length);
    view.dispatch(view.state.tr.setMeta(key, { ...after, current: next >= 0 ? next - 1 : after.hits.length - 1 }));
    go(1);
  }
  function replaceEvery(): void {
    const s = findState();
    if (!s.hits.length) return;
    // Every place, not only the ones marked (marking stops at MOST_HITS): the count said is the count replaced.
    const every = findAll(view.state.doc, s.query, s.opts, Number.MAX_SAFE_INTEGER);
    const n = every.length;
    view.dispatch(replaceAll(view.state, every, replaceInput.value));
    showCount();
    toast(`Replaced ${n.toLocaleString()} ${n === 1 ? 'place' : 'places'}.`);
  }
  function openFind(replace: boolean): void {
    findPanel.hidden = false;
    replaceRow.hidden = !replace;
    const { from, to } = view.state.selection;
    const picked = view.state.doc.textBetween(from, to, ' ');
    if (picked && picked.length < 100 && !picked.includes('\n')) findInput.value = picked;
    findInput.focus();
    findInput.select();
    runFind();
  }
  function closeFind(): void {
    findPanel.hidden = true;
    view.dispatch(view.state.tr.setMeta(key, { query: '', opts: { matchCase: false, wholeWord: false }, hits: [], current: -1 }).setMeta('addToHistory', false));
    view.focus();
  }
  on(findInput, 'input', runFind, signal);
  on(caseBox, 'change', runFind, signal);
  on(wordBox, 'change', runFind, signal);
  on(findPanel, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' && e.target === findInput) {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Enter' && e.target === replaceInput) {
      e.preventDefault();
      replaceOne();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeFind();
    }
  }, signal);
  return { el: findPanel, open: openFind, close: closeFind };
}
