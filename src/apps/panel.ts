// Panel: one window laid out like a control panel, holding several apps: an interface for multiple apps, loaded as
// one. A bar across the top (name, the open section, the clock top right), a rail of sections down the left with a
// few facts and the Terminal button at its foot, and the open app filling the rest. It keeps its own navy and grey
// whatever the desktop theme; on a phone the rail stacks on top.
//
// Each section runs the real app (Mail, Chat, Terminal...) inside the panel instead of in a window of its own: the app
// is given a handle whose root is the section's area. A section is opened the first time it is chosen and kept while
// the panel is open, so moving between sections loses nothing (a half-written message, a Terminal's history). Closing
// the panel closes them all, asking first if any has unsaved work.
import { h, on } from '../core/dom.ts';
import { readLocalJson } from '../core/local.ts';
import { addDays, dateKey, dayLabel, eventsShownOn, occursOn, parseIcs, timeLabel, type CalEvent } from '../core/ical.ts';
import { CALENDAR_PATH } from './calendar-words.ts';
import { otherCalendars, SETTINGS_PATH as CALENDAR_SETTINGS, SUBSCRIPTIONS_FOLDER } from './calendar-sources.ts';
import { decodeText, MAX_RECORD_FILE } from '../shell/recordfile.ts';
import type { Entry } from '../fs/fs.ts';
import { icon, type IconName } from '../shell/icons.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { ChatSession } from './chat/session.ts';
import { joinPath } from '../fs/names.ts';
import { dayName, listPads, padLabel, PAD_FOLDER, readPad, savePadFile } from './panel/scratchpad.ts';
import { newestFirst, savedWhen } from './panel/saved-time.ts';
import { mayCloseHosted, type HostedAnswer } from './panel/close-hosted.ts';
import { endsIn, latestRun, standing } from './panel/today.ts';
import { saveOver } from '../shell/savefile.ts';
import { andList, clockTime as hoursMinutes, nextFor, parseProjects, PROJECTS_PATH, shortTitle, sortProjects, startOn, type Project } from './projects/data.ts';

interface Section {
  id: string;
  label: string;
  icon: IconName;
  /** The app it runs; none for the Overview, which is the panel's own. */
  app?: string;
  /** Handed to the app as it opens ("panel": Mail takes the ticket layout). */
  arg?: string;
  /** false: kept (other parts of the Panel open it) but not listed on the rail. Delete the flag to list it again. */
  rail?: false;
}

/** The rail, in order. The Overview first, then the apps (the day's work first, settings last). */
// Off the rail, as they would only repeat what is already on screen: Calendar opens from the Today tile, Terminal
// from the rail's foot, the chat lives on the Overview, and a scratch pad opens full in Light Code. To bring one
// back, delete its `rail: false`.
export const SECTIONS: Section[] = [
  { id: 'overview', label: 'OVERVIEW', icon: 'panel' },
  { id: 'mail', label: 'MAIL', icon: 'mail', app: 'mail', arg: 'panel' },
  { id: 'chat', label: 'CHAT', icon: 'chat', app: 'chat', rail: false },
  // Chat › Agents, where an AI is connected: the built-in models on this device, or Claude with the person's key. Named
  // for what it is for, not after one model (the rail said QWEN 3.5 0.8B, which read as if that were the only choice).
  { id: 'assistant', label: 'CONNECT AI MODELS', icon: 'assistant', app: 'chat', arg: 'agents' },
  { id: 'files', label: 'FILES', icon: 'files', app: 'explorer' },
  { id: 'calendar', label: 'CALENDAR', icon: 'calendar', app: 'calendar', rail: false },
  { id: 'contacts', label: 'CONTACTS', icon: 'contacts', app: 'contacts' },
  { id: 'notes', label: 'NOTEPAD PRO', icon: 'code', app: 'notepadpro', rail: false },
  { id: 'terminal', label: 'TERMINAL', icon: 'terminal', app: 'terminal', rail: false },
  { id: 'settings', label: 'SETTINGS', icon: 'gear', app: 'settings' },
  { id: 'account', label: 'MY ACCOUNT', icon: 'user', app: 'account' },
];

/** How many days the Overview's "Today & upcoming" looks ahead (today included). */
const UPCOMING_DAYS = 14;
/** How far ahead a calendar event shows in the strip across the top ("starting soon"). */
const SOON_MIN = 15;
/** Folders the Overview's Recent files looks in (their top level only: quick, and where people keep things). */
const RECENT_FOLDERS = ['/Desktop', '/Documents', '/Pictures', '/Music', '/Videos'];

/** One line of the Overview's day list: the event as it shows that day, and where it stands at the time given. */
export interface DayRow {
  event: CalEvent;
  to: number | null;
  live: boolean;
  done: boolean;
}

