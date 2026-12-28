// The desktop itself: puts the parts together (files, session, Recycle Bin, windows, menus, dialogs, taskbar,
// Start menu, desktop icons, wallpaper) and runs apps. Nothing here ever erases files by itself.
import { APPS, LOADERS, type AppId } from '../apps/catalog.ts';
import { HIDDEN_APPS } from '../release.ts';
import { storeAppDef, type StoreApp } from '../apps/storeapp.ts';
import { ServiceApi } from '../net/service.ts';
import { startPrinterMessages } from '../apps/printer/entry.ts';
import { pictureTooBig } from '../core/imagesize.ts';
import { LockScreen } from '../auth/lock.ts';
import { Bus } from '../core/bus.ts';
import { css, h, on } from '../core/dom.ts';
import { FileSystem } from '../fs/fs.ts';
import type { Store } from '../store/store.ts';
import { FileActions } from './actions.ts';
import { DialogLayer, isLockRefusal, isSignedOutRefusal } from './dialogs.ts';
import { createFolderView } from './foldview.ts';
import { fileTypeOf } from './filetypes.ts';
import { isAppShortcut, openShortcut } from './appshortcut.ts';
import { iconDefs } from './icons.ts';
import { changeInstalled, readInstalled } from './installed.ts';
import { bindDesktopKeys } from './keys.ts';
import { NoticeCentre } from './notices.ts';
import { dailyUpdateCheck } from './updatecheck.ts';
import { startReminders } from './reminders.ts';
import { MenuLayer } from './menu.ts';
import { DEFAULT_COLOUR, Session, THEMES, type Theme, type Wallpaper } from './session.ts';
import { StartMenu } from './startmenu.ts';
import { buildTaskbar } from './taskbar.ts';
import { Transfers } from './transfer.ts';
import { JobList } from './jobs.ts';
import { clearingNow, purgeCutoff, RecycleBin, TRASH_DIR } from './trash.ts';
import { serverDate } from '../net/fetchjson.ts';
import type { Account, AppDef, AppHandle, Clipboard, Shell } from './types.ts';
import { WindowManager, type CloseAnswer } from './windows.ts';
import { clearOldThreads } from '../apps/aichat/agents.ts';

const PICTURE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
};
const MAX_WALLPAPER_BYTES = 25 * 1024 * 1024;

/** A catalog app as the shell runs it: its code loads the first time it opens (the window shows at once, then fills). */
function catalogApp(id: AppId): AppDef {
  const meta = APPS[id];
  return {
    ...meta,
    launch: async (handle, arg) => {
      const waiting = h('p', { class: 'app-message' }, 'Opening...');
      handle.root.append(waiting);
      let real: AppDef;
      try {
        real = await LOADERS[id]();
      } catch {
        waiting.textContent = `${meta.title} could not be loaded. Check the connection to the server, then open it again.`;
        return;
      }
      waiting.remove();
      if (!handle.signal.aborted) await real.launch(handle, arg);
    },
  };
}

/** Exported only so the tests can run its parts (the wallpaper, say) without a page; startDesktop is the way in. */
export class DesktopShell implements Shell {
  readonly fs: FileSystem;
  readonly storeLabel: string;
  readonly windows: WindowManager;
  readonly menus: MenuLayer;
  readonly dialogs: DialogLayer;
  readonly session: Session;
  readonly bin: RecycleBin;
  readonly actions: FileActions;
  readonly transfers: Transfers;
  readonly jobs = new JobList();
  readonly changes = new Bus<string[]>();
  readonly clipboardChanged = new Bus<void>();
  readonly lockChanged = new Bus<boolean>();
  readonly settingsTaken = new Bus<string[]>();
  account: Account | null = null;
  lock!: LockScreen;
  clipboard: Clipboard | null = null;
  notices: NoticeCentre | null = null;
  private registry = new Map<string, AppDef>();
  private toasts: HTMLElement;
  private wallpaperEl: HTMLElement;
  private wallpaperUrl: string | null = null;
  private wallpaperGeneration = 0;

