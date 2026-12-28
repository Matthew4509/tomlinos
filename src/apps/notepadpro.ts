// Light Code: a Notepad++-style code editor. Tabs, colouring by language, Find/Replace with patterns (Ctrl+F, Ctrl+H),
// Find in files across a folder and Replace in all open files (Ctrl+Shift+F), bookmarks (Ctrl+F2, F2, Shift+F2), show
// spaces, word wrap, zoom, line endings kept on save, and a live Markdown preview. The editor is CodeMirror 6 (MIT),
// bundled as public/vendor/codemirror.js by vendor-src/codemirror and loaded only when this window opens.
// Nothing in a file is ever run: HTML is letters, and the Markdown preview builds its elements itself (markdown.ts).
// Each tab with unsaved text keeps a recovery copy (as Write does), offered back by the next window if the page stops.
import { h, on } from '../core/dom.ts';
import { formatSize, plural } from '../core/format.ts';
import { baseName, nameKey, parentPath } from '../fs/names.ts';
import { offerDocument } from '../ai/tools/surfaces.ts';
import { plainSurface } from '../ai/tools/textjobs.ts';
import { pickFile, pickSave, type FileTypeChoice } from '../shell/filepicker.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { cannotHold, strayNote, ENCODING_NAMES, EOL_NAMES, EOL_SHORT, GoneError, MAX_TEXT_BYTES, type Encoding, type Eol } from './notepad/text.ts';
import { codeFileBytes, codeFileSize, encodingLabel, readCodeFile, savedEndings, writtenEncoding, type CodeFile, type Mixed } from './notepadpro/filetext.ts';
import { findPanelGuard } from './notepadpro/find-panel.ts';
import { filesPanel } from './notepadpro/files-panel.ts';
import { codeTabKey } from './notepadpro/tabkey.ts';
import { CODE_COPIES } from './notepad/recovery.ts';
import { createRecovery, type Recovery } from '../shell/recovery.ts';
import { langById, langFor, LANGS, type Bundle } from './notepadpro/languages.ts';
import type { Decoration, EditorState, EditorView, GutterMarker, RangeSet, Text } from './notepadpro/codemirror-types.ts';
import { markdownPreview } from './notepadpro/preview.ts';
import { APPS } from './catalog.ts';
import { createDocWindow, type DocWindow } from '../shell/docwindow.ts';
import { classicBar } from '../shell/menubar.ts';
import { helpMenu } from './classic-menus.ts';
import { describeError } from '../shell/dialogs.ts';

/** The bytes do not read as text. */
class NotText extends Error {}

/** The kinds the Open and Save as windows offer. All files comes first: it edits code of every kind. */
const CODE_TYPES: FileTypeChoice[] = [
  { label: 'All files', ext: [] },
  { label: 'Text', ext: ['txt'] },
  { label: 'Markdown', ext: ['md', 'markdown'] },
  { label: 'JSON', ext: ['json'] },
  { label: 'HTML', ext: ['html', 'htm'] },
  { label: 'CSS', ext: ['css'] },
  { label: 'JavaScript', ext: ['js', 'mjs', 'cjs'] },
  { label: 'TypeScript', ext: ['ts', 'tsx'] },
  { label: 'PHP', ext: ['php'] },
  { label: 'Python', ext: ['py'] },
];
const ZOOMS = [60, 70, 80, 90, 100, 110, 125, 150, 175, 200];

let loading: Promise<Bundle> | null = null;
/** The CodeMirror bundle, loaded once for every Light Code window. */
export function loadCodeMirror(): Promise<Bundle> {
  loading ??= import(new URL('../../vendor/codemirror.js', import.meta.url).href) as Promise<Bundle>;
  return loading;
}

/** The size last worked out for a text (texts never change: a change makes a new one), and how it was to be saved. */
const sizes = new WeakMap<object, { how: string; size: number }>();
/** The size already worked out for this text, saved this way, if it has been. */
function knownSize(doc: Text, d: { eol: Eol; bom: boolean; encoding: Encoding }): number | undefined {
  const known = sizes.get(doc);
  return known?.how === `${d.eol}|${d.bom}|${d.encoding}` ? known.size : undefined;
}
/** The file's size once saved: the bytes Save writes in the tab's own encoding, each line ending as written, and the BOM if it has one. */
function savedSize(doc: Text, d: { eol: Eol; bom: boolean; encoding: Encoding }): number {
  // Going over every line costs about a quarter of a second in a file of millions of lines, so a caret moved with
  // the text unchanged uses the size worked out before.
  const how = `${d.eol}|${d.bom}|${d.encoding}`;
  const known = knownSize(doc, d);
  if (known !== undefined) return known;
  function* pieces() {
    for (const iter = doc.iter(); !iter.next().done;) yield iter.lineBreak ? '\n' : iter.value;
  }
  const size = codeFileSize(pieces(), d.eol, d.bom, d.encoding);
  sizes.set(doc, { how, size });
  return size;
}

/** Why a file's bytes may not be text, asked before opening it and before saving it back. */
function oddText(name: string, odd: 'utf-16' | 'binary'): string {
  return odd === 'utf-16'
    ? `“${name}” looks like UTF-16 (“Unicode”) text saved without its mark. Light Code reads it as letters with a NUL between each, and saving it from here can damage it.`
    : `“${name}” holds control bytes that text does not have, so it may not be text. Saving it from here can damage it.`;
}

