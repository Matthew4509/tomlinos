// Light Code's Markdown preview, beside the text of a Markdown tab. It is drawn block by block (markdown.ts,
// layoutMarkdown). After a change only the blocks that differ are drawn again; the rest keep their elements. A long text
// (PREVIEW_SLICED) is parsed in 8 ms steps and drawn in 30 ms steps, giving the page back in between, so a key typed in
// a 2 MB file is not held up by the whole preview; a newer change stops the run under way. A short text is drawn at
// once. Nothing in the text is ever run: the preview builds its elements itself.
import { h } from '../../core/dom.ts';
import type { Bundle } from './languages.ts';
import { changedBlocks, layoutMarkdown, parseInSlices, toDom, type MarkdownParser } from './markdown.ts';

export interface MarkdownPreview {
  /** The pane (hidden while the tab in front is not Markdown, or the preview is turned off). */
  el: HTMLElement;
  /** Draws the preview of the text now (or hides the pane). */
  render(): Promise<void>;
  /** Draws it again a moment after the typing stops. */
  later(): void;
}

/** `shown`: whether the preview is wanted now; `textNow`: the text of the tab in front. */
export function markdownPreview(cm: Bundle, signal: AbortSignal, shown: () => boolean, textNow: () => string): MarkdownPreview {
  const previewPane = h('div', { class: 'npp-preview md', 'aria-label': 'Markdown preview', tabindex: '0', hidden: true });
  const PREVIEW_SLICED = 200_000;
  let mdParser: MarkdownParser | null = null;
  let previewTimer = 0;
  /** What the preview shows: each block's key and its elements, in order (always as the pane now is). */
  let shownBlocks: { key: string; nodes: Node[] }[] = [];
  let shownRefs = '';
  let previewRun = 0;
  signal.addEventListener('abort', () => {
    clearTimeout(previewTimer);
    previewRun++;
  }, { once: true });
  async function renderPreview(): Promise<void> {
    const run = ++previewRun;
    const show = shown();
    previewPane.hidden = !show;
    if (!show) return;
    mdParser ??= cm.markdownParser.configure(cm.GFM) as MarkdownParser;
    const text = textNow();
    const sliced = text.length > PREVIEW_SLICED;
    const stale = () => run !== previewRun || signal.aborted;
    const tree = sliced ? await parseInSlices(mdParser, text, stale) : mdParser.parse(text);
    if (!tree || stale()) return;
    const laid = layoutMarkdown(text, tree);
    // With other "[name]: address" lines every link may read differently, so every block is drawn again.
    const old = laid.refs === shownRefs ? shownBlocks.map(b => b.key) : [];
    if (laid.refs !== shownRefs) {
      previewPane.replaceChildren();
      shownBlocks = [];
      shownRefs = laid.refs;
    }
    const { start, oldEnd, newEnd } = changedBlocks(old, laid.keys);
    const scroll = previewPane.scrollTop;
    for (const b of shownBlocks.splice(start, oldEnd - start)) for (const n of b.nodes) n.parentNode?.removeChild(n);
    /** The element the new blocks go in front of: the first of the blocks kept after them. */
    const before = shownBlocks.slice(start).find(b => b.nodes.length)?.nodes[0] ?? null;
    let at = start;
    while (at < newEnd) {
      const end = performance.now() + 30;
      const frag = document.createDocumentFragment();
      const made: { key: string; nodes: Node[] }[] = [];
      while (at < newEnd && (!sliced || performance.now() < end)) {
        const part = toDom(laid.render(at), document);
        made.push({ key: laid.keys[at], nodes: [...part.childNodes] });
        frag.appendChild(part);
        at++;
      }
      previewPane.insertBefore(frag, before);
      shownBlocks.splice(start + (at - start - made.length), 0, ...made);
      if (previewPane.scrollTop < scroll) previewPane.scrollTop = scroll;
      if (at < newEnd) {
        await new Promise(r => setTimeout(r, 0));
        if (stale()) return;
      }
    }
  }

  return {
    el: previewPane,
    render: renderPreview,
    later: () => {
      clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => void renderPreview(), 150);
    },
  };
}