  constructor(store: Store, layers: Layers) {
    this.fs = new FileSystem(store);
    // A save still waiting for the server is said once, and listed in the Task Manager until it ends.
    let saving: ReturnType<JobList['start']> | null = null;
    this.fs.onSlow = slow => {
      saving?.end();
      saving = null;
      if (!slow) return;
      saving = this.jobs.start('Saving to the server', { detail: 'Waiting for the server to answer' });
      this.toast('Still saving: the server has not answered yet. Changes made meanwhile are saved after it, in turn.');
    };
    this.storeLabel = store.label;
    this.session = new Session(this.fs);
    // A damaged bin folder is mended where it is met (src/shell/trash.ts); the person is told, and it stays in the notices.
    this.bin = new RecycleBin(this.fs, { onMended: words => this.notify('The Recycle Bin was mended', words) });
    this.menus = new MenuLayer(layers.menus);
    this.dialogs = new DialogLayer(layers.modal);
    this.toasts = layers.toasts;
    this.wallpaperEl = layers.wallpaper;
    this.actions = new FileActions(this);
    this.transfers = new Transfers(this, layers.transfers);
    this.windows = new WindowManager(layers.windows, {
      savePrefs: (appId, prefs) => {
        this.session.data.windows[appId] = prefs;
        this.session.touch();
      },
      savedPrefs: appId => this.session.data.windows[appId],
      menu: (items, x, y, returnFocus) => this.menus.show(items, x, y, { returnFocus }),
      confirmClose: async (title, canSave) => canSave
        ? this.dialogs.ask<CloseAnswer>({
          title: 'Save your changes?',
          text: `“${title}” has changes that are not saved. Save them before it closes, or close it and they are lost.`,
          buttons: [
            { label: 'Save', value: 'save', primary: true },
            { label: 'Close without saving', value: 'discard', danger: true },
            { label: 'Keep it open', value: 'keep' },
          ],
          cancel: 'keep',
        })
        : (await this.dialogs.confirm({ title: 'Close without saving?', text: `“${title}” has changes that are not saved. If you close it they will be lost.`, ok: 'Close without saving', danger: true, cancel: 'Keep it open' })) ? 'discard' : 'keep',
    });
    // A save the lock turned down is made again once the screen is unlocked; one turned down because the session ended,
    // once the same person has signed in again (someone else gets a fresh page, and it is never written for them).
    let saveWaiting = false;
    this.session.onSaveError = error => {
      if (isLockRefusal(error) || isSignedOutRefusal(error)) saveWaiting = true;
      else void this.report('Could not remember your desktop settings', error);
    };
    this.lockChanged.on(locked => {
      if (locked || !saveWaiting) return;
      saveWaiting = false;
      void this.session.flush();
    });
  }

  registerApp(app: AppDef): void {
    this.registry.set(app.id, app);
  }

  hasApp(id: string): boolean {
    return this.registry.has(id);
  }

  installedApps = new Set<string>();
  storeApps = new Map<string, StoreApp>();

  setStoreApps(apps: StoreApp[]): void {
    // A store app never takes a built-in app's name.
    this.storeApps = new Map(apps.filter(a => !(a.id in APPS)).map(a => [a.id, a]));
    for (const id of [...this.registry.keys()]) {
      if (!(id in APPS) && !(this.storeApps.has(id) && this.installedApps.has(id))) this.unregisterStoreApp(id);
    }
    for (const a of this.storeApps.values()) if (this.installedApps.has(a.id)) this.registerApp(storeAppDef(a));
  }

  private unregisterStoreApp(id: string): void {
    for (const win of this.windows.list().filter(w => w.appId === id)) void this.windows.close(win);
    this.registry.delete(id);
  }

  async setInstalled(id: string, on: boolean): Promise<void> {
    if ((on && !this.storeApps.has(id)) || this.installedApps.has(id) === on) return;
    // Changed on top of the list as kept now (another tab or device may have added to it meanwhile), read strictly: one
    // that cannot be read is not replaced. Saved first: if the person's files cannot be written, nothing changes on screen.
    const next = new Set(await changeInstalled(this.fs, ids => void (on ? ids.add(id) : ids.delete(id))));
    this.installedApps = next;
    if (on) this.registerApp(storeAppDef(this.storeApps.get(id)!));
    else this.unregisterStoreApp(id);
  }

  apps(): AppDef[] {
    return [...this.registry.values()];
  }

  /** An app that is built but not ready (AppDef.preview), and this browser has not been let in to test it. */
  previewLocked(app: AppDef): boolean {
    return !!app.preview && !new URLSearchParams(location.search).has('preview');
  }