/** The events on `day` for the Overview's list, with where each stands at `now`: those that start that day, and those
 *  that began on an earlier day and run into it (a trip, a course over several days). One of those is on now until
 *  it ends; it has no "in N min", as it has already started. */
export function dayRows(events: CalEvent[], day: string, now: Date): DayRow[] {
  return eventsShownOn(events, day).map(event => {
    if (!event.start || occursOn(event.of ?? event, day)) return { event, ...standing(event, day, now) };
    const left = endsIn(event, day, now);
    return { event, to: null, live: left > 0, done: left <= 0 };
  });
}

function clockParts(now: Date): [string, string] {
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const off = -now.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const hours = Math.floor(Math.abs(off) / 60);
  const mins = Math.abs(off) % 60;
  return [time, `UTC${sign}${hours}${mins ? `:${String(mins).padStart(2, '0')}` : ''}`];
}

function since(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m} min`;
  const hrs = Math.floor(m / 60);
  return hrs < 24 ? `${hrs} h ${m % 60} min` : `${Math.floor(hrs / 24)} d ${hrs % 24} h`;
}

export const panelApp: AppDef = {
  ...APPS.panel,
  async launch(app) {
    const { shell, signal } = app;
    app.root.classList.add('panel-app');
    const opened = Date.now();

    // Open filling the screen, as a control panel does (the person can still restore it to a window).
    const win = shell.windows.list().find(w => w.id === app.id);
    if (win && win.state === 'normal') shell.windows.toggleMax(win);

    const [time, zone] = clockParts(new Date());
    const clockTime = h('span', {}, time);
    const clockZone = h('small', {}, zone);
    const brand = h('button', { type: 'button', class: 'panel-brand', title: 'Overview' }, icon('logo', 18), 'TOMLIN OS', h('small', {}, 'Panel'));
    const barTitle = h('span', { class: 'panel-bar-title' });
    // Lock and Sign out, at the top where they are quick to find.
    const lockBtn = h('button', { type: 'button', class: 'panel-quick', title: 'Lock the screen (Alt+L)', hidden: !shell.lock.canLock }, icon('lock', 14), 'Lock screen');
    const outBtn = h('button', { type: 'button', class: 'panel-quick', title: 'Sign out and show the book (Alt+Shift+L)', hidden: !shell.account }, 'Sign out');
    on(lockBtn, 'click', () => void shell.lock.show(true), signal);
    on(outBtn, 'click', () => void shell.signOutAsking(), signal);
    const bar = h('header', { class: 'panel-bar' }, brand, barTitle, lockBtn, outBtn, h('span', { class: 'panel-clock' }, clockTime, clockZone));

    const nav = h('nav', { class: 'panel-nav', role: 'tablist', 'aria-label': 'Panel sections', 'aria-orientation': 'vertical' });
    const navButtons = new Map<string, { button: HTMLButtonElement; count: HTMLElement }>();
    for (const s of SECTIONS) {
      if (s.rail === false) continue;
      const count = h('span', { class: 'panel-count', hidden: true });
      const button = h('button', { type: 'button', class: 'panel-nav-item', role: 'tab', 'aria-selected': 'false' }, icon(s.icon, 16), h('span', {}, s.label), count);
      on(button, 'click', () => void show(s.id), signal);
      navButtons.set(s.id, { button, count });
      nav.append(button);
    }
    // A tab list: the arrow keys (and Home, End) move between the sections; Enter or Space opens the one focused. Tab
    // goes to the open section's entry only, then on out of the rail.
    on(nav, 'keydown', (e: KeyboardEvent) => {
      const items = [...navButtons.values()].map(x => x.button);
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0) return;
      const to = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? (at + 1) % items.length
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? (at - 1 + items.length) % items.length
          : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      items[to].focus();
    }, signal);

    const user = shell.account?.user() ?? null;
    const upValue = h('span', {}, since(0));
    const terminalBtn = h('button', { type: 'button', class: 'panel-terminal' }, icon('terminal', 16), 'Open Terminal');
    on(terminalBtn, 'click', () => void show('terminal'), signal);
    const specs = h('dl', { class: 'panel-specs' },
      h('dt', {}, 'User'), h('dd', {}, user ? user.display : 'This browser'),
      h('dt', {}, 'Files'), h('dd', {}, !user ? 'Kept in this browser' : user.vault === 'on' ? 'Encrypted' : 'Not encrypted'),
      h('dt', {}, 'Store'), h('dd', {}, shell.storeLabel),
      h('dt', {}, 'Open for'), h('dd', {}, upValue));
    const version = h('p', { class: 'panel-version' }, 'TOMLIN OS');
    const side = h('aside', { class: 'panel-side', 'aria-label': 'Panel' }, nav, h('div', { class: 'panel-foot' }, specs, terminalBtn, version));

    // The strip's parts are made once and changed in place: rebuilt every minute, a focused button was lost to the page,
    // and the whole strip was announced again. Only the event line is an alert, so it is read out when the event changes.
    const criticalTag = h('b', { class: 'panel-critical-tag' });
    const criticalMain = h('span', { class: 'panel-critical-main', role: 'alert' });
    const criticalOpen = h('button', { type: 'button', class: 'panel-btn' }, 'Open');
    const criticalDismiss = h('button', { type: 'button', class: 'panel-btn' }, 'Dismiss');
    const critical = h('div', { class: 'panel-critical', hidden: true }, criticalTag, criticalMain, criticalOpen, criticalDismiss);
    const overview = h('div', { class: 'panel-overview' });
    const main = h('div', { class: 'panel-main' }, critical, overview);
    app.root.append(h('div', { class: 'panel' }, bar, h('div', { class: 'panel-body' }, side, main)));

    // ---- The sections that run an app ----------------------------------------------------------------------------
    interface Hosted {
      area: HTMLElement;
      abort: AbortController;
      title: string;
      dirty: boolean;
      guard: (() => boolean | Promise<boolean>) | null;
      save: (() => Promise<boolean>) | null;
      prepare: (() => void) | null;
    }
    const hosted = new Map<string, Hosted>();
    let padDirty = false;
    const updateDirty = () => app.setDirty(padDirty || [...hosted.values()].some(x => x.dirty));
    let current = '';
    let hostCount = 0;

    /** Runs an app inside `area`, as if `area` were its window. */
    function host(appId: string, area: HTMLElement, onTitle: (t: string) => void, onClose: () => void, arg?: string): Hosted {
      const abort = new AbortController();
      signal.addEventListener('abort', () => abort.abort(), { once: true, signal: abort.signal });
      const entry: Hosted = { area, abort, title: APPS[appId as keyof typeof APPS]?.title ?? appId, dirty: false, guard: null, save: null, prepare: null };
      const handle: AppHandle = {
        id: `${app.id}-in-${++hostCount}`,
        root: area,
        signal: abort.signal,
        shell,
        setTitle: t => {
          entry.title = t;
          onTitle(t);
        },
        setIcon: () => undefined,
        setWidth: () => undefined,
        close: onClose,
        setDirty: dirty => {
          entry.dirty = dirty;
          updateDirty();
        },
        onClose: guard => {
          entry.guard = guard;
        },
        // The app's own save and its last step before closing, so closing the section can offer Save as a window does.
        onSave: save => {
          entry.save = save;
        },
        onClosing: prepare => {
          entry.prepare = prepare;
        },
        onReopen: () => undefined,
      };
      // Mail in the ticket shape writes in place, beside the open message: Delete pressed on one of the writing area's
      // buttons (Discard, Send) is not Mail's Delete, which would remove the open message. Typing keeps its Delete.
      if (appId === 'mail') {
        area.addEventListener('keydown', (e: KeyboardEvent) => {
          const t = e.target;
          if (e.key !== 'Delete' || !(t instanceof Element) || !t.closest('.mail-compose')) return;
          if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable)) return;
          e.stopPropagation();
        }, { capture: true, signal: abort.signal });
      }
      const def = shell.apps().find(a => a.id === appId);
      if (!def) area.append(h('p', { class: 'app-message' }, 'That app is not installed on this desktop.'));
      else {
        Promise.resolve(def.launch(handle, arg)).catch(error => {
          area.replaceChildren(h('p', { class: 'app-message' }, `${entry.title} could not open.`));
          void shell.report(`Could not open ${entry.title}`, error);
        });
      }
      return entry;
    }

    // Asked before a section's app closes with unsaved work, in the words the shell uses for a window.
    const askHosted = async (title: string, canSave: boolean, panelCloses: boolean): Promise<HostedAnswer> => {
      const where = panelCloses ? `“${title}” in the Panel` : `“${title}”`;
      const lost = panelCloses ? 'If you close the Panel they will be lost.' : 'If you close it they will be lost.';
      if (!canSave) return (await shell.dialogs.confirm({ title: 'Close without saving?', text: `${where} has changes that are not saved. ${lost}`, ok: 'Close without saving', danger: true, cancel: 'Keep it open' })) ? 'discard' : 'keep';
      return shell.dialogs.ask<HostedAnswer>({
        title: 'Save your changes?',
        text: `${where} has changes that are not saved. Save them before it closes, or close it and they are lost.`,
        buttons: [
          { label: 'Save', value: 'save', primary: true },
          { label: 'Close without saving', value: 'discard', danger: true },
          { label: 'Keep it open', value: 'keep' },
        ],
        cancel: 'keep',
      });
    };

    async function closeSection(id: string): Promise<boolean> {
      const entry = hosted.get(id);
      if (!entry) return true;
      if (!(await mayCloseHosted(entry, (title, canSave) => askHosted(title, canSave, false)))) return false;
      // Closed some other way while the question was open.
      if (hosted.get(id) !== entry) return true;
      entry.abort.abort();
      entry.area.remove();
      hosted.delete(id);
      updateDirty();
      return true;
    }

    function show(id: string): void {
      const section = SECTIONS.find(s => s.id === id) ?? SECTIONS[0];
      current = section.id;
      // A section off the rail (Terminal, Calendar...) leaves the rail's Tab stop on the Overview.
      const tabStop = navButtons.has(section.id) ? section.id : 'overview';
      for (const [sid, { button }] of navButtons) {
        button.setAttribute('aria-selected', String(sid === section.id));
        button.tabIndex = sid === tabStop ? 0 : -1;
      }
      overview.hidden = section.id !== 'overview';
      for (const [sid, entry] of hosted) entry.area.hidden = sid !== section.id;
      if (section.app && !hosted.has(section.id)) {
        const area = h('div', { class: 'win-body panel-host' });
        main.append(area);
        hosted.set(section.id, host(section.app, area, t => current === section.id && (barTitle.textContent = t), () => {
          void closeSection(section.id).then(done => done && show('overview'));
        }, section.arg));
      }
      barTitle.textContent = section.id === 'overview' ? 'Overview' : hosted.get(section.id)?.title ?? section.label;
      if (section.id === 'overview') void refreshOverview();
    }

    on(brand, 'click', () => show('overview'), signal);

    // Unsaved work in any section: ask before the panel closes (the shell asks the same for an ordinary window).
    app.onClose(async () => {
      if (padDirty && !(await shell.dialogs.confirm({ title: 'Close without saving?', text: 'The scratch pad has notes that are not saved. If you close the Panel they will be lost.', ok: 'Close without saving', danger: true, cancel: 'Keep it open' }))) return false;
      for (const [id, entry] of hosted) {
        if (!entry.dirty) continue;
        show(id);
        if (!(await mayCloseHosted(entry, (title, canSave) => askHosted(title, canSave, true)))) return false;
      }
      // A chat message typed but not sent (the Overview's chat, or a chat section): Chat keeps no draft of its own.
      const unsent = [...app.root.querySelectorAll<HTMLTextAreaElement>('textarea.chat-box')].find(box => box.value.trim());
      if (unsent) {
        const inSection = [...hosted].find(([, entry]) => entry.area.contains(unsent));
        show(inSection ? inSection[0] : 'overview');
        if (!(await shell.dialogs.confirm({ title: 'Close without sending?', text: 'A chat message is typed but not sent. If you close the Panel it will be lost.', ok: 'Close without sending', danger: true, cancel: 'Keep it open' }))) {
          unsent.focus();
          return false;
        }
      }
      return true;
    });

    // ---- The Overview ---------------------------------------------------------------------------------------------
    const todayList = h('div', { class: 'panel-rows panel-scroll' });
    const focusList = h('div', { class: 'panel-rows panel-focus' });
    const recentList = h('div', { class: 'panel-rows' });
    const chatArea = h('div', { class: 'win-body panel-host panel-chat' });
    const tile = (title: string, body: HTMLElement, ...actions: Array<[string, () => void] | HTMLElement>): HTMLElement => {
      const head = h('header', {}, h('h3', {}, title));
      actions.forEach((a, i) => {
        if (a instanceof HTMLElement) return void head.append(a);
        const b = h('button', { type: 'button', class: 'panel-see' + (i ? ' next' : '') }, a[0]);
        on(b, 'click', a[1], signal);
        head.append(b);
      });
      return h('section', { class: 'panel-tile' }, head, body);
    };

    // The scratch pad: the note on the left half, the saved pads' names on the right.
    const padName = h('input', { type: 'text', class: 'pad-name', 'aria-label': 'Scratch pad name', spellcheck: false, maxlength: 80 });
    const padText = h('textarea', { class: 'pad-text', 'aria-label': 'Scratch pad', placeholder: 'Scratch notes here. Ctrl+S saves.' });
    const padState = h('span', { class: 'pad-state', role: 'status' });
    const padList = h('div', { class: 'pad-list', role: 'listbox', 'aria-label': 'Saved scratch pads' });
    const padBody = h('div', { class: 'scratch-pad' }, h('div', { class: 'pad-edit' }, h('div', { class: 'pad-top' }, padName, padState), padText), padList);

    // My Projects' starred projects and what is next for each; shown once there is a project at all.
    const focusTile = tile('Focus', focusList, ['My Projects', () => void shell.openApp('projects')]);
    focusTile.hidden = true;
    const chatCount = h('span', { class: 'panel-count', hidden: true });
    const expandBtn = h('button', { type: 'button', class: 'panel-see', 'aria-pressed': 'false' }, 'Expand');
    overview.append(
      h('div', { class: 'panel-stack panel-stack-left' },
        tile('Today & upcoming', todayList, ['Calendar', () => show('calendar')]),
        focusTile,
        tile('Scratch pad', padBody, ['New', () => void newPad()], ['Save', () => void savePadNow()], ['Open full', () => void openPadFull()]),
        tile('Recent files', recentList, ['Files', () => show('files')])),
      h('div', { class: 'panel-stack panel-stack-chat' }, tile('Chat', chatArea, chatCount, expandBtn)));
    // The chat can take the whole Overview, for a longer conversation, and give it back.
    on(expandBtn, 'click', () => {
      const wide = overview.classList.toggle('chat-wide');
      expandBtn.textContent = wide ? 'Shrink' : 'Expand';
      expandBtn.setAttribute('aria-pressed', String(wide));
    }, signal);

    // ---- Scratch pad ----
    // padFile and padId: the file the pad came from and the copy read or last saved, so a save replaces only that copy
    // and asks when Light Code, another tab or another device saved it meanwhile. padGen changes whenever a different
    // pad is put in the box (New, or a pad opened), so a save or read that finishes later leaves the box alone.
    let padFile: string | null = null;
    let padId = '';
    let padGen = 0;
    let padSaved = { name: '', text: '' };
    let padSaving: Promise<void> = Promise.resolve();
    let padBusy = 0;
    /** Counts every edit typed in the pad, so a wait can tell whether the person typed during it. */
    let padEdits = 0;
    const setPadDirty = () => {
      padDirty = padText.value !== padSaved.text || padName.value.trim() !== padSaved.name;
      padState.textContent = padDirty ? 'not saved' : padFile ? 'saved' : '';
      updateDirty();
    };
    async function paintPads(): Promise<void> {
      const pads = await listPads(shell.fs);
      padList.replaceChildren(...pads.map(p => {
        const b = h('button', { type: 'button', class: 'pad-item' + (p.name === padFile ? ' on' : ''), role: 'option', 'aria-selected': String(p.name === padFile) },
          padLabel(p.name), h('span', { class: 'panel-sub' }, savedWhen(p.modified)));
        on(b, 'click', () => void openPad(p.name), signal);
        return b;
      }));
      if (!pads.length) padList.append(h('p', { class: 'panel-empty' }, 'Saved pads appear here.'));
    }
    const keepPad = async (): Promise<boolean> => !padDirty || shell.dialogs.confirm({ title: 'Leave this pad?', text: 'The scratch pad has notes that are not saved. Leave them?', ok: 'Leave them', danger: true, cancel: 'Keep writing' });
    async function newPad(): Promise<void> {
      if (!(await keepPad())) return;
      padGen++;
      padFile = null;
      padId = '';
      padName.value = dayName(new Date());
      padText.value = '';
      padSaved = { name: padName.value, text: '' };
      setPadDirty();
      void paintPads();
      padText.focus();
    }
    // Opening the pad already open reads it again (to see changes made elsewhere).
    async function openPad(name: string): Promise<void> {
      if (!(await keepPad())) return;
      const edits = padEdits;
      // A save on its way finishes first, so what is read is not overtaken by it.
      await padSaving;
      const gen = ++padGen;
      try {
        const got = await readPad(shell.fs, name);
        if (!got) throw new Error(`"${padLabel(name)}" is not there any more. It may have been moved or deleted.`);
        if (gen !== padGen) return;
        // Typed into the pad while it was being read: asked again before that typing is replaced.
        if (padEdits !== edits && padDirty && !(await keepPad())) return;
        if (gen !== padGen) return;
        padText.value = got.text;
        padFile = got.name;
        padId = got.id;
        padName.value = padLabel(got.name);
        padSaved = { name: padName.value, text: got.text };
        setPadDirty();
        void paintPads();
      } catch (error) {
        await shell.report('Could not open that scratch pad', error);
      }
    }
    // The open pad's file changed (Light Code, another tab, another device): with no unsaved typing the pad shows the
    // new text; with some, the typing stays and the next save asks before it replaces the newer copy.
    async function reloadPad(): Promise<void> {
      if (!padFile || padBusy) return;
      const gen = padGen;
      const file = padFile;
      try {
        const there = await shell.fs.stat(joinPath(PAD_FOLDER, file));
        if (!there || there.id === padId) return;
        const got = await readPad(shell.fs, file);
        if (!got || gen !== padGen || padBusy || file !== padFile || got.id === padId || padDirty) return;
        padText.value = got.text;
        padId = got.id;
        padSaved = { name: padName.value.trim(), text: got.text };
        setPadDirty();
      } catch {
        // Not readable just now: the pad keeps what it shows, and its next save asks if the file changed.
      }
    }
    async function savePadNow(): Promise<void> {
      // Saves go one at a time, each replacing the copy the one before it wrote. A save asked for on a pad that has
      // since been left (New, or another pad opened) is not made.
      const gen = padGen;
      const run = padSaving.then(() => (gen === padGen ? saveOnce() : undefined));
      padSaving = run.catch(() => undefined);
      return run;
    }
    async function saveOnce(): Promise<void> {
      // What is sent is what is marked saved: text typed while the save waits stays "not saved". The file and the copy
      // are taken now, so a pad put in the box meanwhile is not given this pad's file.
      const gen = padGen;
      const sentName = padName.value;
      const sentText = padText.value;
      const file = padFile;
      const id = padId;
      padBusy++;
      try {
        const saved = await savePadFile(shell.fs, sentName, sentText, file, id, new Date(),
          (path, text) => saveOver(shell, path, new TextEncoder().encode(text), id));
        if (gen !== padGen) return void paintPads();
        if (!saved) {
          padState.textContent = 'not saved';
          return;
        }
        padFile = saved.name;
        padId = saved.id;
        const label = padLabel(saved.name);
        if (padName.value === sentName) padName.value = label;
        padSaved = { name: label, text: sentText };
        setPadDirty();
        await paintPads();
      } catch (error) {
        await shell.report('Could not save the scratch pad', error);
      } finally {
        padBusy--;
      }
      // A change made elsewhere while this save was on its way is looked at now.
      void reloadPad();
    }
    async function openPadFull(): Promise<void> {
      if (padDirty || !padFile) await savePadNow();
      if (padFile) void shell.openApp('notepadpro', joinPath(PAD_FOLDER, padFile));
    }
    on(padText, 'input', () => (padEdits++, setPadDirty()), signal);
    on(padName, 'input', () => (padEdits++, setPadDirty()), signal);
    for (const el of [padText, padName]) {
      on(el, 'keydown', (e: KeyboardEvent) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void savePadNow();
        }
      }, signal);
    }
    padName.value = dayName(new Date());
    padSaved = { name: padName.value, text: '' };
    void paintPads();

    /** The person's own calendar (the Focus tile's entries come from it), and everything Calendar shows (the Today tile). */
    let events: CalEvent[] = [];
    let shownEvents: CalEvent[] = [];
    /** The last read failed: what shows is from the read before (or nothing), and the tile says so. */
    let calendarUnread = false;
    const dismissed = new Set<string>();
    /** The event the strip is showing now. */
    let criticalFor = '';
    on(criticalOpen, 'click', () => show('calendar'), signal);
    on(criticalDismiss, 'click', () => {
      if (criticalFor) dismissed.add(criticalFor);
      renderToday();
    }, signal);

    /** Whether something that could not be read is there at all: one not there is no failure, only nothing yet. */
    const isThere = (path: string) => shell.fs.exists(path).catch(() => true);

    async function readCalendar(): Promise<void> {
      try {
        const entry = await shell.fs.stat(CALENDAR_PATH);
        // Read as Calendar reads it (UTF-16 and older Windows text too), and never a file bigger than it opens.
        events = entry?.kind === 'file' && entry.size <= MAX_RECORD_FILE ? parseIcs(decodeText(await shell.fs.readFile(CALENDAR_PATH))) : [];
        calendarUnread = false;
      } catch {
        calendarUnread = await isThere(CALENDAR_PATH);
        if (!calendarUnread) events = [];
      }
      // What Calendar shows beside it: the subscribed calendars shown, and the holidays switched on.
      const other = await otherCalendars(shell.fs, new Date().getFullYear());
      shownEvents = [...(other.settings.own.shown ? events : []), ...other.events];
    }

    function renderToday(): void {
      const now = new Date();
      const todayKey = dateKey(now);
      const today = dayRows(shownEvents, todayKey, now);
      // Today, then the next days that have anything on them, each under its day. The list scrolls inside the tile.
      const rows: HTMLElement[] = [];
      for (let i = 0; i < UPCOMING_DAYS; i++) {
        const key = addDays(todayKey, i);
        const on_ = i === 0 ? today : dayRows(shownEvents, key, now).map(r => ({ ...r, to: null, live: false, done: false }));
        if (!on_.length && i > 0) continue;
        const [y, m, d] = key.split('-').map(Number);
        const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
        rows.push(h('div', { class: 'panel-day' }, label));
        if (!on_.length) rows.push(h('p', { class: 'panel-empty' }, 'Nothing on the calendar today.'));
        for (const { event: e, to, live, done } of on_) {
          rows.push(h('div', { class: 'panel-row' + (done ? ' done' : '') },
            h('span', { class: 'panel-t' }, timeLabel(e)),
            h('span', { class: 'panel-row-main' }, e.title || '(no title)'),
            live ? h('b', { class: 'panel-tag now' }, 'NOW') : to !== null && to > 0 && to <= SOON_MIN ? h('b', { class: 'panel-tag soon' }, `IN ${to} MIN`) : null));
        }
      }
      if (rows.length <= 2 && !today.length) rows.push(h('p', { class: 'panel-empty' }, `Nothing in the next ${UPCOMING_DAYS} days either.`));
      // A read that failed is said, never shown as an empty day.
      if (calendarUnread) {
        const note = h('p', { class: 'panel-empty' }, shownEvents.length ? 'The calendar could not be read just now, so this may be out of date.' : 'The calendar could not be read just now, so its events are not shown.');
        if (shownEvents.length) rows.unshift(note);
        else rows.splice(0, rows.length, note);
      }
      todayList.replaceChildren(...rows);

      // The strip across the top: an event starting within 15 minutes, or on now (a critical strip; one click
      // opens the calendar, Dismiss hides it until the Panel is next opened).
      const soonRow = today.find(({ event: e, to, done }) => to !== null && to <= SOON_MIN && !done && !dismissed.has(e.uid));
      const soon = soonRow?.event;
      // Hidden with the keyboard in it (Dismiss pressed, or the event begun and over): the keyboard goes to the Today tile.
      const hadFocus = critical.contains(document.activeElement);
      critical.hidden = !soon;
      criticalFor = soon?.uid ?? '';
      if (soon) {
        const to = soonRow?.to ?? 0;
        const tag = to <= 0 ? 'ON NOW' : `IN ${to} MIN`;
        const line = `Calendar: ${soon.title || '(no title)'} · ${timeLabel(soon)}`;
        if (criticalTag.textContent !== tag) criticalTag.textContent = tag;
        if (criticalMain.textContent !== line) criticalMain.textContent = line;
      } else if (hadFocus) {
        todayList.closest('.panel-tile')?.querySelector<HTMLElement>('header button')?.focus();
      }
    }

    let projectList: Project[] = [];
    let projectsUnread = false;
    async function readProjects(): Promise<void> {
      try {
        projectList = (await shell.fs.stat(PROJECTS_PATH)) ? parseProjects(await shell.fs.readText(PROJECTS_PATH)) : [];
        projectsUnread = false;
      } catch {
        projectsUnread = await isThere(PROJECTS_PATH);
        if (!projectsUnread) projectList = [];
      }
    }

    /** What the Focus tile shows now, to draw it again only when that changed (a button kept keeps the keyboard). */
    let focusDrawn = '';
    function renderFocus(): void {
      const todayKey = dateKey(new Date());
      focusTile.hidden = !shell.hasApp('projects') || (!projectList.length && !projectsUnread);
      const starred = sortProjects(projectList.filter(p => p.focus && !p.finished && !p.removed));
      const rows = starred.map(p => {
        const n = nextFor(events, p.uid, todayKey, hoursMinutes(new Date()));
        const when = n ? (n.next === todayKey ? 'Today' : n.next === addDays(todayKey, 1) ? 'Tomorrow' : dayLabel(n.next)) : '';
        const what = n ? shortTitle(n.event, p) : '';
        return { uid: p.uid, name: p.name, sub: n ? `Next: ${when} ${startOn(n.event, n.next) || 'all day'}${what ? ' · ' + what : ''}` : 'Nothing booked' };
      });
      const drawn = JSON.stringify([rows, projectsUnread]);
      if (drawn === focusDrawn) return;
      focusDrawn = drawn;
      focusList.replaceChildren(...rows.map(r => {
        const b = h('button', { type: 'button', class: 'panel-row panel-row-btn' },
          h('span', { class: 'panel-star', 'aria-hidden': 'true' }, '★'),
          h('span', { class: 'panel-row-main' }, r.name, h('span', { class: 'panel-sub' }, r.sub)));
        on(b, 'click', () => void shell.openApp('projects', `project:${r.uid}`), signal);
        return b;
      }));
      if (projectsUnread) focusList.append(h('p', { class: 'panel-empty' }, starred.length ? 'My Projects could not be read just now, so this may be out of date.' : 'My Projects could not be read just now, so the starred projects are not shown.'));
      else if (!starred.length) focusList.append(h('p', { class: 'panel-empty' }, 'Star a project in My Projects to keep it here.'));
    }

    /** What the Recent files tile shows now, to draw it again only when that changed (a row kept keeps the keyboard). */
    let recentDrawn = '';
    async function renderRecent(): Promise<void> {
      const found: Array<{ folder: string; entry: Entry }> = [];
      const unread: string[] = [];
      for (const folder of RECENT_FOLDERS) {
        try {
          for (const entry of await shell.fs.list(folder)) if (entry.kind === 'file') found.push({ folder, entry });
        } catch {
          // A folder that is not there is simply not looked in; one that is there but could not be read is said.
          if (await isThere(folder)) unread.push(folder.slice(1));
        }
      }
      // A time ahead of the clock here counts as now (saved-time.ts).
      const shown = newestFirst(found, f => f.entry.modified).slice(0, 6);
      const drawn = JSON.stringify([shown.map(f => [f.folder, f.entry.name, f.entry.modified]), unread]);
      if (drawn === recentDrawn) return;
      recentDrawn = drawn;
      // Drawn anew with the keyboard on a row: it stays on that file's row, or the first one, never the page.
      const had = recentList.contains(document.activeElement) ? ((document.activeElement as HTMLElement).dataset.key ?? '') : null;
      recentList.replaceChildren(...shown.map(({ folder, entry }) => {
        const b = h('button', { type: 'button', class: 'panel-row panel-row-btn', 'data-key': `${folder}/${entry.name}` },
          h('span', { class: 'panel-row-main' }, entry.name, h('span', { class: 'panel-sub' }, `${folder.slice(1)} · ${savedWhen(entry.modified)}`)));
        // One click, Enter or Space opens it, as any other button; the second click of a double-click is not a second open.
        on(b, 'click', (e: MouseEvent) => e.detail < 2 && void shell.openPath(`${folder}/${entry.name}`), signal);
        b.title = 'Open';
        return b;
      }));
      if (unread.length) recentList.append(h('p', { class: 'panel-empty' }, `${andList(unread)} could not be read just now, so ${found.length ? 'this may leave some out' : 'no files are shown'}.`));
      else if (!found.length) recentList.append(h('p', { class: 'panel-empty' }, 'No files yet in Desktop, Documents, Pictures, Music or Videos.'));
      if (had !== null) {
        const rows = [...recentList.querySelectorAll<HTMLElement>('button')];
        (rows.find(b => b.dataset.key === had) ?? rows[0] ?? recentList.closest('.panel-tile')?.querySelector<HTMLElement>('header button'))?.focus();
      }
    }

    // One refresh at a time; a change seen during one is read again right after it, so the tiles never stay stale.
    const refreshOverview = latestRun(async () => {
      await Promise.all([readCalendar(), readProjects()]);
      renderToday();
      renderFocus();
      await renderRecent();
    });

    // The Overview's chat is the Chat app itself, in the right-hand column (the advanced layout).
    host('chat', chatArea, () => undefined, () => undefined);

    // Chat's unread count, on its tile and on the rail's CHAT entry if that is ever listed again.
    if (shell.account) {
      const chat = ChatSession.for(shell);
      chat.changed.on(() => {
        const n = chat.unread();
        for (const c of [chatCount, navButtons.get('chat')?.count]) {
          if (!c) continue;
          c.hidden = n === 0;
          c.textContent = String(n);
        }
      }, signal);
    }

    // Calendar's own settings (holidays switched on or off, a subscription shown or hidden) live in /System, which
    // changes often (every desktop setting): the Today tile is read again only when that file itself changed (W17-P1-3).
    let calendarSettings: string | null | undefined;
    const calendarSettingsChanged = async () => {
      const id = (await shell.fs.stat(CALENDAR_SETTINGS).catch(() => undefined))?.id ?? null;
      const changed = calendarSettings !== undefined && id !== calendarSettings;
      calendarSettings = id;
      return changed;
    };
    void calendarSettingsChanged();
    shell.changes.on(paths => {
      if (current === 'overview' && paths.some(p => p === '/Documents' || RECENT_FOLDERS.includes(p) || p.toLowerCase() === SUBSCRIPTIONS_FOLDER.toLowerCase())) void refreshOverview();
      else if (current === 'overview' && paths.some(p => p.toLowerCase() === '/system')) {
        void calendarSettingsChanged().then(changed => {
          if (changed) void refreshOverview();
        });
      }
      if (paths.includes(PAD_FOLDER)) {
        void paintPads();
        void reloadPad();
      }
    }, signal);

    // The clock, the "Open for" line and the calendar strip move on the minute. While the page is hidden they rest,
    // and are brought up to date as soon as it shows again.
    let tick: ReturnType<typeof setTimeout> | undefined;
    const nextMinute = () => {
      clearTimeout(tick);
      tick = setTimeout(step, 60_000 - (Date.now() % 60_000) + 20);
    };
    const step = () => {
      clearTimeout(tick);
      if (signal.aborted || document.hidden) return;
      const [t, z] = clockParts(new Date());
      clockTime.textContent = t;
      clockZone.textContent = z;
      upValue.textContent = since(Date.now() - opened);
      renderToday();
      // The Focus tile's day words and its next entry follow the clock too (past midnight, or once an entry is over).
      renderFocus();
      nextMinute();
    };
    nextMinute();
    on(document, 'visibilitychange', () => { if (!document.hidden) step(); }, signal);
    signal.addEventListener('abort', () => clearTimeout(tick), { once: true });

    try {
      const v = await readLocalJson<{ version?: string }>('version.json');
      if (v.version) version.textContent = `TOMLIN OS ${v.version}`;
    } catch {
      // No version file (a copy not built by tools/build.mjs): the name alone.
    }
    show('overview');
  },
};

