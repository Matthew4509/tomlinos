// Light Code's Find/Replace panel (Ctrl+F, Ctrl+H) is CodeMirror's own; this keeps a pattern typed in it from
// freezing the page. A pattern is held back (searchguard.ts) until a worker has run it over the text within a time
// limit (PROBE_MS); one that takes too long, or any pattern where no worker is allowed, is not run, and a line in the
// panel says why.
import { h } from '../../core/dom.ts';
import type { EditorView } from './codemirror-types.ts';
import type { Bundle } from './languages.ts';
import { NO_WORKER, RegexRunner, TooSlowError } from './regexguard.ts';
import { probeOf, searchGuard, type SearchGuard } from './searchguard.ts';

/** The time limit for the panel's check of a pattern. */
const PROBE_MS = 2000;

/** The guard for the Find panel of one window's editor (its extension goes in every tab's state). */
export function findPanelGuard(cm: Bundle, view: () => EditorView, signal: AbortSignal): SearchGuard {
  const panelRunner = new RegexRunner();
  signal.addEventListener('abort', () => panelRunner.close(), { once: true });
  /** A line in the Find/Replace panel saying why its pattern is not used ('' takes it away). */
  const panelNote = (text: string) => {
    const panel = view().dom.querySelector('.cm-search');
    let note = panel?.querySelector('.npp-search-note');
    if (!text) return note?.remove();
    if (!panel) return;
    if (!note) panel.append((note = h('div', { class: 'npp-search-note', role: 'alert' })));
    note.textContent = text;
  };
  let probeTimer = 0;
  let probeSeq = 0;
  const guard: SearchGuard = searchGuard(cm, (q, doc) => {
    clearTimeout(probeTimer);
    const seq = ++probeSeq;
    panelRunner.stop();
    panelNote('');
    probeTimer = window.setTimeout(async () => {
      if (!panelRunner.hasWorker()) {
        // No worker allowed (see regexguard.ts): the pattern stays held, as the editor would run it on the page, where
        // one that backtracks for ever freezes the desktop. Words searched as typed are not held, so they still work.
        if (seq === probeSeq && guard.wanted(view().state) === q) panelNote(NO_WORKER);
        return;
      }
      try {
        await panelRunner.run({ kind: 'probe', text: doc.toString(), ...probeOf(q) }, PROBE_MS);
      } catch (error) {
        if (seq === probeSeq && error instanceof TooSlowError && guard.wanted(view().state) === q) {
          panelNote('This pattern takes too long on this text, so it was not run. A repeat inside a repeat, such as (a+)+, can take for ever: make the pattern simpler.');
        }
        return;
      }
      if (seq !== probeSeq || view().state.doc !== doc || guard.wanted(view().state) !== q) return;
      panelNote('');
      guard.approve(spec => view().dispatch(spec), q, doc);
    }, 60);
  }, () => panelNote(''));
  return guard;
}