  async openApp(id: string, arg?: string): Promise<void> {
    const app = this.registry.get(id);
    if (!app) {
      await this.dialogs.alert('That app is not installed', 'This desktop has no app by that name yet.');
      return;
    }
    // A desktop shortcut, a file, the Terminal or a link can still ask for it: it stays shut the same way.
    if (this.previewLocked(app)) {
      await this.dialogs.alert(`${app.title} is not ready yet`, app.preview!);
      return;
    }
    // With no file, every call is a new window (File > New, the Start menu): an empty key would find a window that
    // began empty and has since been typed in or saved under a name.
    const key = app.single ? id : arg === undefined || arg === '' ? `${id}:new:${crypto.randomUUID()}` : `${id}:${arg}`;
    const existing = this.windows.find(key);
    if (existing) {
      this.windows.focus(existing);
      // Focusing alone would drop where the caller asked to go ("Chat › Agents", "Settings › AI", a book, Explorer's
      // search box).
      if (arg !== undefined) existing.reopen?.(arg);
      return;
    }
    const win = this.windows.create({ key, appId: id, title: app.title, icon: app.icon, size: app.size, minSize: app.minSize });
    const handle: AppHandle = {
      id: win.id,
      root: win.body,
      signal: win.abort.signal,
      shell: this,
      setTitle: t => {
        win.setTitle(t);
        this.windows.changed.emit();
      },
      setPath: path => {
        if (!app.single) win.key = path ? `${id}:${path}` : `${id}:new:${crypto.randomUUID()}`;
      },
      setIcon: i => {
        win.setIcon(i);
        this.windows.changed.emit();
      },
      setWidth: w => this.windows.setWidth(win, w),
      close: () => void this.windows.close(win),
      setDirty: dirty => {
        // Apps call this on every keystroke: the taskbar is redrawn only when the mark really changes.
        if (win.dirty === dirty) return;
        win.dirty = dirty;
        this.windows.changed.emit();
      },
      onClose: guard => {
        win.guard = guard;
      },
      onSave: save => {
        win.save = save;
      },
      onClosing: prepare => {
        win.prepareClose = prepare;
      },
      onReopen: listener => {
        win.reopen = listener;
      },
    };
    try {
      await app.launch(handle, arg);
    } catch (error) {
      win.dirty = false;
      win.guard = null;
      win.save = null;
      await this.windows.close(win);
      await this.report(`Could not open ${app.title}`, error);
    }
  }

  async openPath(path: string): Promise<void> {
    let entry;
    try {
      entry = await this.fs.stat(path);
    } catch (error) {
      await this.report('Could not open that', error);
      return;
    }
    if (!entry) {
      await this.dialogs.alert('Not there any more', 'This item may have been moved or deleted in another window.');
      return;
    }
    if (entry.kind === 'file' && isAppShortcut(entry.name)) {
      await openShortcut(this, path, entry.name);
      return;
    }
    const type = fileTypeOf(entry.name, entry.kind);
    const app = type.apps.find(id => this.registry.has(id));
    if (!app) {
      await this.dialogs.alert(
        `There is no app for “${entry.name}” yet`,
        `Nothing installed on this desktop can open a ${type.label.toLowerCase()} yet. The file is safe where it is.`,
      );
      return;
    }
    await this.openApp(app, path);
  }

  async applyBinPolicy(ask = false): Promise<boolean> {
    const { clear, days } = this.session.data.bin;
    if (clear === 'never') return true;
    // By the server's clock: this device's may be wrong (a year fast would clear everything for good). Unread, the
    // automatic clearing waits; a change the person makes in Settings still asks first, with the count.
    const now = clearingNow(await serverDate());
    if (!now && !ask) return true;
    const cutoff = purgeCutoff(clear, days, now ?? new Date());
    if (cutoff === null) return true;
    try {
      const due = await this.bin.dueBefore(cutoff);
      if (!due.length) return true;
      if (ask) {
        const ok = await this.dialogs.confirm({
          title: 'Delete old items now?',
          text: `${due.length === 1 ? '1 item' : due.length + ' items'} in the Recycle Bin ${due.length === 1 ? 'is' : 'are'} older than this setting allows. Applying it deletes ${due.length === 1 ? 'it' : 'them'} for good.`,
          ok: 'Delete them',
          danger: true,
          cancel: 'Keep the old setting',
        });
        if (!ok) return false;
      }
      const gone = await this.bin.purgeBefore(cutoff);
      if (gone) this.toast(`The Recycle Bin cleared ${gone === 1 ? '1 old item' : gone + ' old items'}.`);
    } catch (error) {
      await this.report('Could not clear old items from the Recycle Bin', error);
    }
    return true;
  }

