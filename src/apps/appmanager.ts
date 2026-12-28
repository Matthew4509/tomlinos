// Application manager: the apps on this TOMLIN OS by kind (Games, Office, System) as a grid of icons, and Updates.
// Built-in apps open from here. Store apps (games and other add-ons, server/lib/appstore.php) come from the TOMLIN OS app
// store's signed list: the owner of this TOMLIN OS downloads one onto the server (or updates or deletes it), and then each
// person adds it to their own desktop with Install, or takes it off with Remove. Nobody gets a store app unasked.
// New versions of TOMLIN OS itself arrive as a System update, signed by TOMLIN OS and fetched by this TOMLIN OS's own server
// (server/lib/updater.php); only the owner installs one. Opened with "updates" it starts there.
import { askIdentity } from '../auth/identity.ts';
import { errorWords } from '../shell/dialogs.ts';
import { h, on } from '../core/dom.ts';
import { infoTip } from '../shell/infotip.ts';
import { formatSize } from '../core/format.ts';
import { ServiceApi } from '../net/service.ts';
import { AuthFailure, UNREADABLE } from '../net/fetchjson.ts';
import { pageVersion, servedVersion } from '../core/local.ts';
import { HIDDEN_APPS } from '../release.ts';
import { icon, isIconName, type IconName } from '../shell/icons.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { readReminder, setReminderOff } from '../shell/updatecheck.ts';
import { sayStoreAppsChanged, STORE_APPS_CHANNEL, type StoreApp } from './storeapp.ts';

type Kind = NonNullable<AppDef['shelf']>;

const KINDS: Array<{ id: Kind | 'updates'; label: string }> = [
  { id: 'games', label: 'Games' },
  { id: 'office', label: 'Office' },
  { id: 'system', label: 'System' },
  { id: 'updates', label: 'Updates' },
];


interface Check {
  current: string;
  owner: boolean;
  back: string | null;
  latest: { version: string; date: string; notes: string; bytes: number } | null;
  newer: boolean;
  error: string | null;
  missing?: string[];
  /** The VERSION file here does not hold a version: the words that say so (W23-P1-6). */
  unread?: string;
}

/** One app in the store's signed list (api/apps.php op=list). */
interface Listed extends StoreApp {
  date: string;
  notes: string;
  bytes: number;
}

interface Store {
  owner: boolean;
  here: StoreApp[];
  apps: Listed[];
  error: string | null;
}

/** An update check's answer as the shelf needs it, or null for one it cannot use (an empty body, {} or null). */
export function readableCheck(c: unknown): Check | null {
  const x = c as Partial<Check> | null;
  if (!x || typeof x !== 'object' || typeof x.current !== 'string' || !x.current) return null;
  if (x.latest != null && (typeof x.latest !== 'object' || typeof x.latest.version !== 'string')) return null;
  return x as Check;
}

/** The store's answer as the shelves need it, or null for one they cannot use (an empty body, no list of apps). */
export function readableStore(s: unknown): Store | null {
  const x = s as Partial<Store> | null;
  return x && typeof x === 'object' && Array.isArray(x.here) && Array.isArray(x.apps) ? (x as Store) : null;
}

/** The date and size of a release, as "2026-12-28 · 30 MB", leaving out what it does not have. */
export function releaseLine(date: string, bytes: number): string {
  return [date, bytes ? formatSize(bytes) : ''].filter(Boolean).join(' · ');
}

/**
 * A store change that got no answer, or one that could not be read: the server may have made it all the same (its
 * answer lost on the way back), so the words do not say "nothing was changed", and the list is read again.
 */
export function unheardChange(error: unknown): boolean {
  return error instanceof AuthFailure && (error.status === 0 || error.message === UNREADABLE);
}

export const CHANGE_UNHEARD = "The desktop's server could not be reached, or its answer was lost on the way, so this may have been done all the same. The list of apps was read again and shows what is on the server now.";

/** True when version a (1.2 or 1.2.3) is newer than b. */
const isNewer = (a: string, b: string): boolean => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

