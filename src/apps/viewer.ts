// Shared by the viewers that show one file at a time (PDF Viewer, Pictures, Player, Archive): a classic menu bar with
// File > Open... (Ctrl+O) and Close, and a work area below it. Opening another file clears the work area and loads the
// new file in the same window; everything the old file set up is stopped first (its own signal is aborted).
import { h } from '../core/dom.ts';
import { parentPath } from '../fs/names.ts';
import { pickFile, type FileTypeChoice } from '../shell/filepicker.ts';
import { classicBar, type BarItem, type BarMenu, type ToolEntry } from '../shell/menubar.ts';
import type { AppHandle } from '../shell/types.ts';
import { helpMenu } from './classic-menus.ts';

export interface ViewerSpec {
  /** Names the menu bar for screen readers ("PDF Viewer"). */
  name: string;
  /** Title of the Open window. */
  openTitle: string;
  /** Where the Open window starts when no file is open. */
  folder: string;
  types: FileTypeChoice[];
  /** Shows `path` (or the empty state when there is none) in `view.root`, using `view.signal` for every listener. */
  load(view: AppHandle, path: string | undefined): void | Promise<void>;
  /** More File menu items, after Open... (the PDF Viewer's Print...). */
  fileItems?: BarItem[];
  /** An Edit menu, for a viewer that has one (the PDF Viewer's Find). */
  editItems?: BarItem[];
  /** More menus, after Edit (the Player's Play menu). */
  menus?: BarMenu[];
  /** Toolbar buttons under the menu bar, if the viewer has any. */
  tools?: ToolEntry[];
  /** Given the menu bar once it is made, so the viewer can refresh what is greyed out. */
  onBar?: (bar: { refresh(): void }) => void;
}

export function openableViewer(app: AppHandle, arg: string | undefined, spec: ViewerSpec): Promise<void> {
  const shell = app.shell;
  // The work area can take the keyboard (not by Tab), so the menu bar's keys reach it whatever the file shows.
  const body = h('div', { class: 'viewer-body', tabindex: '-1' });
  let current = arg;
  let run: AbortController | null = null;
  let picking = false;

  async function choose(): Promise<void> {
    if (picking) return;
    picking = true;
    try {
      const path = await pickFile(shell, { title: spec.openTitle, folder: current ? parentPath(current) : spec.folder, ok: 'Open', types: spec.types });
      if (path && !app.signal.aborted) await start(path);
    } finally {
      picking = false;
    }
  }

  function start(path: string | undefined): void | Promise<void> {
    run?.abort();
    const mine = new AbortController();
    run = mine;
    app.signal.addEventListener('abort', () => mine.abort(), { once: true, signal: mine.signal });
    current = path;
    body.replaceChildren();
    return spec.load({ ...app, root: body, signal: mine.signal }, path);
  }

  const bar = classicBar({
    menus: [
      { label: 'File', items: [
        { label: 'Open...', icon: 'open', shortcut: 'Ctrl+O', action: () => void choose() },
        ...(spec.fileItems ?? []),
        { separator: true },
        { label: 'Close', icon: 'close', action: () => app.close() },
      ] },
      ...(spec.editItems ? [{ label: 'Edit', items: spec.editItems }] : []),
      ...(spec.menus ?? []),
      helpMenu(shell, [], app),
    ],
    ...(spec.tools ? { tools: spec.tools } : {}),
  }, { layer: shell.menus, signal: app.signal, scope: app.root, label: `${spec.name} menu bar`, bindShortcuts: true });
  app.root.replaceChildren(bar.el, body);
  spec.onBar?.(bar);
  // The keyboard stays in the window: opened with it on the window's frame, or when what had it is taken off (a file
  // shown in place of its loading bar, Cancel pressed, a file chosen in the Open window, whose old control is gone),
  // the work area takes it, so Ctrl+O, Alt+F and F10 still reach the menu bar. Elsewhere (another window, a dialog,
  // a control in this one) it is left where it is.
  const settle = () => {
    const frame = app.root.closest('.win');
    const now = document.activeElement;
    if (frame?.classList.contains('active') && (!now || now === document.body || now === frame)) body.focus({ preventScroll: true });
  };
  const watch = new MutationObserver(settle);
  watch.observe(body, { childList: true, subtree: true });
  app.signal.addEventListener('abort', () => watch.disconnect(), { once: true });
  const shown = Promise.resolve(start(arg));
  settle();
  return shown;
}