  toast(message: string, action?: { label: string; run: () => void }): void {
    const el = h('div', { class: 'toast' }, h('span', {}, message));
    if (action) {
      const button = h('button', { type: 'button', class: 'toast-action' }, action.label);
      button.addEventListener('click', () => {
        el.remove();
        action.run();
      });
      el.append(button);
    }
    this.toasts.append(el);
    while (this.toasts.children.length > 4) this.toasts.firstElementChild?.remove();
    window.setTimeout(() => el.remove(), action ? 10000 : 5000);
  }

  notify(title: string, text: string, action?: { label: string; run: () => void }, optOut?: { label: string; run: (on: boolean) => void }, quiet = false): void {
    if (!quiet || !this.notices) this.toast(text ? `${title}: ${text}` : title, action);
    this.notices?.add(title, text, action, optOut);
  }

  setTheme(theme: Theme): void {
    this.session.data.theme = theme;
    this.session.touchSoon();
    this.applyTheme();
    // The same person's other tabs in this browser take the scheme at once, as they take file changes.
    this.themeTabs?.postMessage({ theme, who: this.account?.user().id ?? null });
  }

  /** Colour schemes chosen in this person's other tabs (opened with the first applyTheme). */
  private themeTabs: BroadcastChannel | null = null;

  applyTheme(): void {
    if (!this.themeTabs && typeof BroadcastChannel !== 'undefined') {
      this.themeTabs = new BroadcastChannel('tomlinos-theme');
      this.themeTabs.onmessage = event => {
        const m = event.data as { theme?: unknown; who?: unknown } | null;
        if (!m || !THEMES.some(t => t.id === m.theme) || m.who !== (this.account?.user().id ?? null)) return;
        if (this.session.data.theme === m.theme) return;
        this.session.data.theme = m.theme as Theme;
        this.applyTheme();
      };
    }
    document.documentElement.dataset.theme = this.session.data.theme;
    // Xfce calls its button Menu; the other schemes call it Start (Glass and Flat show only the orb).
    const word = this.session.data.theme === 'xfce' ? 'Menu' : 'Start';
    const label = document.querySelector('.start-label');
    if (label) label.textContent = word;
    // The word is hidden on phones and in Glass and Flat, so the button carries its name itself.
    document.querySelector('.start-btn')?.setAttribute('aria-label', word);
  }

  /**
   * Sign out from a button (Start, the tray, My account, the Panel): windows with unsaved changes are named first,
   * since if someone else signs in next the page starts afresh and that work is gone. Alt+Shift+L stays instant: it is
   * the quick way to hide the desktop, and the same person signing back in finds the work where it was.
   */
  async signOutAsking(): Promise<void> {
    if (!this.account) return;
    const unsaved = this.windows.list().filter(w => w.dirty).map(w => w.title);
    if (unsaved.length) {
      const names = unsaved.slice(0, 5).map(t => `“${t}”`).join(', ') + (unsaved.length > 5 ? ` and ${unsaved.length - 5} more` : '');
      const ok = await this.dialogs.confirm({
        title: 'Sign out with unsaved changes?',
        text: `${unsaved.length === 1 ? 'This window has' : 'These windows have'} changes that are not saved: ${names}. If you sign back in, ${unsaved.length === 1 ? 'it is' : 'they are'} still there; if someone else signs in, ${unsaved.length === 1 ? 'it is' : 'they are'} lost.`,
        ok: 'Sign out anyway',
        cancel: 'Cancel',
        danger: true,
      });
      if (!ok) return;
    }
    await this.account.signOut();
  }

  async report(title: string, error: unknown): Promise<void> {
    // Signed out: the sign-in screen says so, and a box waiting behind it would greet the person after signing in.
    if (isSignedOutRefusal(error)) return;
    await this.dialogs.error(title, error);
  }