export const appManagerApp: AppDef = {
  ...APPS.appmanager,
  async launch(app, arg) {
    const { shell, signal } = app;
    app.root.classList.add('ast');
    const api = shell.account ? new ServiceApi(shell.account.api.base, 'update') : null;
    const appsApi = shell.account ? new ServiceApi(shell.account.api.base, 'apps') : null;
    const nav = h('nav', { class: 'ast-nav', 'aria-label': 'Kinds of app' });
    const panel = h('div', { class: 'ast-panel' });
    app.root.append(nav, panel);
    let showing: Kind | 'updates' = arg === 'updates' ? 'updates' : 'games';

    // The shelves are one Tab stop: the arrow keys (and Home, End) move along them, as in a classic strip.
    const buttons = KINDS.map(k => {
      const b = h('button', { type: 'button', class: 'ast-kind', tabindex: '-1' }, k.label);
      on(b, 'click', () => { showing = k.id; paint(); }, signal);
      return { k, b };
    });
    nav.append(...buttons.map(x => x.b));
    on(nav, 'keydown', (event: KeyboardEvent) => {
      const at = buttons.findIndex(x => x.b === document.activeElement);
      if (at < 0) return;
      const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      const next = buttons[(to + buttons.length) % buttons.length];
      for (const x of buttons) x.b.tabIndex = x === next ? 0 : -1;
      next.b.focus();
    }, signal);

    // The store: asked when this opens, again by "Search for more apps", and its answer kept after every change.
    let store: Store | null = null;
    let storeNote = appsApi ? 'Looking in the app store...' : 'The app store needs this TOMLIN OS to run on its server.';
    async function readStore(quiet = false): Promise<void> {
      if (!appsApi) return;
      if (!quiet) {
        storeNote = 'Looking in the app store...';
        paintStore();
      }
      try {
        // An answer with no list of apps is said plainly, not taken as one (it would fail as a fault in the desktop).
        const read = readableStore(await appsApi.call<Store>('list', { signal }));
        if (read) {
          store = read;
          shell.setStoreApps(read.here);
          storeNote = read.error ?? '';
        } else storeNote = UNREADABLE;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
        storeNote = errorWords(error, 'The app store could not be read.');
      }
      if (!signal.aborted) paintStore();
    }
    // An app downloaded or deleted in another tab (or while this window was out of sight) is shown here too, rather
    // than offering Install or Delete for an app that is no longer there.
    if ('BroadcastChannel' in window) {
      const channel = new BroadcastChannel(STORE_APPS_CHANNEL);
      channel.onmessage = () => void readStore(true);
      signal.addEventListener('abort', () => channel.close(), { once: true });
    }
    on(document, 'visibilitychange', () => { if (document.visibilityState === 'visible' && showing !== 'updates') void readStore(true); }, signal);

    /** Where the keyboard goes when the shelf is drawn again: the tile it was on (or the one just changed), or the search button. */
    let focusAfter: { app?: string; more?: boolean } | null = null;

    /**
     * The owner downloads, updates or deletes a store app on this server. The server asks for the owner's own password
     * first (as it does for adding a person): code put on the server, or an app taken from everyone, is not something
     * a passer-by at an unlocked desktop may do.
     */
    async function serverChange(op: 'download' | 'delete', a: StoreApp, button: HTMLButtonElement): Promise<void> {
      if (!appsApi) return;
      const who = await askIdentity(shell, op === 'delete'
        ? { title: `Delete ${a.title} from this server?`, text: `Nobody on this TOMLIN OS will have ${a.title} until it is downloaded again. Files people made with it stay in their own files.`, ok: 'Delete from server', danger: true, signal }
        : { title: `Download ${a.title} to this server?`, text: `${a.title} is put on this server for everyone here to install. Only apps signed by TOMLIN OS can be downloaded, and each runs shut off from people's files.`, ok: 'Download', signal });
      if (!who) return;
      button.disabled = true;
      const was = button.textContent;
      button.textContent = op === 'delete' ? 'Deleting...' : 'Downloading...';
      try {
        const r = await appsApi.call<{ apps: StoreApp[] }>(op, { body: { id: a.id, password: who.password, code: who.code } });
        if (!Array.isArray(r?.apps)) throw new AuthFailure(200, UNREADABLE, {});
        shell.setStoreApps(r.apps);
        sayStoreAppsChanged();
        if (store) store.here = r.apps;
        shell.toast(op === 'delete' ? `${a.title} is deleted from this server.` : `${a.title} is on this server: press Install to add it to your desktop.`);
        focusAfter = { app: a.id };
        paintStore();
      } catch (error) {
        button.disabled = false;
        button.textContent = was;
        if ((error as Error).name === 'AbortError') return;
        // Read again whatever the refusal, so the tiles show what is on the server now, not what this window thought.
        focusAfter = { app: a.id };
        void readStore(true);
        void shell.report(op === 'delete' ? `${a.title} could not be deleted` : `${a.title} could not be downloaded`, unheardChange(error) ? new AuthFailure(0, CHANGE_UNHEARD, {}) : error);
      }
    }

    function builtInTile(a: { id: string; title: string; icon: string; preview?: string }): HTMLElement {
      // Built but not ready (switched off on purpose): shown greyed with the reason, as the Start menu shows it.
      if (shell.previewLocked(a as AppDef)) {
        const b = h('button', { type: 'button', class: 'ast-app', 'aria-disabled': 'true', title: a.preview! }, icon(a.icon as IconName, 48), h('span', {}, a.title));
        return h('div', { class: 'ast-tile ast-preview', role: 'listitem', 'data-app': a.id }, b, h('span', { class: 'hint ast-later' }, a.preview!));
      }
      const b = h('button', { type: 'button', class: 'ast-app' }, icon(a.icon as IconName, 48), h('span', {}, a.title));
      on(b, 'click', () => void shell.openApp(a.id), signal);
      return h('div', { class: 'ast-tile', role: 'listitem', 'data-app': a.id }, b);
    }

    function storeTile(listed: Listed | undefined, here: StoreApp | undefined): HTMLElement {
      const a = (here ?? listed)!;
      const mine = !!here && shell.installedApps.has(a.id);
      const b = h('button', { type: 'button', class: 'ast-app', disabled: !mine }, icon(isIconName(a.icon) ? a.icon : 'app', 48), h('span', {}, a.title));
      on(b, 'click', () => void shell.openApp(a.id), signal);
      const version = listed ? `${listed.version}${listed.bytes ? ` · ${formatSize(listed.bytes)}` : ''}` : (here?.version ?? '');
      const parts: HTMLElement[] = [b, h('span', { class: 'hint ast-later' }, version)];
      if (listed?.notes) parts.push(h('span', { class: 'hint ast-later', title: listed.notes }, listed.notes.length > 60 ? `${listed.notes.slice(0, 57)}...` : listed.notes));
      if (here) {
        // On this server: each person adds it to their own desktop, or takes it off again.
        const toggle = h('button', { type: 'button', class: `btn ast-install${mine ? '' : ' primary'}` }, mine ? 'Remove' : 'Install');
        on(toggle, 'click', () => {
          toggle.disabled = true;
          shell.setInstalled(a.id, !mine).then(
            () => {
              shell.toast(mine ? `${a.title} is removed from your desktop.` : `${a.title} is installed: open it here or from the Start menu.`);
              focusAfter = { app: a.id };
              paint();
            },
            error => {
              toggle.disabled = false;
              void shell.report(mine ? `${a.title} could not be removed` : `${a.title} could not be installed`, error);
            },
          );
        }, signal);
        parts.push(toggle);
      }
      if (store?.owner) {
        if (listed && (!here || isNewer(listed.version, here.version))) {
          const get = h('button', { type: 'button', class: `btn ast-install${here ? '' : ' primary'}` }, here ? `Update to ${listed.version}` : 'Download to this server');
          on(get, 'click', () => void serverChange('download', listed, get), signal);
          parts.push(get);
        }
        if (here) {
          const del = h('button', { type: 'button', class: 'btn ast-install' }, 'Delete from server');
          on(del, 'click', () => void serverChange('delete', here, del), signal);
          parts.push(del);
        }
      } else if (!here) {
        parts.push(h('span', { class: 'hint ast-later' }, 'Not on this server yet: the owner can download it.'));
      } else if (listed && isNewer(listed.version, here.version)) {
        parts.push(h('span', { class: 'hint ast-later' }, `Version ${listed.version} is out: the owner can update it.`));
      }
      return h('div', { class: 'ast-tile', role: 'listitem', 'data-app': a.id }, ...parts);
    }

    /** What the keyboard is on in the panel now, to be found again once it is drawn afresh. */
    function focusNow(): { app?: string; more?: boolean } | null {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || !panel.contains(el)) return null;
      if (el.classList.contains('ast-more')) return { more: true };
      const app = el.closest<HTMLElement>('[data-app]')?.dataset.app;
      return app ? { app } : null;
    }
    /** Puts the keyboard back on that tile (its first button that can be pressed) or on the search button. */
    function focusAgain(where: { app?: string; more?: boolean } | null): void {
      if (!where) return;
      const tile = where.app ? [...panel.querySelectorAll<HTMLElement>('[data-app]')].find(t => t.dataset.app === where.app) : null;
      const target = tile ? [...tile.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.disabled && b.classList.contains('ast-install')) ?? tile.querySelector<HTMLButtonElement>('button:not([disabled])')
        : panel.querySelector<HTMLButtonElement>('.ast-more');
      target?.focus({ preventScroll: false });
    }

    /** The Updates shelf's part for the store's apps, while that shelf shows: drawn again alone when the store answers. */
    let storeBox: HTMLElement | null = null;

    /** The store apps on this server that have a newer version in the store, as tiles (the owner's has "Update to x"). */
    function drawStoreUpdates(box: HTMLElement): void {
      const listed = new Map((store?.apps ?? []).map(a => [a.id, a]));
      const behind = (store?.here ?? []).filter(a => !(a.id in APPS) && listed.has(a.id) && isNewer(listed.get(a.id)!.version, a.version));
      box.replaceChildren(
        ...(behind.length
          ? [h('h3', {}, 'Apps from the app store'), h('div', { class: 'ast-grid', role: 'list' }, ...behind.map(a => storeTile(listed.get(a.id), a)))]
          : store ? [h('p', { class: 'hint' }, 'The apps from the app store on this server are up to date.')] : []),
        ...(storeNote ? [h('p', { class: 'hint', role: 'status' }, storeNote)] : []),
      );
    }

    /** After the store answered or changed: its part of the Updates shelf, or the whole shelf of a kind. */
    function paintStore(): void {
      if (showing === 'updates' && storeBox?.isConnected) {
        const where = focusAfter ?? focusNow();
        focusAfter = null;
        drawStoreUpdates(storeBox);
        focusAgain(where);
      } else paint();
    }

    /** Counts the times the panel is drawn: an update check that answers after it was drawn again (another shelf, or this one afresh) is dropped. */
    let painted = 0;

    function paint(): void {
      const mine = ++painted;
      const where = focusAfter ?? focusNow();
      focusAfter = null;
      for (const { k, b } of buttons) {
        b.setAttribute('aria-current', String(k.id === showing));
        if (!nav.contains(document.activeElement)) b.tabIndex = k.id === showing ? 0 : -1;
      }
      if (showing === 'updates') { void paintUpdates(mine, where); return; }
      const builtIn = Object.values(APPS).filter(a => 'start' in a && a.start && !HIDDEN_APPS.includes(a.id) && a.shelf === showing);
      const listed = new Map((store?.apps ?? []).map(a => [a.id, a]));
      const here = new Map((store?.here ?? [...shell.storeApps.values()]).map(a => [a.id, a]));
      const ids = [...new Set([...listed.keys(), ...here.keys()])].filter(id => !(id in APPS) && (here.get(id) ?? listed.get(id))!.kind === showing);
      const more = h('button', { type: 'button', class: 'btn ast-more' }, 'Search for more apps');
      on(more, 'click', () => { focusAfter = { more: true }; void readStore(); }, signal);
      const tiles = [...builtIn.map(builtInTile), ...ids.map(id => storeTile(listed.get(id), here.get(id)))];
      panel.replaceChildren(
        h('div', { class: 'ast-grid', role: 'list' }, ...tiles),
        ...(tiles.length ? [] : [h('p', { class: 'hint' }, 'None on this shelf yet.')]),
        ...(storeNote ? [h('p', { class: 'hint', role: 'status' }, storeNote)] : []),
        h('p', { class: 'hint' }, 'Games and other add-ons come from the TOMLIN OS app store. ', infoTip('the app store', 'Only apps signed by TOMLIN OS can be downloaded, and each runs shut off from your files.')),
        more,
      );
      focusAgain(where);
    }

    /**
     * An Install or Go back under way: its note stays on the Updates shelf however often the shelf is drawn again, the
     * refusal is written there, and Install and Go back stay off until it ends.
     */
    let acting: HTMLElement | null = null;
    let actButtons: HTMLButtonElement[] = [];

    async function paintUpdates(mine: number, where: { app?: string; more?: boolean } | null): Promise<void> {
      const status = h('p', { class: 'hint', role: 'status' }, 'Checking for updates...');
      const again = h('button', { type: 'button', class: 'btn ast-more ast-again' }, 'Search for more apps and updates');
      // Both again: the System update, and the store's list (whose answer redraws only its own part of this shelf).
      on(again, 'click', () => { focusAfter = { more: true }; paint(); void readStore(true); }, signal);
      const box = h('div', { class: 'ast-store-updates' });
      storeBox = box;
      drawStoreUpdates(box);
      panel.replaceChildren(h('h2', { class: 'set-h' }, 'Updates'), status, ...(acting ? [acting] : []), box);
      // The keyboard waits on the shelf strip meanwhile, not on the page.
      if (where && !panel.contains(document.activeElement)) buttons.find(x => x.k.id === 'updates')?.b.focus();
      if (!api) { status.textContent = 'Updates need this TOMLIN OS to run on its server.'; return; }
      let answer: Check | null;
      let own = '';
      let served = '';
      try {
        // With the version this tab runs, and the one a reload would bring (version.json as served now).
        let checked: unknown;
        [checked, own, served] = await Promise.all([api.call<Check>('check', { signal }), pageVersion(), servedVersion()]);
        answer = readableCheck(checked);
      } catch (error) {
        if (mine !== painted) return;
        status.textContent = errorWords(error, 'The update check failed.');
        panel.append(again);
        focusAgain(where);
        return;
      }
      // Drawn again meanwhile (another shelf, or this one afresh): this answer is not added to it.
      if (mine !== painted) return;
      if (!answer) {
        status.textContent = UNREADABLE;
        panel.append(again);
        focusAgain(where);
        return;
      }
      const c = answer;
      actButtons = [];
      // This tab may still run the page from before an update made in another tab or on another device: it says so,
      // with Reload (which asks first about unsaved work, as any reload does), and never "Up to date".
      const stale = !!own && !!served && own !== served;
      const unread = typeof c.unread === 'string' ? c.unread : '';
      const rows: Array<HTMLElement | null> = [h('p', {}, unread || `This TOMLIN OS is version ${c.current}.`)];
      // The owner's daily reminder of a new version (shell/updatecheck.ts): on unless "Don't remind me" was ticked.
      if (c.owner) {
        const remind = h('input', { type: 'checkbox' });
        rows.push(h('label', { class: 'check-row ast-remind' }, remind, ' Remind me once a day, when I sign in, if a new version is out'));
        void readReminder(shell.fs).then(r => (remind.checked = !r.off), () => (remind.checked = true));
        on(remind, 'change', () => void setReminderOff(shell.fs, !remind.checked).catch(error => shell.report('Could not keep your choice', error)), signal);
      }
      if (stale) {
        const reload = h('button', { type: 'button', class: 'btn primary ast-reload' }, 'Reload');
        on(reload, 'click', () => location.reload(), signal);
        rows.push(h('p', { class: 'ast-stale' }, `This tab is still running TOMLIN OS ${own}. Reload to use ${served}.`), reload);
      }
      if (c.error) status.textContent = c.error;
      else if (stale) status.textContent = c.newer ? '' : `The server is up to date (the newest is ${c.latest?.version ?? c.current}), but this tab is not.`;
      else if (!c.newer) status.textContent = `Up to date. The newest is ${c.latest?.version ?? c.current}.`;
      else status.textContent = '';
      if (c.newer && c.latest) {
        const l = c.latest;
        rows.push(
          h('div', { class: 'ast-update' },
            h('strong', {}, `TOMLIN OS ${l.version} is available`),
            h('span', { class: 'hint' }, releaseLine(l.date, l.bytes)),
            h('h3', {}, "What's new"),
            h('p', { class: 'ast-notes' }, l.notes)),
        );
        if (unread) rows.push(h('p', { class: 'hint ast-unread' }, `Installing puts ${l.version} on, and writes its version down again.`));
        if (c.owner) {
          if (c.missing?.length) rows.push(h('p', { class: 'hint' }, `${c.missing.join(' ')} Until then, update by unzipping the new version in cPanel.`));
          const install = h('button', { type: 'button', class: 'btn primary ast-act' }, `Install ${l.version}`);
          on(install, 'click', () => void act('install', install, `Installing ${l.version}... keep this window open.`, l.version), signal);
          actButtons.push(install);
          rows.push(install);
        } else {
          rows.push(h('p', { class: 'hint' }, 'The owner of this TOMLIN OS installs updates.'));
        }
      }
      if (c.owner && c.back) {
        const back = h('button', { type: 'button', class: 'btn ast-act' }, `Go back to ${c.back}`);
        on(back, 'click', () => void act('rollback', back, `Putting ${c.back} back...`), signal);
        actButtons.push(back);
        rows.push(h('p', { class: 'hint' }, 'The version from before the last update is kept, in case the new one misbehaves.'), back);
      }
      for (const b of actButtons) b.disabled = !!acting;
      box.before(...rows.filter((r): r is HTMLElement => !!r), ...(acting ? [acting] : []));
      panel.append(again);
      focusAgain(where);
    }

    /** Install or Go back: the owner's own password first (the server asks for it), as for the store apps above. */
    async function act(op: 'install' | 'rollback', button: HTMLButtonElement, words: string, version?: string): Promise<void> {
      if (!api) return;
      const who = await askIdentity(shell, op === 'install'
        ? { title: 'Install this update?', text: 'The new version replaces this TOMLIN OS\'s own files; everyone\'s files and settings are kept, and the version from before is kept to go back to.', ok: 'Install', signal }
        : { title: 'Go back to the earlier version?', text: 'The files from before the last update are put back. Everyone\'s files and settings are kept.', ok: 'Go back', signal });
      if (!who || acting) return;
      const note = h('p', { class: 'hint', role: 'status' }, words);
      acting = note;
      for (const b of actButtons) b.disabled = true;
      button.after(note);
      try {
        // The version shown goes along: the server installs that one only, never a newer one published meanwhile.
        const r = await api.call<{ version: string }>(op, { body: { password: who.password, code: who.code, ...(version ? { version } : {}) } });
        note.textContent = op === 'rollback'
          ? `The earlier version, TOMLIN OS ${r.version}, is back. Restarting the desktop to use it...`
          : `TOMLIN OS ${r.version} is installed. Restarting the desktop to use it...`;
        setTimeout(() => location.reload(), 1500);
      } catch (error) {
        // Written into the note wherever the shelf shows it now (it may have been drawn again meanwhile).
        note.textContent = errorWords(error, 'It did not work. Nothing was changed.');
        acting = null;
        for (const b of actButtons) b.disabled = false;
      }
    }

    paint();
    void readStore();
  },
};
