// Write's status bar: the page the cursor is on and the page count, the words (or "12 of 345 words" with words
// chosen), and the zoom with its buttons. A long document's words are counted after a short pause in the typing.
import { h } from '../../core/dom.ts';
import { countWords } from './model.ts';
import type { EditorView, PMNode, Selection } from './prosemirror-types.ts';
import type { RibbonParts } from './ribbon-parts.ts';

/** Documents shorter than this (about 25 pages) have their words counted on every change. */
const COUNT_AT_ONCE = 100_000;

export interface StatusBar {
  el: HTMLElement;
  /** Shows the zoom (1 is 100%). */
  showZoom(zoom: number): void;
  /** Brings the page and the words up to date (the words only when the text or the selection changed). */
  sync(): void;
  /** Stops a count waiting for a pause (the window is closing). */
  stop(): void;
}

/** `cursorPage` and `pageCount`: the page the cursor is on, and how many there are, as the layout last found them. */
export function statusBar(view: EditorView, btn: RibbonParts['btn'], zoomBy: (step: 1 | -1) => void, pageWidth: () => void, cursorPage: () => number, pageCount: () => number): StatusBar {
  const pageLabel = h('span', {});
  const wordsLabel = h('span', {});
  const zoomOut = btn('−', 'Zoom out', () => zoomBy(-1), 'zoom-btn');
  const zoomIn = btn('+', 'Zoom in', () => zoomBy(1), 'zoom-btn');
  const zoomLabel = btn('100%', 'Zoom: press for the page’s width', pageWidth, 'zoom-label');
  const el = h('div', { class: 'statusbar sheet-status wp-status', role: 'status' }, pageLabel, wordsLabel, h('span', { class: 'spacer' }), zoomOut, zoomLabel, zoomIn);
  let wordsFor: PMNode | null = null;
  let wordsTimer = 0;
  let wordsAll = 0;
  let wordsSel: Selection | null = null;
  /** The words of the whole document; with words chosen, "12 of 345 words" (as Word shows it). */
  function showWords(): void {
    const sel = view.state.selection;
    const chosen = sel.empty ? -1 : countWords(view.state.doc.textBetween(sel.from, sel.to, '\n', ' '));
    wordsLabel.textContent = chosen >= 0
      ? `${chosen.toLocaleString()} of ${wordsAll.toLocaleString()} ${wordsAll === 1 ? 'word' : 'words'}`
      : `${wordsAll.toLocaleString()} ${wordsAll === 1 ? 'word' : 'words'}`;
  }
  function countNow(): void {
    wordsTimer = 0;
    wordsAll = countWords(view.state.doc.textBetween(0, view.state.doc.content.size, '\n', ' '));
    showWords();
  }
  function syncStatus(): void {
    pageLabel.textContent = `Page ${cursorPage()} of ${pageCount()}`;
    if (wordsSel !== view.state.selection && wordsFor === view.state.doc && !wordsTimer) showWords();
    wordsSel = view.state.selection;
    if (wordsFor !== view.state.doc) {
      wordsFor = view.state.doc;
      if (wordsTimer) clearTimeout(wordsTimer);
      // Counting a long document takes long enough to feel in the typing: it waits for a short pause.
      if (view.state.doc.content.size < COUNT_AT_ONCE) countNow();
      else wordsTimer = window.setTimeout(countNow, 300);
    }
  }

  return {
    el,
    showZoom: zoom => {
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    },
    sync: syncStatus,
    stop: () => {
      if (wordsTimer) clearTimeout(wordsTimer);
    },
  };
}