  // ---- Wallpaper -----------------------------------------------------------------------------------------------

  applyLockHint(): void {
    let hint = this.wallpaperEl.querySelector<HTMLElement>('.desk-hint');
    if (!hint) {
      hint = h('p', { class: 'desk-hint', 'aria-hidden': 'true' }, 'Alt+L locks · Alt+Shift+L signs out');
      this.wallpaperEl.append(hint);
    }
    hint.hidden = !(this.session.data.lock.hint && this.lock.canLock);
  }

  async setWallpaper(wallpaper: Wallpaper): Promise<void> {
    this.session.data.wallpaper = wallpaper;
    this.session.touchSoon();
    await this.applyWallpaper();
  }

  /** Takes up the settings another tab saved (Session.adoptSettings): the background is drawn again, Settings told. */
  async takeUpSettings(): Promise<void> {
    const taken = await this.session.adoptSettings();
    if (!taken?.length) return;
    if (taken.includes('wallpaper')) await this.applyWallpaper();
    this.settingsTaken.emit(taken);
  }

  async applyWallpaper(): Promise<void> {
    const mine = ++this.wallpaperGeneration;
    const wp = this.session.data.wallpaper;
    const release = () => {
      if (this.wallpaperUrl) URL.revokeObjectURL(this.wallpaperUrl);
      this.wallpaperUrl = null;
      css(this.wallpaperEl, { 'background-image': null });
    };
    if (wp.kind === 'colour') {
      release();
      css(this.wallpaperEl, { 'background-color': wp.value });
      return;
    }
    // True once the picture is known to be unusable for good (gone, a folder, not a picture, too big); a read that
    // failed leaves it false.
    let unusable = false;
    try {
      const entry = await this.fs.stat(wp.path);
      const mime = entry ? PICTURE_MIME[wp.path.slice(wp.path.lastIndexOf('.') + 1).toLowerCase()] : undefined;
      if (!entry || entry.kind !== 'file' || !mime) {
        unusable = true;
        throw new Error('missing');
      }
      if (entry.size > MAX_WALLPAPER_BYTES) {
        unusable = true;
        this.toast('That picture is too big to use as a background (over 25 MB).');
        throw new Error('big');
      }
      const bytes = await this.fs.readFile(wp.path);
      if (mine !== this.wallpaperGeneration) return;
      if (pictureTooBig(bytes)) {
        unusable = true;
        this.toast('That picture has too many pixels to use as a background.');
        throw new Error('big');
      }
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
      release();
      this.wallpaperUrl = url;
      css(this.wallpaperEl, { 'background-image': `url("${url}")` });
    } catch {
      if (mine !== this.wallpaperGeneration) return;
      release();
      // The colour becomes the saved choice only when the picture can never be used (not there any more, say), so later
      // loads stop trying it. A read that failed (the server out of reach for a moment) shows the colour for now and
      // keeps the person's picture: the next load shows it again.
      if (unusable && this.session.data.wallpaper === wp) this.session.data.wallpaper = { kind: 'colour', value: DEFAULT_COLOUR };
      css(this.wallpaperEl, { 'background-color': DEFAULT_COLOUR });
      this.toast('The background picture could not be used, so the plain colour is showing.');
    }
  }
}

interface Layers {
  wallpaper: HTMLElement;
  desktop: HTMLElement;
  windows: HTMLElement;
  taskbar: HTMLElement;
  start: HTMLElement;
  menus: HTMLElement;
  modal: HTMLElement;
  toasts: HTMLElement;
  transfers: HTMLElement;
}

function buildLayers(root: HTMLElement): Layers {
  const wallpaper = h('div', { id: 'wallpaper' });
  const desktop = h('div', { id: 'desktop' });
  const windows = h('div', { id: 'windows' });
  const taskbar = h('div', { id: 'taskbar', role: 'region', 'aria-label': 'Taskbar' });
  const start = h('div', { id: 'layer-start' });
  const menus = h('div', { id: 'layer-menus' });
  const modal = h('div', { id: 'layer-modal' });
  const toasts = h('div', { id: 'layer-toasts', role: 'status', 'aria-live': 'polite' });
  const transfers = h('div', { id: 'layer-transfers', role: 'region', 'aria-label': 'Uploads and downloads' });
  const drag = h('div', { id: 'layer-drag' });
  root.replaceChildren(iconDefs(), h('div', { id: 'screen' }, wallpaper, desktop, windows), taskbar, start, menus, modal, transfers, toasts, drag);
  return { wallpaper, desktop, windows, taskbar, start, menus, modal, toasts, transfers };
}