interface Doc {
  id: number;
  path: string | null;
  name: string;
  state: EditorState;
  /** The text as last saved or opened, to tell whether there are changes. */
  saved: Text;
  eol: Eol;
  savedEol: Eol;
  /** The file started with the invisible UTF-8 mark (a BOM): it goes back on saving. */
  bom: boolean;
  /** How the file is stored (UTF-8, or UTF-16 or Windows-1252 from an older program): saved back the same way. */
  encoding: CodeFile['encoding'];
  /** Mixed line endings: each line keeps its own on save. Null once one kind is picked (or the file has one kind). */
  mixed: Mixed | null;
  savedMixed: boolean;
  /** The bytes may not be text (opened anyway after a warning): the first save asks before writing them back. */
  odd: CodeFile['odd'];
  /** Its file (the id of the copy opened or last saved, so a save replaces only that copy) and its saves, one at a time. */
  file: DocWindow;
  lang: string;
  tab: HTMLElement;
  /** The tab's recovery copy of unsaved text (each tab its own), and the tab's life: closing it on purpose drops the copy. */
  recovery: Recovery;
  life: AbortController;
  /** A recovered tab's folder of the file it came from, where Save as starts. */
  folderHint: string | null;
}

export const notepadProApp: AppDef = {
  ...APPS.notepadpro,
  async launch(app, arg) {
    app.root.classList.add('npp');
    app.root.append(h('p', { class: 'app-message' }, 'Loading the editor...'));
    let cm: Bundle;
    try {
      cm = await loadCodeMirror();
    } catch (error) {
      loading = null;
      app.root.replaceChildren(h('p', { class: 'app-message', role: 'alert' }, 'The editor could not be loaded. Check the connection to the server, then open Light Code again.'));
      console.error(error);
      return;
    }
    if (app.signal.aborted) return;
    await run(app, cm, arg);
  },
};

