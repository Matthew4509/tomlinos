// Light Code's Find in files (Ctrl+Shift+F): a search of a folder and every folder inside it (findfiles.ts, run in a
// worker with a time limit), its matches listed by file (a click opens the file at the match), and Replace in every
// open tab, each tab's change one Undo of its own. Nothing is saved until each tab is saved.
import { h, on } from '../../core/dom.ts';
import { plural } from '../../core/format.ts';
import { parentPath } from '../../fs/names.ts';
import { pickFolder } from '../../shell/filepicker.ts';
import { errorWords } from '../../shell/dialogs.ts';
import type { AppHandle } from '../../shell/types.ts';
import type { EditorState, EditorView } from './codemirror-types.ts';
import { findInFolder, makePattern, MAX_HITS, relocateHit, replaceChanges, type FileHits, type FindOptions, type Hit } from './findfiles.ts';
import type { FoundMatch } from './regexjob.ts';
import { RegexRunner, SupersededError, TOO_SLOW, TooSlowError } from './regexguard.ts';

/** The time limit for pattern work in the worker: one file's search, or a Replace in open files. */
const SEARCH_MS = 3000;

/** A pattern replacement for one match, as String.replace reads it: $$, $&, $`, $', $1..$99 and $<name>. */
function expand(template: string, m: RegExpMatchArray, text: string): string {
  return template.replace(/\$(\$|&|`|'|\d{1,2}|<([^>]*)>)/g, (all, what: string, name: string | undefined) => {
    if (what === '$') return '$';
    if (what === '&') return m[0];
    if (what === '`') return text.slice(0, m.index);
    if (what === "'") return text.slice((m.index ?? 0) + m[0].length);
    if (name !== undefined) return m.groups ? m.groups[name] ?? '' : all;
    // "$12" is group 12 if there is one, otherwise group 1 then a "2".
    const two = Number(what);
    if (what.length === 2 && two < m.length && two > 0) return m[two] ?? '';
    const one = Number(what[0]);
    if (one > 0 && one < m.length) return (m[one] ?? '') + what.slice(1);
    return all;
  });
}

/** An open tab, as Find in files reads and changes it. */
export interface OpenTab {
  state: EditorState;
  readonly path: string | null;
}

export interface FilesContext<T extends OpenTab> {
  shell: AppHandle['shell'];
  signal: AbortSignal;
  view(): EditorView;
  /** The tab in front (its state is the view's), and every open tab. */
  active(): T | null;
  docs(): readonly T[];
  openPath(path: string): Promise<void>;
  /** The status bar and the tabs' marks again (`changed`: the text changed). */
  refresh(changed: boolean): void;
  renderPreview(): Promise<void>;
}

export interface FilesPanel {
  el: HTMLElement;
  /** Shows the panel, with the chosen words (one line of them) to find, in the front tab's folder at first. */
  open(): void;
}