/** `account` is the signed-in person when the desktop runs on its server; null for a copy kept in this browser. */
export async function startDesktop(root: HTMLElement, store: Store, account: Account | null = null): Promise<Shell> {
  const layers = buildLayers(root);
  const shell = new DesktopShell(store, layers);
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  shell.account = account;
  // Housekeeping turned down while signed out is run again when the same person signs back in.
  let tidyAgain = () => {};
  shell.lock = new LockScreen({
    root,
    shell,
    api: account?.api ?? null,
    user: () => shell.account?.user() ?? null,
    settings: () => shell.session.data.lock,
    signedOut: message => void shell.account?.signOut(message),
    sessionEnded: ended => {
      shell.session.hold(ended);
      if (!ended) tidyAgain();
    },
  });

  // Every app from the catalog; its code loads the first time it opens (the window shows at once, then fills).
  for (const meta of Object.values(APPS)) {
    const id = meta.id as AppId;
    if (HIDDEN_APPS.includes(id)) continue; // not in this release (src/release.ts)
    shell.registerApp(catalogApp(id));
  }
  // The store apps on this server that this person has added (asked in the background: the desktop does not wait).
  shell.installedApps = new Set(await readInstalled(shell.fs));
  if (account) {
    // An answer with no list of apps changes nothing (it is not "no apps here").
    new ServiceApi(account.api.base, 'apps').call<{ apps: StoreApp[] }>('here').then(r => { if (Array.isArray(r?.apps)) shell.setStoreApps(r.apps); }, () => undefined);
  }

  // Our own changes, and other tabs' changes, reach every open view.
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('tomlinos-changes') : null;
  shell.fs.onChange(paths => {
    shell.changes.emit(paths);
    channel?.postMessage(paths);
  });
  if (channel) {
    channel.onmessage = event => {
      if (!Array.isArray(event.data) || !event.data.every((p: unknown) => typeof p === 'string')) return;
      // This tab's remembered folders may be out of date now: read afresh rather than find out at the next save.
      shell.fs.forgetAll();
      shell.changes.emit(event.data);
      // The settings may have been saved there: the background and what Settings shows are taken up here too.
      if (event.data.some((p: string) => p.toLowerCase() === '/system')) void shell.takeUpSettings();
    };
  }

  await shell.fs.list('/');
  await shell.session.load();
  await shell.applyWallpaper();
  shell.applyTheme();

  const { startButton } = buildTaskbar(layers.taskbar, shell.windows, shell.menus, signal, layers.start, {
    canLock: () => shell.lock.canLock,
    lock: () => void shell.lock.show(true),
    signOut: shell.account ? () => void shell.signOutAsking() : null,
  });
  shell.applyLockHint();
  const start = new StartMenu(shell, layers.start, startButton);
  const tray = layers.taskbar.querySelector<HTMLElement>('.tray');
  if (tray) shell.notices = new NoticeCentre(tray, layers.start, signal);
  bindDesktopKeys(shell, signal, () => shell.notices?.toggle());
  startReminders(shell, signal);
  startPrinterMessages(shell, signal);
  // Once a day, the owner hears of a new TOMLIN OS in the notices (shell/updatecheck.ts).
  void dailyUpdateCheck(shell, signal);

  // The desktop's own icons: the Desktop folder plus five shortcuts that are not files (Panel, the control panel, is
  // here for everyone, so nobody has to find it in the Start menu; Assistant is the AI to ask; the printer is the game).
  let binFull = false;
  layers.desktop.setAttribute('data-drop-path', '/Desktop');
  const desktopView = createFolderView({
    shell,
    host: layers.desktop,
    signal,
    mode: 'desktop',
    label: 'Desktop',
    path: () => '/Desktop',
    onOpenFolder: path => void shell.openApp('explorer', path),
    virtual: [
      { key: 'v-files', name: 'My Files', icon: () => 'files', open: () => void shell.openApp('explorer', '/') },
      { key: 'v-panel', name: APPS.panel.title, icon: () => 'panel', open: () => void shell.openApp('panel') },
      ...(shell.hasApp('assistant') ? [{ key: 'v-assistant', name: APPS.assistant.title, icon: () => 'assistant' as const, open: () => void shell.openApp('assistant') }] : []),
      ...(shell.hasApp('printer') ? [{ key: 'v-printer', name: APPS.printer.title, icon: () => 'printer' as const, open: () => void shell.openApp('printer') }] : []),
      {
        key: 'v-trash',
        name: 'Recycle Bin',
        icon: () => (binFull ? 'trash-full' : 'trash'),
        open: () => void shell.openApp('trash'),
        dropBin: true,
        menu: () => [{ label: 'Empty Recycle Bin', disabled: !binFull, action: () => void shell.openApp('trash') }],
      },
    ],
  });
  const checkBin = async () => {
    const full = (await shell.bin.count().catch(() => 0)) > 0;
    if (full !== binFull) {
      binFull = full;
      await desktopView.refresh();
    }
  };
  shell.changes.on(paths => {
    if (paths.some(p => p === TRASH_DIR)) void checkBin();
  }, signal);
  await desktopView.refresh();
  await checkBin();

  // Housekeeping, as the person set it in Settings (the Recycle Bin's clearing, and old AI chats): at start-up, hourly,
  // and on coming back.
  const tidy = async () => {
    // Records a big delete could not clear at the time (the page closed, the server refused) are cleared now.
    void shell.fs.clearLeftovers().catch(() => undefined);
    // The rules as saved now, not as this page read them at start (another tab may have changed them). When they could
    // not be read, nothing is deleted this time: an old rule might delete what the person now wants kept.
    if (!(await shell.session.adoptClearingRules().catch(() => false))) return;
    void shell.applyBinPolicy();
    void clearOldThreads(shell.fs, shell.session.data.aiHistoryDays).catch(() => undefined);
  };
  void tidy();
  tidyAgain = () => void tidy();
  const housekeeping = window.setInterval(() => void tidy(), 3600000);
  signal.addEventListener('abort', () => clearInterval(housekeeping), { once: true });
  on(document, 'visibilitychange', () => {
    if (!document.hidden) void tidy();
  }, signal);

  // ---- Page-level behaviour --------------------------------------------------------------------------------

  // A file dropped anywhere else must not make the browser navigate away to it.
  for (const type of ['dragover', 'drop']) {
    on(window, type, (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    }, signal);
  }
  on(window, 'beforeunload', (event: BeforeUnloadEvent) => {
    void shell.session.flush();
    // Unsaved documents, or a setting chosen a moment ago that is not on the server yet (W19-P0-1): the browser asks
    // first. Icon places and window sizes never ask (Session.touch).
    if (shell.windows.hasUnsaved() || shell.session.unsavedChoice) {
      event.preventDefault();
      event.returnValue = '';
    }
  }, signal);
  on(document, 'visibilitychange', () => {
    if (document.hidden) void shell.session.flush();
  }, signal);
  // A failure nobody caught is shown once, in words. It never reloads the page or touches files.
  const surface = (error: unknown) => {
    if (!shell.dialogs.isOpen) void shell.report('Something went wrong', error);
  };
  on(window, 'error', (event: ErrorEvent) => {
    // The browser's note that a size watcher saw more changes in one frame than it could pass on (a viewer fitting a
    // page to its window) is not a failure: nothing went wrong and nothing was lost, so it is not shown.
    if (!event.error && /^ResizeObserver loop/.test(event.message)) return;
    surface(event.error ?? event.message);
  }, signal);
  on(window, 'unhandledrejection', (event: PromiseRejectionEvent) => surface(event.reason), signal);
  // The menu key and Escape close the Start menu and menus from anywhere, unless the Start menu used the Escape itself
  // (to close one of its All Programs columns).
  on(document, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && start.isOpen && !event.defaultPrevented) start.close();
  }, signal);
  on(layers.desktop, 'pointerdown', () => {
    if (start.isOpen) start.close(false);
  }, signal);

  shell.lock.start(signal);

  desktopView.focus();
  root.classList.add('ready');
  document.getElementById('boot')?.remove();
  return shell;
}