async function run(app: AppHandle, cm: Bundle, arg: string | undefined): Promise<void> {
  const shell = app.shell;
  let nextId = 1;
  let untitled = 1;
  const docs: Doc[] = [];
  let active: Doc | null = null;
  let wrap = false;
  let spaces = false;
  let zoom = 100;
  let preview = true;

  // ---- The editor's parts that change while it runs ----
  const langBox = new cm.Compartment();
  const wrapBox = new cm.Compartment();
  const spaceBox = new cm.Compartment();
  const zoomBox = new cm.Compartment();

  // Bookmarks: a set of line markers that moves with the text.
  const toggleMark = cm.StateEffect.define<number>({ map: (pos, mapping) => mapping.mapPos(pos) });
  const markGutter = new (class extends cm.GutterMarker {
    toDOM() {
      return h('span', { class: 'npp-mark', 'aria-hidden': 'true' }, '●');
    }
  })();
  const marks = cm.StateField.define<RangeSet<GutterMarker>>({
    create: () => cm.RangeSet.empty,
    update(set, tr) {
      set = set.map(tr.changes);
      for (const e of tr.effects) {
        if (!e.is(toggleMark)) continue;
        let has = false;
        set.between(e.value, e.value, () => {
          has = true;
        });
        set = has ? set.update({ filter: from => from !== e.value }) : set.update({ add: [markGutter.range(e.value)] });
      }
      return set;
    },
  });
  const markLine = cm.Decoration.line({ class: 'npp-marked' });
  const markDecos = cm.EditorView.decorations.compute([marks], state => {
    const b = new cm.RangeSetBuilder<Decoration>();
    const it = state.field(marks).iter();
    for (; it.value; it.next()) b.add(it.from, it.from, markLine);
    return b.finish();
  });
  const markers = (state: EditorState): number[] => {
    const out: number[] = [];
    const it = state.field(marks).iter();
    for (; it.value; it.next()) out.push(it.from);
    return out;
  };

  // Tab puts the indent at the caret (a selection over several lines is indented line by line); Shift+Tab takes it away.
  const tabKey = codeTabKey(cm);
  const fontTheme = (z: number) => cm.EditorView.theme({ '&': { fontSize: `${(14 * z) / 100}px` } });

  // ---- The window ----
  const langSelect = h('select', { class: 'field npp-lang', 'aria-label': 'Language', title: 'Language (colours the text)' }, ...LANGS.map(l => h('option', { value: l.id }, l.label)));
  const tabs = h('div', { class: 'npp-tabs', role: 'tablist', 'aria-label': 'Open files' });
  const host = h('div', { class: 'npp-editor' });
  const status = h('div', { class: 'statusbar npp-status', role: 'status' });
  // The Markdown preview (preview.ts), beside the text of a Markdown tab.
  const mdPreview = markdownPreview(cm, app.signal, () => !!active && active.lang === 'markdown' && preview, () => view.state.doc.toString());
  const renderPreview = () => mdPreview.render();

  // Find in files (files-panel.ts)
  const files = filesPanel<Doc>({ shell, signal: app.signal, view: () => view, active: () => active, docs: () => docs, openPath, refresh, renderPreview });
  const openFiles = () => files.open();

  // ---- Menu bar and toolbar: every command the old button row had, and the editor's own (Undo, Go to line...) ----
  const has = () => !!active;
  /** Runs a CodeMirror command on the text, with the keyboard back in it. */
  const onView = (command: (v: EditorView) => unknown) => () => {
    if (!active) return;
    view.focus();
    command(view);
  };
  const clip = (what: 'cut' | 'copy') => onView(() => document.execCommand(what));
  const chosen = () => !!active && !view.state.selection.main.empty;
  const isMarkdown = () => active?.lang === 'markdown';
  const EOLS: Eol[] = ['\r\n', '\n', '\r'];
  const setEol = (to: Eol) => {
    if (!active) return;
    active.eol = to;
    active.mixed = null;
    refresh();
    shell.toast(`“${active.name}” will save with ${EOL_NAMES[active.eol]} line endings.`);
  };
  const toggleWrap = () => {
    wrap = !wrap;
    view.dispatch({ effects: wrapBox.reconfigure(wrap ? cm.EditorView.lineWrapping : []) });
  };
  const toggleSpaces = () => {
    spaces = !spaces;
    view.dispatch({ effects: spaceBox.reconfigure(spaces ? cm.highlightWhitespace() : []) });
  };
  const togglePreview = () => {
    preview = !preview;
    void renderPreview();
  };
  const bar = classicBar({
    menus: [
      { label: 'File', items: [
        { label: 'New tab', icon: 'new', shortcut: 'Alt+N', action: () => newTab() },
        { label: 'Open...', icon: 'open', shortcut: 'Ctrl+O', action: () => void openPicked() },
        { separator: true },
        { label: 'Save', icon: 'save', shortcut: 'Ctrl+S', enabled: has, action: () => void save() },
        { label: 'Save as...', icon: 'save-as', shortcut: 'Ctrl+Shift+S', enabled: has, action: () => void saveAs() },
        { separator: true },
        { label: 'Close tab', shortcut: 'Alt+W', enabled: has, action: () => active && void closeTab(active) },
        { label: 'Close window', icon: 'close', shortcut: 'Alt+Q', action: () => app.close() },
      ] },
      { label: 'Edit', items: [
        { label: 'Undo', icon: 'undo', shortcut: 'Ctrl+Z', enabled: has, action: onView(cm.undo) },
        { label: 'Redo', icon: 'redo', shortcut: 'Ctrl+Y', enabled: has, action: onView(cm.redo) },
        { separator: true },
        { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', enabled: chosen, action: clip('cut') },
        { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', enabled: chosen, action: clip('copy') },
        { separator: true },
        { label: 'Select all', icon: 'select-all', shortcut: 'Ctrl+A', enabled: has, action: onView(cm.selectAll) },
      ] },
      { label: 'View', items: [
        { label: 'Word wrap', checked: () => wrap, action: toggleWrap },
        { label: 'Show spaces and tabs', checked: () => spaces, action: toggleSpaces },
        { label: 'Markdown preview', checked: () => preview, enabled: isMarkdown, action: togglePreview },
        { separator: true },
        { label: 'Zoom in', icon: 'zoom-in', shortcut: 'Ctrl++', enabled: () => zoom < ZOOMS[ZOOMS.length - 1], action: () => step(1) },
        { label: 'Zoom out', icon: 'zoom-out', shortcut: 'Ctrl+-', enabled: () => zoom > ZOOMS[0], action: () => step(-1) },
        { label: 'Normal size (100%)', shortcut: 'Ctrl+0', enabled: () => zoom !== 100, action: () => setZoom(100) },
        { separator: true },
        // The browser keeps Ctrl+PageDown and Ctrl+PageUp (they still work where it passes them on), so none is shown.
        { label: 'Next tab', enabled: () => docs.length > 1, action: () => cycle(1) },
        { label: 'Previous tab', enabled: () => docs.length > 1, action: () => cycle(-1) },
      ] },
      { label: 'Search', items: [
        { label: 'Find...', icon: 'find', shortcut: 'Ctrl+F', enabled: has, action: onView(cm.openSearchPanel) },
        { label: 'Find next', shortcut: 'F3', enabled: has, action: onView(cm.findNext) },
        { label: 'Find previous', shortcut: 'Shift+F3', enabled: has, action: onView(cm.findPrevious) },
        { label: 'Replace...', icon: 'replace', shortcut: 'Ctrl+H', enabled: has, action: onView(cm.openSearchPanel) },
        { label: 'Go to line...', shortcut: 'Ctrl+G', enabled: has, action: onView(cm.gotoLine) },
        { separator: true },
        { label: 'Find in files...', shortcut: 'Ctrl+Shift+F', action: openFiles },
        { separator: true },
        { label: 'Bookmark this line', shortcut: 'Ctrl+F2', enabled: has, action: () => (toggleBookmark(), view.focus()) },
        { label: 'Next bookmark', shortcut: 'F2', enabled: has, action: () => jumpMark(1) },
        { label: 'Previous bookmark', shortcut: 'Shift+F2', enabled: has, action: () => jumpMark(-1) },
      ] },
      { label: 'Format', items: [
        { label: 'Language', enabled: has, submenu: () => LANGS.map(l => ({ label: l.label, checked: () => active?.lang === l.id, action: () => setLang(l.id) })) },
        { label: 'Line endings when saving', enabled: has, submenu: () => EOLS.map(e => ({ label: `${EOL_NAMES[e]} (${EOL_SHORT[e]})`, checked: () => !active?.mixed && active?.eol === e, action: () => setEol(e) })) },
      ] },
      helpMenu(shell, [], app),
    ],
    tools: [
      { label: 'New tab', icon: 'new', shortcut: 'Alt+N', action: () => newTab() },
      { label: 'Open', icon: 'open', shortcut: 'Ctrl+O', action: () => void openPicked() },
      { label: 'Save', icon: 'save', shortcut: 'Ctrl+S', enabled: has, action: () => void save() },
      { label: 'Save as', icon: 'save-as', shortcut: 'Ctrl+Shift+S', enabled: has, action: () => void saveAs() },
      '|',
      { label: 'Cut', icon: 'cut', shortcut: 'Ctrl+X', enabled: chosen, action: clip('cut') },
      { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', enabled: chosen, action: clip('copy') },
      '|',
      { label: 'Undo', icon: 'undo', shortcut: 'Ctrl+Z', enabled: has, action: onView(cm.undo) },
      { label: 'Redo', icon: 'redo', shortcut: 'Ctrl+Y', enabled: has, action: onView(cm.redo) },
      '|',
      { label: 'Find', icon: 'find', shortcut: 'Ctrl+F', enabled: has, action: onView(cm.openSearchPanel) },
      { label: 'Replace', icon: 'replace', shortcut: 'Ctrl+H', enabled: has, action: onView(cm.openSearchPanel) },
      '|',
      { id: 'wrap', label: 'Word wrap', icon: 'justify', pressed: () => wrap, action: toggleWrap },
      { label: 'Zoom in', icon: 'zoom-in', shortcut: 'Ctrl++', enabled: () => zoom < ZOOMS[ZOOMS.length - 1], action: () => step(1) },
      { label: 'Zoom out', icon: 'zoom-out', shortcut: 'Ctrl+-', enabled: () => zoom > ZOOMS[0], action: () => step(-1) },
      '|',
      { widget: langSelect },
    ],
  }, { layer: shell.menus, signal: app.signal, scope: app.root, doc: () => (active && !host.hidden ? (view.contentDOM as HTMLElement) : null), label: 'Light Code menu bar' });

  app.root.replaceChildren(bar.el, tabs, h('div', { class: 'npp-main' }, host, mdPreview.el), files.el, status);

  // ---- One editor view; each tab keeps its own state ----
  const keys = cm.keymap.of([
    { key: 'Mod-s', run: () => (void save(), true) },
    { key: 'Mod-Shift-s', run: () => (void saveAs(), true) },
    { key: 'Mod-o', run: () => (void openPicked(), true) },
    // Alt+N and Alt+W are the ones shown: a browser keeps Ctrl+N and Ctrl+W (Ctrl+W would close the whole desktop's
    // page). Ctrl+N and Ctrl+W still work where a browser passes them on.
    { key: 'Alt-n', run: () => (newTab(), true) },
    { key: 'Alt-w', run: () => (active && void closeTab(active), true) },
    { key: 'Mod-n', run: () => (newTab(), true) },
    { key: 'Mod-w', run: () => (active && void closeTab(active), true) },
    { key: 'Mod-h', run: cm.openSearchPanel },
    { key: 'Mod-g', run: cm.gotoLine },
    { key: 'Mod-F2', run: () => (toggleBookmark(), true) },
    { key: 'F2', run: () => (jumpMark(1), true) },
    { key: 'Shift-F2', run: () => (jumpMark(-1), true) },
    { key: 'Mod-PageDown', run: () => (cycle(1), true) },
    { key: 'Mod-PageUp', run: () => (cycle(-1), true) },
  ]);

  // ---- Patterns run in workers with a time limit, never in the page (one that backtracks for ever froze it) ----
  // Find in files runs its own (files-panel.ts); this is the Find/Replace panel's check (find-panel.ts).
  const guard = findPanelGuard(cm, () => view, app.signal);

  function extensions(lang: string) {
    return [
      keys, guard.extension,
      cm.lineNumbers(), cm.highlightActiveLineGutter(), cm.gutter({ class: 'npp-marks', markers: v => v.state.field(marks) }),
      cm.foldGutter(), cm.highlightSpecialChars(), cm.history(), cm.drawSelection(), cm.dropCursor(), cm.indentOnInput(),
      cm.syntaxHighlighting(cm.defaultHighlightStyle, { fallback: true }), cm.bracketMatching(), cm.closeBrackets(),
      cm.rectangularSelection(), cm.crosshairCursor(), cm.highlightActiveLine(), cm.highlightSelectionMatches(),
      cm.search({ top: true }), marks, markDecos,
      cm.keymap.of([...cm.closeBracketsKeymap, ...cm.defaultKeymap, ...cm.searchKeymap, ...cm.historyKeymap, ...cm.foldKeymap, tabKey]),
      langBox.of(langById(lang).make(cm)),
      wrapBox.of(wrap ? cm.EditorView.lineWrapping : []),
      spaceBox.of(spaces ? cm.highlightWhitespace() : []),
      zoomBox.of(fontTheme(zoom)),
      cm.EditorView.updateListener.of(u => {
        if (u.docChanged || u.selectionSet) refresh(u.docChanged);
      }),
      cm.EditorView.contentAttributes.of({ 'aria-label': 'Text', spellcheck: 'false', autocapitalize: 'off' }),
    ];
  }

  const view = new cm.EditorView({ parent: host, state: cm.EditorState.create({ doc: '', extensions: extensions('text') }) });
  app.signal.addEventListener('abort', () => view.destroy(), { once: true });
  host.hidden = true;

  const isDirty = (d: Doc) => {
    const state = d === active ? view.state : d.state;
    return !state.doc.eq(d.saved) || d.eol !== d.savedEol || !!d.mixed !== d.savedMixed;
  };

  /** The size each tab's status bar shows, and the wait before a long text's new size is worked out. */
  const shownSize = new WeakMap<Doc, number>();
  let sizeTimer = 0;
  app.signal.addEventListener('abort', () => clearTimeout(sizeTimer), { once: true });
  function refresh(changed = false, exact = false) {
    const d = active;
    app.setDirty(docs.some(isDirty));
    for (const doc of docs) {
      const dirty = isDirty(doc);
      doc.tab.classList.toggle('dirty', dirty);
      // Saved (or changed back to how it was saved): its recovery copy is no longer needed.
      if (!dirty) doc.recovery.drop();
    }
    if (!d) {
      status.textContent = 'No file open. Press New or Open.';
      app.setTitle('Light Code');
      return;
    }
    // No star here: the taskbar marks a window with unsaved text itself (one star, not two), and the tab has its dot.
    app.setTitle(`${d.name} - Light Code`);
    const state = view.state;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.head);
    // Columns count letters (an emoji is one), and the size is the file's size on saving, in its own encoding, line endings included.
    const col = [...line.text.slice(0, sel.head - line.from)].length + 1;
    const chosen = state.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0);
    const count = markers(state).length;
    // In a text of many lines the size follows once typing pauses (its sum goes over every line): a key, or a caret
    // moved straight after it, shows the size from before until then.
    let size = knownSize(state.doc, d);
    const before = shownSize.get(d);
    if (size === undefined && !exact && before !== undefined && (state.doc.lines >= 100_000 || state.doc.length >= 1_000_000)) {
      size = before;
      clearTimeout(sizeTimer);
      sizeTimer = window.setTimeout(() => active === d && refresh(false, true), 150);
    }
    size ??= savedSize(state.doc, d);
    shownSize.set(d, size);
    status.textContent = [
      `Ln ${line.number}, Col ${col}${chosen ? `, ${chosen} chosen` : ''}`,
      `${plural(state.doc.lines, 'line')}, ${formatSize(size)}`,
      langById(d.lang).label, d.mixed ? 'Mixed line endings' : EOL_NAMES[d.eol], encodingLabel(d.encoding, d.bom), `${zoom}%`,
      count ? plural(count, 'bookmark') : '',
    ].filter(Boolean).join('  ·  ');
    langSelect.value = d.lang;
    if (changed && d.lang === 'markdown' && preview) mdPreview.later();
  }

  // ---- Tabs ----
  /** A tab for a file named `name`; `doc` is the tab's document, read when the tab is clicked. */
  function makeTab(name: string, path: string | null, doc: () => Doc): HTMLElement {
    const close = h('button', { type: 'button', class: 'npp-tab-x', title: 'Close (Alt+W)', tabindex: '-1', 'aria-label': `Close ${name}` }, '×');
    const label = h('span', { class: 'npp-tab-name' }, name);
    const tab = h('div', { class: 'npp-tab', role: 'tab', tabindex: '-1', title: path ?? name }, label, close);
    on(tab, 'mousedown', (e: MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
        void closeTab(doc());
      }
    }, app.signal);
    on(tab, 'click', (e: MouseEvent) => {
      if (e.target !== close) activate(doc());
    }, app.signal);
    on(close, 'click', () => void closeTab(doc()), app.signal);
    return tab;
  }

  // The strip as a tab list: Left and Right (round the ends), Home and End choose a tab and keep the focus on it;
  // Delete closes the focused tab (asking first if it has changes).
  on(tabs, 'keydown', async (e: KeyboardEvent) => {
    const at = docs.findIndex(d => d.tab === e.target);
    if (at < 0 || e.ctrlKey || e.altKey || e.metaKey) return;
    const to = e.key === 'ArrowRight' ? (at + 1) % docs.length : e.key === 'ArrowLeft' ? (at - 1 + docs.length) % docs.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? docs.length - 1 : -1;
    if (to >= 0) {
      e.preventDefault();
      activate(docs[to]);
      docs[to].tab.focus();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      await closeTab(docs[at]);
      active?.tab.focus();
    }
  }, app.signal);

  function labelTab(d: Doc) {
    d.tab.querySelector('.npp-tab-name')!.textContent = d.name;
    d.tab.title = d.path ?? d.name;
    d.tab.querySelector('.npp-tab-x')!.setAttribute('aria-label', `Close ${d.name}`);
  }

  function activate(d: Doc) {
    // The tab in front keeps the editor as it is: its stored state is from when it was last switched to, so putting
    // that back would throw away everything typed since (a click on its own tab, closing it, Save on closing).
    const switching = active !== d;
    if (active && switching) active.state = view.state;
    active = d;
    host.hidden = false;
    // Settings chosen while this tab was in the background apply now.
    if (switching) view.setState(d.state);
    view.dispatch({ effects: [wrapBox.reconfigure(wrap ? cm.EditorView.lineWrapping : []), spaceBox.reconfigure(spaces ? cm.highlightWhitespace() : []), zoomBox.reconfigure(fontTheme(zoom))] });
    for (const doc of docs) {
      doc.tab.classList.toggle('active', doc === d);
      doc.tab.setAttribute('aria-selected', String(doc === d));
      doc.tab.tabIndex = doc === d ? 0 : -1; // one stop in the Tab order; the arrow keys move along the strip
    }
    d.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    refresh();
    void renderPreview();
    view.focus();
    bar.refresh();
  }

  function addDoc(file: CodeFile, path: string | null, name: string, fileId = ''): Doc {
    const { eol, bom, mixed, odd, encoding } = file;
    const lang = langFor(name).id;
    const state = cm.EditorState.create({ doc: file.text, extensions: extensions(lang) });
    const life = new AbortController();
    if (app.signal.aborted) life.abort();
    else app.signal.addEventListener('abort', () => life.abort(), { once: true });
    // The tab, the recovery copy and the saves are made with the document: their callbacks read it only when they run,
    // which is never before addDoc returns.
    const d: Doc = {
      id: nextId++, path, name, state, saved: state.doc, eol, savedEol: eol, bom, encoding, mixed, savedMixed: !!mixed, odd, lang, life, folderHint: null,
      tab: makeTab(name, path, () => d),
      // A copy of the tab's unsaved text every two minutes (and when the page goes to the background), offered back by
      // the next Light Code window if the page stops before it is saved: the bytes a save would write, so it opens again
      // with its encoding and line endings. A text too big for Light Code to open again is not kept.
      recovery: createRecovery(shell, life.signal, {
        ...CODE_COPIES,
        unsaved: () => docs.includes(d) && isDirty(d),
        // A text is never changed in place (a change makes a new one), so the text itself tells a change.
        token: () => (d === active ? view.state.doc : d.state.doc),
        snapshot: () => snapshot(d).bytes,
        note: () => ({ label: d.name, path: d.path }),
        canKeep: () => savedSize(d === active ? view.state.doc : d.state.doc, d) <= MAX_TEXT_BYTES,
      }),
      file: createDocWindow(shell, {
        signal: app.signal,
        // Taken when a save starts, from this tab: typing (or switching tabs) while it is on its way does not count as saved.
        snapshot: () => snapshot(d),
        saved: (snap, entry) => {
          d.name = entry.name;
          const kind = langFor(entry.name).id;
          if (kind !== d.lang && d === active) setLang(kind);
          markSaved(d, snap);
          labelTab(d);
        },
        moved: p => void (d.path = p),
        prepare: async () => (await oddSaveOk(d)) && (await utf8Ok(d)),
        // A file bigger than Light Code opens is not written: the tab keeps the text, still marked unsaved.
        check: async snap => !(await tooBig(snap.bytes.length)),
        pickTarget: async () => {
          const target = await pickSave(shell, { title: 'Save as', folder: d.path ? parentPath(d.path) : d.folderHint ?? '/Documents', name: d.name, types: CODE_TYPES });
          return target ? { path: target.path, replace: target.replace, id: target.id } : null;
        },
      }),
    };
    if (path) d.file.open(path, fileId);
    docs.push(d);
    tabs.append(d.tab);
    activate(d);
    return d;
  }

  function newTab() {
    addDoc({ text: '', eol: '\n', bom: false, encoding: 'utf-8', mixed: null, odd: null }, null, `new ${untitled++}.txt`);
  }

  async function openPath(path: string) {
    const already = docs.find(d => d.path === path);
    if (already) return activate(already);
    if (path.startsWith(`${CODE_COPIES.folder}/`) && path.endsWith(CODE_COPIES.ext)) return openCopy(path);
    try {
      const entry = await shell.fs.stat(path);
      if (!entry || entry.kind !== 'file') throw new GoneError();
      if (entry.size > MAX_TEXT_BYTES) {
        await shell.dialogs.alert('Too big to open', `“${entry.name}” is ${formatSize(entry.size)}. Light Code opens files up to ${formatSize(MAX_TEXT_BYTES)}. It is safe where it is.`);
        return;
      }
      const bytes = await shell.fs.readFile(path);
      const file = readCodeFile(bytes);
      if (!file) throw new NotText();
      // Bytes that read as UTF-8 but may not be text (UTF-16 with no mark is UTF-8 full of NULs) are asked about first.
      if (file.odd && !(await shell.dialogs.confirm({ title: 'This may not be text', text: oddText(entry.name, file.odd), ok: 'Open anyway', cancel: 'Cancel' }))) return;
      // An untouched empty "new" tab is replaced, as in Notepad++.
      const spare = docs.length === 1 && !docs[0].path && !isDirty(docs[0]) && view.state.doc.length === 0 ? docs[0] : null;
      addDoc(file, path, entry.name, entry.id);
      if (spare) removeDoc(spare);
      const strays = strayNote(file);
      if (strays) shell.toast(`“${entry.name}”: ${strays}`);
    } catch (error) {
      await shell.dialogs.alert('Could not open that', error instanceof NotText
        ? `“${baseName(path)}” does not look like text, so it was not opened. It is safe where it is.`
        : error instanceof GoneError
          ? 'That file is not there any more. It may have been moved or deleted.'
          : `“${baseName(path)}” could not be read just now, so it was not opened. It is safe where it is: try again in a moment. (${describeError(error)})`);
    }
  }

  /** A recovery copy from the "not saved" offer: a tab with its text, unsaved, under the name it had (Save asks where). */
  async function openCopy(path: string) {
    let file: CodeFile | null = null;
    try {
      file = readCodeFile(await shell.fs.readFile(path));
    } catch {
      // Said below.
    }
    if (!file) {
      await shell.dialogs.alert('Could not open that', 'This recovery copy could not be read: it may have been cut short while it was being kept. Nothing else was changed.');
      return;
    }
    const d = addDoc(file, null, 'Recovered.txt');
    // Unsaved, with no file behind it: the file it came from stays as it was.
    d.saved = cm.EditorState.create({ doc: '' }).doc;
    const was = await d.recovery.adopt(path);
    if (!docs.includes(d)) return;
    d.name = was.label;
    d.folderHint = was.path ? parentPath(was.path) : null;
    labelTab(d);
    if (d === active && langFor(d.name).id !== d.lang) setLang(langFor(d.name).id);
    refresh();
    shell.toast(`Recovered “${d.name}”: a copy kept before it was saved. Save it to keep it (Save asks where).`);
  }

  async function openPicked() {
    const path = await pickFile(shell, { title: 'Open', folder: active?.path ? parentPath(active.path) : '/Documents', types: CODE_TYPES });
    if (path) await openPath(path);
  }

  function removeDoc(d: Doc) {
    const i = docs.indexOf(d);
    docs.splice(i, 1);
    d.tab.remove();
    // Closed on purpose (after its unsaved question): its recovery copy goes.
    d.life.abort();
    if (active === d) {
      active = null;
      const next = docs[Math.min(i, docs.length - 1)];
      if (next) activate(next);
      else {
        host.hidden = true;
        mdPreview.el.hidden = true;
        refresh();
        bar.refresh();
      }
    } else refresh();
  }

  async function closeTab(d: Doc) {
    if (isDirty(d)) {
      activate(d);
      const answer = await shell.dialogs.ask<'save' | 'drop' | 'cancel'>({
        title: 'Not saved',
        text: `“${d.name}” has changes that are not saved.`,
        buttons: [
          { label: 'Save', value: 'save', primary: true },
          { label: 'Close without saving', value: 'drop', danger: true },
          { label: 'Cancel', value: 'cancel' },
        ],
        cancel: 'cancel',
      });
      if (answer === 'cancel') return;
      if (answer === 'save' && !(await d.file.save())) return;
      // Typed while the save was on its way (shell/windows.ts does the same for a window): that text is not saved yet,
      // so the tab stays open, still marked unsaved.
      if (answer === 'save' && docs.includes(d) && isDirty(d)) {
        await shell.dialogs.alert('Not closed', `“${d.name}” was saved, but what was typed while it was saving is not saved yet, so the tab was left open.`);
        return;
      }
    }
    if (docs.includes(d)) removeDoc(d);
  }

  function cycle(dir: 1 | -1) {
    if (!active || docs.length < 2) return;
    activate(docs[(docs.indexOf(active) + dir + docs.length) % docs.length]);
  }

  // ---- Saving ----
  // Taken when a save starts, from the tab being saved: typing (or switching tabs) while it is on its way does not count as saved.
  const snapshot = (d: Doc) => {
    const doc = d === active ? view.state.doc : d.state.doc;
    const text: string = doc.toString();
    // A file with mixed endings keeps each line's own; lines added in between get the file's main ending.
    const ends = savedEndings(text, d.eol, d.mixed);
    // The encoding the bytes are written in (UTF-8 for Western text that now holds a letter Windows-1252 cannot), kept
    // as the tab's own once saved.
    const encoding = writtenEncoding(text, d.encoding);
    const bom = encoding === d.encoding ? d.bom : false;
    return { doc, text, eol: d.eol, ends, encoding, bom, bytes: codeFileBytes(text, d.eol, d.bom, ends, d.encoding) };
  };
  /** A Windows-1252 file that now holds a letter it cannot store: asks before saving it as UTF-8 (as Light Notes does). */
  const utf8Ok = async (d: Doc) => {
    const text = d === active ? view.state.doc.toString() : d.state.doc.toString();
    const odd = cannotHold(text, d.encoding);
    if (odd === null) return true;
    return shell.dialogs.confirm({
      title: 'Save as UTF-8?',
      text: `“${d.name}” is stored as ${ENCODING_NAMES[d.encoding]} (Western) text, which cannot hold “${odd}” and maybe other letters in it. Save it as UTF-8 instead? Older programs may show its accents differently.`,
      ok: 'Save as UTF-8',
    });
  };
  /** Says so, before anything is written, when the file would be more than Light Code opens. */
  const tooBig = async (bytes: number) => {
    if (bytes <= MAX_TEXT_BYTES) return false;
    await shell.dialogs.alert('Too big to save', `This text would make a file of ${formatSize(bytes)}. Light Code saves and opens files up to ${formatSize(MAX_TEXT_BYTES)}, so it was not saved. The text is still here: make it shorter, or split it into more than one file.`);
    return true;
  };
  /** A file opened after "may not be text": its first save asks before writing it back. */
  const oddSaveOk = async (d: Doc) => {
    if (!d.odd) return true;
    const ok = await shell.dialogs.confirm({ title: 'Save this file?', text: `${oddText(d.name, d.odd)} Save it anyway?`, ok: 'Save anyway', cancel: 'Cancel', danger: true });
    if (ok) d.odd = null;
    return ok;
  };
  type Snapshot = ReturnType<typeof snapshot>;

  function saveAs(): Promise<boolean> {
    return active ? active.file.saveAs() : Promise.resolve(false);
  }

  /** One save per tab at a time (shell/docwindow.ts): a second Save waits for the first, so it replaces the copy the first one made. */
  function save(): Promise<boolean> {
    return active ? active.file.save() : Promise.resolve(false);
  }
  // The AI's document tools reach the tab in front (or bring another tab of the window to the front first). Each job is
  // one editor change of its own (userEvent "input.ai" never joins the typing before it), so one Ctrl+Z takes it back.
  const tabWith = (key: string) => docs.find(d => d.path !== null && nameKey(d.path) === key);
  offerDocument(app, { ...plainSurface({
    app: 'notepadpro',
    name: () => active?.name ?? 'Light Code',
    path: () => active?.path ?? null,
    text: () => view.state.doc.toString(),
    put: (_before, _after, span) => {
      view.dispatch({ changes: { from: span.start, to: span.start + span.removed.length, insert: span.inserted }, userEvent: 'input.ai', scrollIntoView: true });
    },
    usable: () => active !== null,
    holds: key => !!tabWith(key),
    choose: key => {
      const d = tabWith(key);
      if (d && d !== active) activate(d);
    },
  }), saving: { unsaved: () => !!active && isDirty(active), save } });
  // Save on closing the window: every tab with changes, each shown as it is saved; one not saved keeps the window open.
  app.onSave?.(async () => {
    for (const d of docs.filter(isDirty)) {
      if (!docs.includes(d)) continue;
      activate(d);
      if (!(await save())) return false;
    }
    return true;
  });

  function markSaved(d: Doc, snap: Snapshot) {
    d.saved = snap.doc;
    d.savedEol = snap.eol;
    // The encoding the file now has on disk.
    d.encoding = snap.encoding;
    d.bom = snap.bom;
    // The endings just written are the file's own now.
    if (d.mixed && snap.ends) d.mixed = { text: snap.text, ends: snap.ends };
    d.savedMixed = !!d.mixed;
    refresh();
  }

  function setLang(id: string) {
    if (!active) return;
    active.lang = id;
    view.dispatch({ effects: langBox.reconfigure(langById(id).make(cm)) });
    refresh();
    void renderPreview();
  }

  // ---- Bookmarks ----
  function toggleBookmark() {
    if (!active) return;
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    view.dispatch({ effects: toggleMark.of(line.from) });
    refresh();
  }
  function jumpMark(dir: 1 | -1) {
    if (!active) return;
    const all = markers(view.state);
    if (!all.length) return shell.toast('No bookmarks yet. Ctrl+F2 bookmarks a line.');
    const here = view.state.doc.lineAt(view.state.selection.main.head).from;
    const target = dir > 0 ? (all.find(p => p > here) ?? all[0]) : ([...all].reverse().find(p => p < here) ?? all[all.length - 1]);
    view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
    view.focus();
  }

  // ---- Wiring ----
  function setZoom(z: number) {
    zoom = z;
    view.dispatch({ effects: zoomBox.reconfigure(fontTheme(zoom)) });
    refresh();
  }
  function step(dir: 1 | -1) {
    const i = ZOOMS.indexOf(zoom) + dir;
    if (i >= 0 && i < ZOOMS.length) setZoom(ZOOMS[i]);
  }
  on(langSelect, 'change', () => setLang(langSelect.value), app.signal);
  // Ctrl+Shift+F by the key's place on the keyboard, before the editor's own Ctrl+F sees it (with Shift held, some
  // keyboards and test drivers report "f", which the editor would read as plain Find).
  on(app.root, 'keydown', (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyF') {
      e.preventDefault();
      e.stopPropagation();
      openFiles();
    }
  }, app.signal, { capture: true });
  // Shortcuts that should work when the focus is outside the text (toolbar, tabs, find in files).
  on(app.root, 'keydown', (e: KeyboardEvent) => {
    if (host.contains(e.target as Node)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const act = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (ctrl && k === 's') act(() => void (e.shiftKey ? saveAs() : save()));
    else if (ctrl && k === 'o') act(() => void openPicked());
    else if (ctrl && k === 'n') act(newTab);
    else if (e.altKey && !ctrl && !e.shiftKey && e.code === 'KeyN') act(newTab);
    else if (e.altKey && !ctrl && !e.shiftKey && e.code === 'KeyW' && active) act(() => void closeTab(active!));
    else if (ctrl && (k === 'f' || k === 'h') && active) act(() => (view.focus(), cm.openSearchPanel(view)));
  }, app.signal);
  on(app.root, 'keydown', (e: KeyboardEvent) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.key === '+' || e.key === '=')) (e.preventDefault(), step(1));
    else if (ctrl && e.key === '-') (e.preventDefault(), step(-1));
    else if (ctrl && e.key === '0') (e.preventDefault(), setZoom(100));
  }, app.signal);

  setZoom(100);
  const recovering = !!arg && arg.startsWith(`${CODE_COPIES.folder}/`) && arg.endsWith(CODE_COPIES.ext);
  if (arg) await openPath(arg);
  if (!docs.length) newTab();
  // Tabs left unsaved by a page that stopped are offered back: an empty new window the offer came from then goes.
  if (!recovering && !app.signal.aborted) {
    void docs[0].recovery.offer(false, { untouched: () => docs.length === 1 && !docs[0].path && !isDirty(docs[0]) && view.state.doc.length === 0, close: () => app.close() });
  }
}