export function filesPanel<T extends OpenTab>(ctx: FilesContext<T>): FilesPanel {
  const { shell, signal, view } = ctx;
  /** The tab in front keeps the view's state: put in its tab before every tab is read. */
  const keepActive = () => {
    const front = ctx.active();
    if (front) front.state = view().state;
  };
  const filesRunner = new RegexRunner();
  signal.addEventListener('abort', () => filesRunner.close(), { once: true });
  const tool = (label: string, title: string, extra: Record<string, string> = {}) => h('button', { type: 'button', class: 'tool wide', title, ...extra }, label);
  const fQuery = h('input', { type: 'text', class: 'field', 'aria-label': 'Find in files', placeholder: 'Find', spellcheck: false });
  const fReplace = h('input', { type: 'text', class: 'field', 'aria-label': 'Replace with', placeholder: 'Replace with (open files)', spellcheck: false });
  const fCase = h('input', { type: 'checkbox' });
  const fRegex = h('input', { type: 'checkbox' });
  const fFolder = h('span', { class: 'npp-folder' }, '/Documents');
  const fFolderBtn = tool('Folder...', 'Choose the folder to search');
  const fGo = tool('Find all', 'Search the folder and every folder inside it');
  const fReplaceBtn = tool('Replace in open files', 'Replace every match in every open tab (each tab can be undone with Ctrl+Z)');
  const fClose = tool('×', 'Close (Escape)', { 'aria-label': 'Close find in files' });
  const fNote = h('div', { class: 'npp-found-note', role: 'status' });
  const fList = h('div', { class: 'npp-found', role: 'list' });
  const filesPanel = h('div', { class: 'npp-files', hidden: true },
    h('div', { class: 'find-row' }, fQuery, h('label', { class: 'find-case' }, fCase, 'Match case'), h('label', { class: 'find-case' }, fRegex, 'Pattern (regex)'), fClose),
    h('div', { class: 'find-row' }, fReplace, fReplaceBtn),
    h('div', { class: 'find-row' }, h('span', { class: 'npp-in' }, 'In'), fFolder, fFolderBtn, fGo),
    fNote, fList);

  let searching: AbortController | null = null;
  // One listener for the window's life stops whichever search is running when it closes (one per search piled up).
  signal.addEventListener('abort', () => searching?.abort(), { once: true });
  const findOptions = (): FindOptions => ({ matchCase: fCase.checked, regex: fRegex.checked });

  function openFiles() {
    filesPanel.hidden = false;
    const chosen = ctx.active() ? view().state.sliceDoc(view().state.selection.main.from, view().state.selection.main.to) : '';
    if (chosen && !chosen.includes('\n')) fQuery.value = chosen;
    const front = ctx.active();
    if (front?.path && fFolder.textContent === '/Documents') fFolder.textContent = parentPath(front.path);
    fQuery.focus();
    fQuery.select();
  }

  async function findAll() {
    searching?.abort();
    const ctl = new AbortController();
    searching = ctl;
    if (signal.aborted) ctl.abort();
    const query = fQuery.value;
    fList.replaceChildren();
    if (!query) {
      fNote.textContent = 'Type something to find.';
      return;
    }
    fNote.textContent = 'Searching...';
    // The button greys out while it searches: the keyboard stays in the panel (the find box), so Escape still stops it.
    if (document.activeElement === fGo) fQuery.focus();
    fGo.disabled = true;
    try {
      const search = (text: string, q: string, options: FindOptions, limit: number) => filesRunner.run<Hit[]>({ kind: 'search', text, query: q, options, limit }, SEARCH_MS);
      const options = findOptions();
      const done = await findInFolder(shell.fs, fFolder.textContent!, query, options, ctl.signal, f => showFile(f, query, options), search);
      if (ctl.signal.aborted) return;
      const hits = done.results.reduce((n, f) => n + f.hits.length, 0);
      fNote.textContent = [
        hits ? `${plural(hits, 'match', 'matches')} in ${plural(done.results.length, 'file')}` : `Cannot find “${query}”`,
        `(${plural(done.files, 'text file')} searched${done.skipped ? `, ${done.skipped} skipped: too big or not text` : ''})`,
        done.stopped ?? '',
      ].filter(Boolean).join(' ');
    } catch (error) {
      if (ctl.signal.aborted || error instanceof SupersededError) return;
      fNote.textContent = errorWords(error, 'The search stopped.');
    } finally {
      fGo.disabled = false;
    }
  }

  function showFile(f: FileHits, query: string, options: FindOptions) {
    const group = h('div', { class: 'npp-found-file', role: 'listitem' }, h('div', { class: 'npp-found-path' }, `${f.path} (${f.hits.length})`));
    for (const hit of f.hits) {
      const row = h('button', { type: 'button', class: 'npp-found-hit' }, h('span', { class: 'npp-found-ln' }, `${hit.line}:`), h('span', {}, hit.text));
      on(row, 'click', () => void goTo(f.path, hit, query, options), signal);
      group.append(row);
    }
    fList.append(group);
  }

  /** Its own worker, so finding a hit again in an open tab never stops a search still under way. */
  let againRunner: RegexRunner | null = null;
  signal.addEventListener('abort', () => againRunner?.close(), { once: true });

  /**
   * The search ran over the saved file: in a tab with changes not yet saved the match may have moved (a line added
   * above it), so the same search is made of the tab's text and the match whose line reads the same, nearest where it
   * was, is the one (relocateHit). In a tab with no changes that is the very same match.
   */
  async function whereNow(text: string, hit: Hit, query: string, options: FindOptions): Promise<Hit | null> {
    againRunner ??= new RegexRunner();
    const now = await againRunner.run<Hit[]>({ kind: 'search', text, query, options, limit: MAX_HITS }, SEARCH_MS);
    return relocateHit(hit, now);
  }

  async function goTo(path: string, hit: Hit, query: string, options: FindOptions) {
    await ctx.openPath(path);
    if (ctx.active()?.path !== path) return;
    let at: Hit | null;
    try {
      at = await whereNow(view().state.doc.toString(), hit, query, options);
    } catch (error) {
      if (error instanceof SupersededError) return;
      fNote.textContent = error instanceof TooSlowError ? TOO_SLOW : errorWords(error, 'That match could not be found again.');
      return;
    }
    // The tab may have been changed or left meanwhile.
    if (ctx.active()?.path !== path) return;
    if (!at) {
      fNote.textContent = `“${query}” is no longer in ${path}: the open tab was changed since the search.`;
      return;
    }
    const len = view().state.doc.length;
    view().dispatch({ selection: { anchor: Math.min(at.start, len), head: Math.min(at.end, len) }, scrollIntoView: true });
    view().focus();
  }

  /** Every match in each text, found in the worker; null (with the reason shown) when the pattern cannot be used. */
  async function matchesIn(texts: string[], query: string, options: FindOptions): Promise<FoundMatch[][] | 'empty' | null> {
    searching?.abort();
    try {
      return await filesRunner.run<FoundMatch[][] | 'empty'>({ kind: 'matches', texts, query, options }, SEARCH_MS);
    } catch (error) {
      if (!(error instanceof SupersededError)) fNote.textContent = error instanceof TooSlowError ? `${TOO_SLOW} Nothing was replaced.` : (error as Error).message;
      return null;
    }
  }

  /** A Replace in open files under way: a second press (a double click) waits for it rather than asking twice. */
  let replacing = false;
  function replaceOpen(): Promise<void> {
    if (replacing) return Promise.resolve();
    replacing = true;
    return replaceInOpenTabs().finally(() => (replacing = false));
  }

  async function replaceInOpenTabs() {
    try {
      makePattern(fQuery.value, findOptions());
    } catch (error) {
      fNote.textContent = (error as Error).message;
      return;
    }
    if (!fQuery.value) {
      fNote.textContent = 'Type something to find.';
      return;
    }
    const query = fQuery.value;
    const options = findOptions();
    if ((await matchesIn([], query, options)) === 'empty') {
      fNote.textContent = 'That pattern can match nothing at all, so it would change every position. Make it match at least one letter.';
      return;
    }
    // In pattern mode "$1" puts back a bracketed part; in plain mode a "$" is just a dollar sign.
    const withText = options.regex ? fReplace.value : fReplace.value.replace(/\$/g, '$$$$');
    const ok = await shell.dialogs.confirm({ title: 'Replace in open files', text: `Replace every “${query}” with “${fReplace.value}” in all ${plural(ctx.docs().length, 'open tab')}? Each tab can be undone with Ctrl+Z.`, ok: 'Replace all' });
    if (!ok) return;
    keepActive();
    const tabsNow = ctx.docs().slice();
    const texts: string[] = tabsNow.map(d => d.state.doc.toString());
    fNote.textContent = 'Replacing...';
    const found = await matchesIn(texts, query, options);
    if (found === null || found === 'empty') return;
    // The search ran beside the page: a tab typed in (or closed) meanwhile is left alone rather than given stale changes.
    keepActive();
    let total = 0;
    let files = 0;
    let skipped = 0;
    tabsNow.forEach((d, i) => {
      const text = texts[i];
      const hits = found[i];
      if (!hits.length) return;
      if (!ctx.docs().includes(d) || d.state.doc.toString() !== text) {
        skipped++;
        return;
      }
      total += hits.length;
      files++;
      // One change per match, so bookmarks, folds and the caret on the lines around them stay where they were (one
      // change for them all when there are very many).
      const changes = replaceChanges(text, hits.map(f => {
        const m = Object.assign([...f.parts], { index: f.index, input: text, groups: f.groups }) as unknown as RegExpMatchArray;
        return { from: f.index, to: f.index + (f.parts[0] ?? '').length, insert: options.regex ? expand(withText, m, text) : fReplace.value };
      }));
      d.state = d.state.update({ changes }).state;
    });
    const front = ctx.active();
    if (front) view().setState(front.state);
    fNote.textContent = [
      total ? `Replaced ${plural(total, 'match', 'matches')} in ${plural(files, 'tab')}. Nothing is saved until you save each tab.` : skipped ? '' : `Cannot find “${query}” in the open tabs.`,
      skipped ? `${plural(skipped, 'tab')} changed while replacing and ${skipped === 1 ? 'was' : 'were'} left alone: press Replace again.` : '',
    ].filter(Boolean).join(' ');
    ctx.refresh(true);
    void ctx.renderPreview();
  }

  on(fGo, 'click', () => void findAll(), signal);
  on(fReplaceBtn, 'click', () => void replaceOpen(), signal);
  on(fFolderBtn, 'click', async () => {
    const folder = await pickFolder(shell, { title: 'Search in folder', folder: fFolder.textContent ?? '/Documents' });
    if (folder) fFolder.textContent = folder;
  }, signal);
  on(fClose, 'click', () => {
    filesPanel.hidden = true;
    searching?.abort();
    view().focus();
  }, signal);
  on(fQuery, 'keydown', (e: KeyboardEvent) => e.key === 'Enter' && (e.preventDefault(), void findAll()), signal);
  on(filesPanel, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      fClose.click();
    }
  }, signal);

  return { el: filesPanel, open: openFiles };
}
