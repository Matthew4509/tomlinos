// My Projects: a list of what the person is working on (name, site, notes, a star for focus) with one-click buttons
// that book a reminder in the calendar ("Add new feature: Word upgrade", tomorrow at 9:00, with a note). It is a
// reminder tool, not a workload planner: no hours added up, no finish dates worked out. Click a project to see what is
// coming up for it and its past entries with their notes (its log). Settings (the gear) holds the defaults and the
// button list. Projects are kept in Documents/Projects.json; what is booked is ordinary calendar events.
import { css, h, on } from '../core/dom.ts';
import { addDays, dateKey, dayLabel, isTime, parseIcs, repeatsAfter, stopRepeating, timeLabel, writeIcs, type CalEvent } from '../core/ical.ts';
import { CALENDAR_PATH, REMIND_CHOICES, dayArg, repeatLabel } from './calendar-words.ts';
import { serialQueue } from '../core/serial.ts';
import { parseVcf } from '../core/vcard.ts';
import { FsError } from '../fs/errors.ts';
import { describeError } from '../shell/dialogs.ts';
import { formBusy } from '../shell/formbusy.ts';
import { classicBar, toolTip, type BarMenu, type ToolButton, type ToolEntry } from '../shell/menubar.ts';
import { keepDamaged } from '../shell/jsonfile.ts';
import { recordFile } from '../shell/recordfile.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { helpMenu } from './classic-menus.ts';
import { CONTACTS_PATH } from './contacts.ts';
import { askEntry } from './projects/entry-ui.ts';
import {
  DEFAULT_ACTIONS, MAX_ACTIONS, PROJECTS_PATH, ProjectsDamaged, SettingsClash, actionProblem, andList, cleanSettings, clockTime, entryTitle, mendProjects, moveAction, newProject, nextFor, parseProjects, startOn,
  projectEntries, readSettings, removeAction, shortTitle, siteHref, sortProjects, writeProjects, saveSettings as keepSettings, type Project, type ProjectSettings,
} from './projects/data.ts';

/** A project's page remembers which list it was opened from, so Back returns there (not to where it is now). */
export type ProjectsView = { kind: 'list' } | { kind: 'finished' } | { kind: 'removed' } | { kind: 'project'; uid: string; from: 'list' | 'finished' } | { kind: 'settings' };
type View = ProjectsView;

/** What the menu bar and the toolbar call: the app gives its own. */
export interface ProjectsBarDeps {
  view: () => View;
  finishedCount: () => number;
  /** How many are removed (hidden, not erased): View > Removed projects puts them back. */
  removedCount?: () => number;
  addProject: () => void;
  appointment: () => void;
  go: (view: View) => void;
  close: () => void;
}

/** The Finished button's name: how many are finished, or (on that list) that it goes back. */
export function finishedToolLabel(view: View, count: number): string {
  return view.kind === 'finished' ? 'Back to projects' : `Finished (${count})`;
}

/**
 * My Projects' menus (the app adds Help) and its toolbar of small pictures from the shared set. Whatever a toolbar
 * button does is also a menu item, so the keyboard reaches it through the menu bar (F10 or Alt).
 */
export function projectsBar(d: ProjectsBarDeps): { menus: BarMenu[]; tools: ToolEntry[] } {
  const fromFinished = () => {
    const v = d.view();
    return v.kind === 'finished' || (v.kind === 'project' && v.from === 'finished');
  };
  const toggleSettings = () => d.go({ kind: d.view().kind === 'settings' ? 'list' : 'settings' });
  const menus: BarMenu[] = [
    { label: 'File', items: [
      { label: 'Add project...', icon: 'new', action: d.addProject },
      { label: 'Appointment...', icon: 'calendar', action: d.appointment },
      { separator: true },
      { label: 'Close', icon: 'close', action: d.close },
    ] },
    { label: 'View', items: () => [
      { label: 'Projects', checked: () => !fromFinished() && d.view().kind !== 'settings' && d.view().kind !== 'removed', action: () => d.go({ kind: 'list' }) },
      { label: `Finished projects (${d.finishedCount()})`, icon: 'done', checked: fromFinished, action: () => d.go({ kind: 'finished' }) },
      { label: `Removed projects (${d.removedCount?.() ?? 0})`, checked: () => d.view().kind === 'removed', action: () => d.go({ kind: 'removed' }) },
      { separator: true },
      { label: 'Settings', icon: 'settings', checked: () => d.view().kind === 'settings', action: toggleSettings },
    ] },
  ];
  const finished: ToolButton = {
    id: 'finished',
    label: finishedToolLabel(d.view(), d.finishedCount()),
    icon: 'done',
    pressed: () => d.view().kind === 'finished',
    action: () => d.go({ kind: d.view().kind === 'finished' ? 'list' : 'finished' }),
  };
  const tools: ToolEntry[] = [
    { id: 'add', label: 'Add project', icon: 'new', action: d.addProject },
    { id: 'appointment', label: 'Appointment', icon: 'calendar', action: d.appointment },
    '|',
    finished,
    { id: 'settings', label: 'Settings', icon: 'settings', pressed: () => d.view().kind === 'settings', action: toggleSettings },
  ];
  return { menus, tools };
}

/** "Today", "Tomorrow" or "Sat 17 Oct". */
function dayWord(day: string, today: string): string {
  return day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : shortDay(day);
}
/** dayLabel, remembered: a long list names the same few days on many rows, and each naming is slow. */
const dayNames = new Map<string, string>();
function shortDay(day: string): string {
  let name = dayNames.get(day);
  if (name === undefined) {
    if (dayNames.size > 2000) dayNames.clear();
    dayNames.set(day, (name = dayLabel(day)));
  }
  return name;
}

type EditField = 'name' | 'site' | 'notes';
const FIELD_WORDS: Record<EditField, string> = { name: 'the name', site: 'the site', notes: 'the notes' };
/** For the changes editedFields gives: what each changed field held when the form opened (the three-way check). */
const openedWith = new WeakMap<Partial<Project>, Partial<Record<EditField, string>>>();

/** What the edit form changed, compared with the project as the form opened it: only these are saved. */
export function editedFields(opened: Project, typed: { name: string; site: string; notes: string }): Partial<Project> {
  const out: Partial<Project> = {};
  if (typed.name.trim() !== opened.name) out.name = typed.name.trim();
  if (typed.site.trim() !== opened.site) out.site = typed.site.trim();
  if (typed.notes !== opened.notes) out.notes = typed.notes;
  const base: Partial<Record<EditField, string>> = {};
  for (const k of Object.keys(out) as EditField[]) base[k] = opened[k];
  openedWith.set(out, base);
  return out;
}

/** A field the form changed was changed, to something else, in another window after the form opened. */
export class EditClash extends FsError {
  readonly project: string;
  readonly clashes: { field: EditField; mine: string; theirs: string }[];
  constructor(project: string, clashes: { field: EditField; mine: string; theirs: string }[]) {
    super(`${andList(clashes.map(c => FIELD_WORDS[c.field])).replace(/^t/, 'T')} of “${project}” ${clashes.length > 1 || clashes[0].field === 'notes' ? 'were' : 'was'} changed in another window after you opened this form, so your change was not saved yet.`);
    this.project = project;
    this.clashes = clashes;
  }
}

/**
 * The changes after the person answered a clash: 'theirs' leaves the clashing fields as the other window saved them
 * (the rest is still saved); 'mine' saves this form's text over them (asked again should they change once more).
 */
export function settleClash(fields: Partial<Project>, clash: EditClash, keep: 'mine' | 'theirs'): Partial<Project> {
  const out: Partial<Project> = { ...fields };
  const base = { ...openedWith.get(fields) };
  for (const c of clash.clashes) {
    if (keep === 'theirs') {
      delete out[c.field];
      delete base[c.field];
    } else base[c.field] = c.theirs;
  }
  openedWith.set(out, base);
  return out;
}

/**
 * The list with `fields` put onto one project; a project deleted meanwhile (another window) is refused, not skipped.
 * Changes from the edit form (editedFields) are checked against the project as the form opened it: a field another
 * window changed meanwhile to something else is not saved over without a word (EditClash), while a field only one
 * side changed is simply kept.
 */
export function patchProject(list: Project[], uid: string, fields: Partial<Project>): Project[] {
  const now = list.find(p => p.uid === uid);
  if (!now) throw new FsError('This project was deleted in another window, so your change was not saved.');
  const base = openedWith.get(fields);
  if (base) {
    const clashes = (Object.keys(base) as EditField[])
      .filter(k => now[k] !== base[k] && now[k] !== fields[k])
      .map(k => ({ field: k, mine: String(fields[k] ?? ''), theirs: now[k] }));
    if (clashes.length) throw new EditClash(now.name, clashes);
  }
  return list.map(p => (p.uid === uid ? { ...p, ...fields, uid } : p));
}

export const projectsApp: AppDef = {
  ...APPS.projects,
  async launch(app, arg) {
    const shell = app.shell;
    const signal = app.signal;
    const file = recordFile(shell.fs, PROJECTS_PATH, parseProjects, writeProjects);
    const calendar = recordFile(shell.fs, CALENDAR_PATH, parseIcs, writeIcs);
    app.root.classList.add('projects-app');

    let projects: Project[] = [];
    let events: CalEvent[] = [];
    let settings: ProjectSettings = cleanSettings({});
    let view: View = { kind: 'list' };
    /** A form is open (editing a project, the settings): a change from elsewhere does not redraw it away. */
    let busyForm = false;
    /** True while the open form (Edit, Settings) holds typing that is not saved. */
    let formChanged: (() => boolean) | null = null;
    const markForm = () => app.setDirty(!!formChanged?.());
    /** Before leaving an open form with unsaved typing: asks, and says whether to go on. */
    async function leaveForm(): Promise<boolean> {
      if (!formChanged?.()) return true;
      const ok = await shell.dialogs.confirm({ title: 'Discard your changes?', text: 'What you typed here is not saved. If you leave, it is lost.', ok: 'Discard', danger: true, cancel: 'Keep editing' });
      if (ok) {
        formChanged = null;
        app.setDirty(false);
      }
      return ok;
    }
    app.onClose(() => leaveForm());
    /** The open form's own Save, offered when the window closes with typing in it; false when it was not saved. */
    let saveForm: (() => Promise<boolean>) | null = null;
    app.onSave?.(async () => !saveForm || (await saveForm()));

    const body = h('div', { class: 'proj-body' });
    // A classic menu bar over a toolbar of small pictures; both call the same actions (projectsBar), so they never differ.
    const finishedCount = () => projects.filter(p => p.finished && !p.removed).length;
    const parts = projectsBar({
      view: () => view,
      finishedCount,
      removedCount: () => projects.filter(p => p.removed).length,
      addProject: () => void addProject(),
      appointment: () => void appointment(),
      go: next => void go(next),
      close: () => app.close(),
    });
    const finishedTool = parts.tools.find((t): t is ToolButton => typeof t === 'object' && 'id' in t && t.id === 'finished')!;
    const bar = classicBar({ menus: [...parts.menus, helpMenu(shell, [], app)], tools: parts.tools }, {
      layer: shell.menus,
      signal,
      scope: app.root,
      doc: () => body.querySelector<HTMLElement>('button, input, select, textarea') ?? bar.toolbar?.querySelector<HTMLElement>('.cbar-tool') ?? null,
      label: 'My Projects menu bar',
    });
    app.root.append(bar.el, body);

    const today = () => dateKey(new Date());
    /** The day the open view was last drawn on. */
    let drawnDay = '';
    const find = (uid: string) => projects.find(p => p.uid === uid);
    /** An entry's title without the project's name; one booked before a rename still reads as its button. */
    const short = (e: CalEvent, p: Project) => shortTitle(e, p, [...settings.actions, ...DEFAULT_ACTIONS]);

    /** The projects must load; a calendar that cannot be read is said once and the list still opens. */
    async function loadAll(): Promise<void> {
      [projects, settings] = await Promise.all([file.load(), readSettings(shell.fs, true)]);
      try {
        events = await calendar.load();
      } catch (error) {
        await shell.report('Could not read the calendar', error);
      }
    }

    /** The last change to the projects still being saved: the next waits for it, so each is made on top of the one before. */
    const saving = serialQueue();
    /**
     * A change whose save failed may still have been made: the server can take it and the answer be lost on the way
     * back. The file is read again first; when it holds the change (`landed`, or by default: it reads as this change
     * made over the list as it was), that is success, so nothing says "save again", which would make it twice
     * (W16-P1-2 for bookings; here for every other write). The list shown is then the file's.
     */
    async function heldAfterAll<T>(read: () => Promise<T[]>, before: T[], apply: (list: T[]) => T[], landed?: (list: T[]) => boolean): Promise<T[] | null> {
      const now = await read().catch(() => null);
      if (!now) return null;
      const there = landed ? landed(now) : JSON.stringify(now) === JSON.stringify(apply(before));
      return there ? now : null;
    }

    /**
     * Says a save failed. After My Projects was closed (End now in the Task Manager) there is nothing left to try again
     * in: the words say the change was not made and what the file keeps (W21-P1-4, as for documents).
     */
    async function saveFailed(title: string, what: string, error: unknown): Promise<void> {
      if (!signal.aborted) return shell.report(title, error);
      await shell.dialogs.alert('Change not saved', `My Projects was closed before its save finished, and the save then failed, so the change was not made. ${what} keeps what it held before.`, describeError(error));
    }

    /** Saves one change to the projects; false (after saying why) when it could not be saved. */
    async function changeProjects(apply: (list: Project[]) => Project[], landed?: (list: Project[]) => boolean): Promise<boolean> {
      const before = projects;
      try {
        projects = await saving(() => file.change(apply));
        return true;
      } catch (error) {
        // The edit form asks the person what to keep (askClash).
        if (error instanceof EditClash) throw error;
        const now = await heldAfterAll(() => file.load(), before, apply, landed);
        if (now) {
          projects = now;
          return true;
        }
        await saveFailed('Could not save your projects', 'Your projects file', error);
        return false;
      }
    }
    const patch = (uid: string, fields: Partial<Project>) => changeProjects(list => patchProject(list, uid, fields));

    async function changeCalendar(apply: (list: CalEvent[]) => CalEvent[]): Promise<boolean> {
      const before = events;
      try {
        events = await calendar.change(apply);
        return true;
      } catch (error) {
        const now = await heldAfterAll(() => calendar.load(), before, apply);
        if (now) {
          events = now;
          return true;
        }
        await saveFailed('Could not save the calendar', 'The calendar', error);
        return false;
      }
    }

    // ---- Drawing ---------------------------------------------------------------------------------------------------
    /** Redraws the current view, putting the keyboard back on the same control (a rebuilt list drops it otherwise). */
    function draw(): void {
      drawnDay = today();
      const had = document.activeElement instanceof HTMLElement && app.root.contains(document.activeElement);
      const active = had ? (document.activeElement as HTMLElement).dataset.key : undefined;
      // The Finished picture's name and tooltip carry the count (or Back to projects); the menu names it too.
      finishedTool.label = finishedToolLabel(view, finishedCount());
      const finishedEl = bar.toolbar?.querySelector<HTMLElement>('[data-tool="finished"]');
      finishedEl?.setAttribute('aria-label', finishedTool.label);
      if (finishedEl) finishedEl.title = toolTip(finishedTool.label, finishedTool.shortcut);
      bar.refresh();
      busyForm = false;
      formChanged = null;
      app.setDirty(false);
      if (view.kind === 'project') {
        const p = find(view.uid);
        if (p && !p.removed) drawProject(p, view.from);
        else {
          view = { kind: 'list' };
          drawList(false);
        }
      } else if (view.kind === 'finished') drawList(true);
      else if (view.kind === 'removed') drawRemoved();
      else if (view.kind === 'settings') drawSettings();
      else drawList(false);
      if (active) body.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.focus();
      // The control that had the keyboard is gone (a project opened from the list): it goes to the new view's first
      // control (Back on a project's page), not out of the window.
      if (had && !app.root.contains(document.activeElement)) body.querySelector<HTMLElement>('button, input, select, textarea, a[href]')?.focus();
    }

    function star(p: Project): HTMLButtonElement {
      // A filled star or an outline one, so the state is a shape as well as a colour.
      const b = h('button', {
        type: 'button', class: `proj-star${p.focus ? ' on' : ''}`, 'aria-pressed': String(p.focus), 'data-key': `star-${p.uid}`,
        'aria-label': `Focus: ${p.name}`, title: p.focus ? 'Starred: listed first and on the Panel. Click to unstar.' : 'Star it: listed first and on the Panel',
      }, p.focus ? '★' : '☆');
      // Each click turns the star over as the file holds it then, so two quick clicks leave it as it was.
      on(b, 'click', () => void changeProjects(list => list.map(x => (x.uid === p.uid ? { ...x, focus: !x.focus } : x))).then(ok => ok && redrawRow(p.uid)), signal);
      return b;
    }

    /** The open list's row for each project, so one change redraws one row rather than the whole list. */
    const rowEls = new Map<string, HTMLElement>();
    /** Redraws one project's row in the open list (moved to its place: starred ones first); any other view in full. */
    function redrawRow(uid: string): void {
      const p = find(uid);
      const old = rowEls.get(uid);
      if (view.kind !== 'list' || !p || p.finished || p.removed || !old?.isConnected) return draw();
      const focused = document.activeElement instanceof HTMLElement && old.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
      const list = old.parentElement;
      if (!list) return draw();
      const fresh = listRow(p, false);
      const shown = sortProjects(projects.filter(x => !x.finished && !x.removed));
      const after = shown[shown.findIndex(x => x.uid === uid) + 1];
      old.remove();
      const before = after ? rowEls.get(after.uid) : undefined;
      list.insertBefore(fresh, before?.parentElement === list ? before : null);
      rowEls.set(uid, fresh);
      if (focused) fresh.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    }

    function siteLink(p: Project): HTMLElement | null {
      const href = siteHref(p.site);
      if (!href) return p.site ? h('span', { class: 'proj-site' }, p.site) : null;
      return h('a', { class: 'proj-site', href, target: '_blank', rel: 'noopener noreferrer', title: `Open ${href} in a new tab` }, p.site);
    }

    /** The calendar's entries by project, worked out once for each copy of the calendar (not once for each row). */
    let byProject: { from: CalEvent[]; map: Map<string, CalEvent[]> } | null = null;
    function eventsOf(uid: string): CalEvent[] {
      if (byProject?.from !== events) {
        const map = new Map<string, CalEvent[]>();
        for (const e of events) if (e.project) (map.get(e.project) ?? map.set(e.project, []).get(e.project)!).push(e);
        byProject = { from: events, map };
      }
      return byProject.map.get(uid) ?? [];
    }

    function nextLine(p: Project): HTMLElement {
      const n = nextFor(eventsOf(p.uid), p.uid, today(), clockTime(new Date()));
      if (!n) return h('span', { class: 'proj-next none' }, 'Nothing booked');
      const what = short(n.event, p);
      return h('span', { class: 'proj-next' }, `Next: ${dayWord(n.next, today())} ${startOn(n.event, n.next) || 'all day'}${what ? ' · ' + what : ''}`);
    }

    function actionButtons(p: Project): HTMLElement {
      const row = h('div', { class: 'proj-actions' });
      settings.actions.forEach((action, i) => {
        const b = h('button', { type: 'button', class: 'btn', 'data-key': `act-${i}-${p.uid}` }, action);
        on(b, 'click', () => void book(p, action), signal);
        row.append(b);
      });
      const meet = h('button', { type: 'button', class: 'btn', 'data-key': `meet-${p.uid}` }, 'Appointment');
      on(meet, 'click', () => void appointment(p), signal);
      row.append(meet);
      return row;
    }

    function listRow(p: Project, finished: boolean): HTMLElement {
      const open = h('button', { type: 'button', class: 'proj-name', 'data-key': `open-${p.uid}` }, p.name);
      on(open, 'click', () => go({ kind: 'project', uid: p.uid, from: finished ? 'finished' : 'list' }), signal);
      const firstLine = p.notes.split('\n').find(l => l.trim()) ?? '';
      const back = finished ? h('button', { type: 'button', class: 'btn', 'data-key': `back-${p.uid}` }, 'Bring back') : null;
      if (back) on(back, 'click', () => void patch(p.uid, { finished: false }).then(ok => ok && (shell.toast(`“${p.name}” is back on your projects.`), draw())), signal);
      return h('li', { class: `proj-row${p.focus ? ' focus' : ''}` },
        h('div', { class: 'proj-line' }, finished ? null : star(p), open, siteLink(p)),
        firstLine ? h('p', { class: 'proj-notes' }, firstLine) : null,
        finished ? null : nextLine(p),
        finished ? back : actionButtons(p));
    }

    function drawList(finished: boolean): void {
      const list = sortProjects(projects.filter(p => p.finished === finished && !p.removed));
      rowEls.clear();
      const rows = list.map(p => {
        const row = listRow(p, finished);
        if (!finished) rowEls.set(p.uid, row);
        return row;
      });
      const empty = finished
        ? h('p', { class: 'proj-empty' }, 'No finished projects. Finish one from its page; it moves here and can be brought back any time.')
        : h('div', { class: 'proj-empty' },
          h('p', {}, 'No projects yet. Add one: a name, and a site and notes if you like.'),
          h('p', { class: 'hint' }, 'Then one click books a reminder for it in your calendar, such as “Add new feature” tomorrow at 9:00.'));
      body.replaceChildren(
        h('h2', { class: 'proj-heading' }, finished ? 'Finished projects' : 'My projects'),
        rows.length ? h('ul', { class: 'proj-list' }, ...rows) : empty);
    }

    /** Removed projects: hidden, not erased. Each can be put back, with everything booked for it. */
    function drawRemoved(): void {
      const rows = sortProjects(projects.filter(p => p.removed)).map(p => {
        const back = h('button', { type: 'button', class: 'btn', 'data-key': `restore-${p.uid}` }, 'Put back');
        on(back, 'click', () => void patch(p.uid, { removed: false }).then(ok => ok && (shell.toast(`“${p.name}” is back on your ${p.finished ? 'finished ' : ''}projects.`), draw())), signal);
        const firstLine = p.notes.split('\n').find(l => l.trim()) ?? '';
        return h('li', { class: 'proj-row' },
          h('div', { class: 'proj-line' }, h('span', { class: 'proj-name' }, p.name)),
          firstLine ? h('p', { class: 'proj-notes' }, firstLine) : null,
          back);
      });
      body.replaceChildren(
        h('h2', { class: 'proj-heading' }, 'Removed projects'),
        h('p', { class: 'hint' }, 'Removed projects are hidden, not erased: they stay in Documents/Projects.json, and what was booked for them stays in your calendar. Put one back to see it again.'),
        rows.length ? h('ul', { class: 'proj-list' }, ...rows) : h('p', { class: 'proj-empty' }, 'No removed projects.'));
    }

    function entryRow(e: CalEvent, when: string, p: Project, withStop: boolean): HTMLElement {
      const rep = repeatLabel(e);
      const stop = withStop && repeatsAfter(e, today()) ? h('button', { type: 'button', class: 'btn', 'data-key': `stop-${e.uid}` }, 'Stop repeating') : null;
      if (stop) {
        on(stop, 'click', async () => {
          const ok = await changeCalendar(list => list.map(x => (x.uid === e.uid ? stopRepeating(x, today()) : x)));
          if (ok) {
            shell.toast(`“${e.title}” stops repeating after today.`);
            draw();
          }
        }, signal);
      }
      return h('li', { class: 'proj-entry' },
        h('div', { class: 'proj-entry-head' },
          h('span', { class: 'proj-when' }, `${when} · ${timeLabel(e)}`),
          h('span', { class: 'proj-entry-title' }, short(e, p) || e.title)),
        rep || e.where ? h('p', { class: 'hint' }, [rep, e.where ? `At ${e.where}` : ''].filter(Boolean).join(' · ')) : null,
        e.notes ? h('p', { class: 'proj-entry-notes' }, e.notes) : null,
        stop);
    }

    /** Asks what to keep when a field the form changed was changed in another window too, showing the other text. */
    function askClash(clash: EditClash): Promise<'mine' | 'theirs' | 'copy' | 'cancel'> {
      const shown = (t: string) => (t ? (t.length > 400 ? t.slice(0, 400) + '…' : t) : '(empty)');
      const body = h('div', {},
        h('p', {}, clash.message.replace(/, so your change was not saved yet\.$/, '.') + ' Which do you want to keep?'),
        ...clash.clashes.map(c => {
          const other = h('p', { class: 'hint' }, `${FIELD_WORDS[c.field].replace(/^t/, 'T')} saved in the other window: ${shown(c.theirs)}`);
          css(other, { 'white-space': 'pre-wrap' });
          return other;
        }));
      return shell.dialogs.ask({
        title: 'Changed in another window',
        body,
        buttons: [
          { label: 'Keep mine', value: 'mine', primary: true },
          { label: 'Keep the other', value: 'theirs' },
          { label: 'Copy mine, keep the other', value: 'copy' },
          { label: 'Cancel', value: 'cancel' },
        ],
        cancel: 'cancel',
      });
    }
    /** Puts this form's text of the clashing fields on the clipboard, so it can be pasted somewhere after all. */
    async function copyMine(clash: EditClash): Promise<void> {
      const text = clash.clashes.map(c => c.mine).join('\n\n');
      try {
        await navigator.clipboard.writeText(text);
        shell.toast('What you typed is copied: paste it wherever you want.');
      } catch {
        await shell.dialogs.alert('Copy this before it is gone', 'The browser did not allow copying. Select the text below and press Ctrl+C.', text);
      }
    }

    function drawProject(p: Project, from: 'list' | 'finished', editing = false): void {
      const backBtn = h('button', { type: 'button', class: 'btn', 'data-key': 'back' }, from === 'finished' ? '‹ Finished projects' : '‹ All projects');
      on(backBtn, 'click', () => go({ kind: from }), signal);
      const { coming, past } = projectEntries(events, p.uid, today());
      let head: HTMLElement;
      if (editing) {
        busyForm = true;
        const nameIn = h('input', { type: 'text', class: 'field', value: p.name, maxlength: 200, 'aria-label': 'Name' });
        const siteIn = h('input', { type: 'text', class: 'field', value: p.site, maxlength: 500, 'aria-label': 'Site', placeholder: 'optional, such as example.com' });
        const notesIn = h('textarea', { class: 'field', rows: 5, maxlength: 20000, 'aria-label': 'Notes' });
        notesIn.value = p.notes;
        const problem = h('p', { class: 'dialog-problem', role: 'alert' });
        const save = h('button', { type: 'button', class: 'btn primary' }, 'Save');
        const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
        formChanged = () => nameIn.value !== p.name || siteIn.value !== p.site || notesIn.value !== p.notes;
        for (const input of [nameIn, siteIn, notesIn]) on(input, 'input', markForm, signal);
        head = h('div', { class: 'proj-edit' },
          h('label', { class: 'form-row' }, 'Name ', nameIn),
          h('label', { class: 'form-row' }, 'Site ', siteIn),
          h('label', { class: 'form-row' }, 'Notes ', notesIn),
          problem, h('div', { class: 'row-buttons' }, save, cancel));
        const doSave = async () => {
          if (save.disabled) return;
          if (!nameIn.value.trim()) return void (problem.textContent = 'Give the project a name.');
          // Locked while saving: the page is drawn again from what was saved, which would wipe anything typed meanwhile.
          // Only the fields changed here are saved, so a change another window made to the others is kept.
          const unlock = formBusy(head, [save]);
          let ok = false;
          try {
            let fields = editedFields(p, { name: nameIn.value, site: siteIn.value, notes: notesIn.value });
            for (;;) {
              try {
                ok = await patch(p.uid, fields);
                break;
              } catch (error) {
                if (!(error instanceof EditClash)) throw error;
                // Changed in another window too: the person chooses; Cancel leaves the form as it is, nothing saved.
                const keep = await askClash(error);
                if (keep === 'cancel') break;
                if (keep === 'copy') await copyMine(error);
                fields = settleClash(fields, error, keep === 'mine' ? 'mine' : 'theirs');
              }
            }
          } finally {
            unlock();
          }
          if (ok) draw();
        };
        on(save, 'click', () => void doSave(), signal);
        saveForm = async () => (await doSave(), !formChanged);
        on(cancel, 'click', () => draw(), signal);
        for (const input of [nameIn, siteIn]) on(input, 'keydown', (e: KeyboardEvent) => e.key === 'Enter' && void doSave(), signal);
        on(head, 'keydown', (e: KeyboardEvent) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            void leaveForm().then(ok => ok && draw());
          }
        }, signal);
        queueMicrotask(() => nameIn.focus());
      } else {
        const edit = h('button', { type: 'button', class: 'btn', 'data-key': 'edit' }, 'Edit');
        on(edit, 'click', () => drawProject(p, from, true), signal);
        const finish = h('button', { type: 'button', class: 'btn', 'data-key': 'finish' }, p.finished ? 'Bring back' : 'Finish');
        on(finish, 'click', async () => {
          if (await patch(p.uid, { finished: !p.finished })) {
            shell.toast(p.finished ? `“${p.name}” is back on your projects.` : `“${p.name}” moved to Finished. Its calendar entries stay.`);
            draw();
          }
        }, signal);
        const remove = h('button', { type: 'button', class: 'btn', 'data-key': 'remove' }, 'Remove project');
        on(remove, 'click', async () => {
          const sure = await shell.dialogs.confirm({
            title: 'Remove this project?',
            text: `“${p.name}” is hidden from My Projects, the Panel and the booking windows. It is hidden, not erased: it stays in Documents/Projects.json, what was booked for it stays in your calendar, and View > Removed projects puts it back.`,
            ok: 'Remove project',
            cancel: 'Keep it',
          });
          if (!sure || !(await patch(p.uid, { removed: true }))) return;
          shell.toast(`“${p.name}” was removed. View > Removed projects puts it back.`);
          view = { kind: from };
          draw();
        }, signal);
        head = h('div', { class: 'proj-head' },
          h('div', { class: 'proj-line' }, p.finished ? null : star(p), h('h2', { class: 'proj-title' }, p.name), siteLink(p)),
          p.finished ? h('p', { class: 'hint' }, 'Finished. Bring it back to book things for it again.') : null,
          p.notes ? h('p', { class: 'proj-notes-full' }, p.notes) : null,
          h('div', { class: 'row-buttons' }, edit, finish, remove),
          p.finished ? null : actionButtons(p));
      }
      body.replaceChildren(
        h('div', { class: 'proj-page' },
          backBtn, head,
          h('h3', {}, 'Coming up'),
          coming.length
            ? h('ul', { class: 'proj-entries' }, ...coming.map(c => entryRow(c.event, dayWord(c.next, today()), p, true)))
            : h('p', { class: 'hint' }, p.finished ? 'Nothing booked.' : 'Nothing booked. Use a button above to add something to the calendar.'),
          h('h3', {}, 'Log'),
          past.length
            ? h('ul', { class: 'proj-entries' }, ...past.map(e => entryRow(e, dayLabel(e.date, true), p, false)))
            : h('p', { class: 'hint' }, 'Past entries and their notes appear here, newest first.')));
    }

    function drawSettings(): void {
      busyForm = true;
      let actions = [...settings.actions];
      const timeIn = h('input', { type: 'time', class: 'field', value: settings.time, 'aria-label': 'Default time' });
      const hoursIn = h('input', { type: 'number', class: 'field', min: 0.25, max: 24, step: 0.25, value: settings.hours ? String(settings.hours) : '', placeholder: 'none', 'aria-label': 'Default hours' });
      const daySel = h('select', { class: 'field', 'aria-label': 'Default day' }, h('option', { value: 'today' }, 'Today'), h('option', { value: 'tomorrow' }, 'Tomorrow'));
      daySel.value = settings.day;
      const remindSel = h('select', { class: 'field', 'aria-label': 'Default reminder' }, ...REMIND_CHOICES.map(([v, l]) => h('option', { value: v }, l)));
      remindSel.value = String(settings.remind);
      const list = h('ol', { class: 'proj-action-list' });
      const listProblem = h('p', { class: 'dialog-problem', role: 'alert' });
      const newIn = h('input', { type: 'text', class: 'field', maxlength: 40, 'aria-label': 'New button name', placeholder: 'such as Write the blog post' });
      const addAct = h('button', { type: 'button', class: 'btn' }, 'Add button');
      const problem = h('p', { class: 'dialog-problem', role: 'alert' });
      const save = h('button', { type: 'button', class: 'btn primary' }, 'Save settings');
      const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
      const reset = h('button', { type: 'button', class: 'btn' }, 'Back to the defaults');
      const shape = () => JSON.stringify([timeIn.value, hoursIn.value, daySel.value, remindSel.value, actions]);
      const start = shape();
      formChanged = () => shape() !== start || newIn.value.trim() !== '';
      for (const input of [timeIn, hoursIn, daySel, remindSel, newIn]) {
        on(input, 'input', markForm, signal);
        on(input, 'change', markForm, signal);
      }

      const paintActions = (focusKey?: string) => {
        list.replaceChildren(...actions.map((a, i) => {
          const name = h('input', { type: 'text', class: 'field', value: a, maxlength: 40, 'aria-label': `Button ${i + 1} name`, 'data-key': `name-${i}` });
          on(name, 'change', () => {
            const why = actionProblem(actions, name.value, i);
            listProblem.textContent = why ?? '';
            if (why) name.value = actions[i];
            else actions[i] = name.value.trim();
          }, signal);
          const up = h('button', { type: 'button', class: 'tool', 'aria-label': `Move “${a}” up`, 'data-key': `up-${i}`, disabled: i === 0 }, '▲');
          const down = h('button', { type: 'button', class: 'tool', 'aria-label': `Move “${a}” down`, 'data-key': `down-${i}`, disabled: i === actions.length - 1 }, '▼');
          // Kept pressable on the last button, so pressing it says why it stays.
          const remove = h('button', { type: 'button', class: 'tool wide', 'aria-label': `Remove “${a}”`, 'data-key': `rm-${i}` }, 'Remove');
          on(up, 'click', () => (actions = moveAction(actions, i, -1), paintActions(i - 1 > 0 ? `up-${i - 1}` : `down-${i - 1}`)), signal);
          on(down, 'click', () => (actions = moveAction(actions, i, 1), paintActions(i + 1 < actions.length - 1 ? `down-${i + 1}` : `up-${i + 1}`)), signal);
          on(remove, 'click', () => {
            const next = removeAction(actions, i);
            if (!next) return void (listProblem.textContent = 'Keep at least one button: it is how a project gets into the calendar.');
            actions = next;
            listProblem.textContent = '';
            paintActions(`rm-${Math.min(i, actions.length - 1)}`);
          }, signal);
          return h('li', { class: 'proj-action-item' }, name, up, down, remove);
        }));
        if (focusKey) list.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus();
      };
      /** Adds the typed button name; false (and why, under the list) when it cannot be added. */
      const addOne = (): boolean => {
        if (actions.length >= MAX_ACTIONS) {
          listProblem.textContent = `${MAX_ACTIONS} buttons at most. Remove one first.`;
          return false;
        }
        const why = actionProblem(actions, newIn.value);
        listProblem.textContent = why ?? '';
        if (why) return false;
        actions.push(newIn.value.trim());
        newIn.value = '';
        paintActions();
        newIn.focus();
        return true;
      };
      on(addAct, 'click', () => void addOne(), signal);
      on(newIn, 'keydown', (e: KeyboardEvent) => e.key === 'Enter' && (e.preventDefault(), addOne()), signal);
      on(reset, 'click', () => {
        const d = cleanSettings({});
        timeIn.value = d.time;
        hoursIn.value = '';
        daySel.value = d.day;
        remindSel.value = String(d.remind);
        actions = [...d.actions];
        paintActions();
      }, signal);
      const saveSettings = async () => {
        if (!isTime(timeIn.value)) return void (problem.textContent = 'Choose a default time.');
        const hours = hoursIn.value.trim() ? Number(hoursIn.value) : 0;
        if (!Number.isFinite(hours) || hours < 0 || (hours > 0 && hours < 0.25) || hours > 24) return void (problem.textContent = 'Default hours: a number from 0.25 to 24, or leave it empty.');
        // A button name typed but not yet added is added now, or Save stops and says why it cannot be.
        if (newIn.value.trim() && !addOne()) return void (problem.textContent = 'The new button name was not added: see above.');
        const next = cleanSettings({ time: timeIn.value, hours, day: daySel.value, remind: Number(remindSel.value), actions });
        save.disabled = true;
        try {
          let keep: 'mine' | 'theirs' | undefined;
          for (;;) {
            try {
              settings = await keepSettings(shell.fs, settings, next, keep);
              break;
            } catch (error) {
              if (!(error instanceof SettingsClash) || keep) throw error;
              // Changed in another window too: the person chooses; Cancel leaves the form as it is, nothing saved.
              const answer = await shell.dialogs.ask({
                title: 'Changed in another window',
                text: error.message.replace(/, so your settings were not saved yet\.$/, '.') + ' Which do you want to keep?',
                buttons: [
                  { label: 'Keep mine', value: 'mine' as const, primary: true },
                  { label: 'Keep the other', value: 'theirs' as const },
                  { label: 'Cancel', value: 'cancel' as const },
                ],
                cancel: 'cancel' as const,
              });
              if (answer === 'cancel') return;
              keep = answer;
            }
          }
          shell.toast('My Projects settings saved.');
          formChanged = null;
          void go({ kind: 'list' });
        } catch (error) {
          await shell.report('Could not save the settings', error);
        } finally {
          save.disabled = false;
        }
      };
      on(save, 'click', () => void saveSettings(), signal);
      saveForm = async () => (await saveSettings(), !formChanged);
      on(cancel, 'click', () => {
        formChanged = null;
        go({ kind: 'list' });
      }, signal);
      paintActions();
      body.replaceChildren(h('div', { class: 'proj-settings' },
        h('h2', { class: 'proj-heading' }, 'Settings'),
        h('p', { class: 'hint' }, 'What a button fills in when it opens. Each window can still change any of it.'),
        h('div', { class: 'proj-settings-grid' },
          h('label', { class: 'form-row' }, 'Default time ', timeIn),
          h('label', { class: 'form-row' }, 'Default hours (empty: no end time) ', hoursIn),
          h('label', { class: 'form-row' }, 'Default day ', daySel),
          h('label', { class: 'form-row' }, 'Default reminder ', remindSel)),
        h('h3', {}, 'Buttons on every project'),
        h('p', { class: 'hint' }, '“Add to calendar” books the project by its name; any other button books “Button: project”.'),
        list, listProblem,
        h('div', { class: 'proj-add-action' }, newIn, addAct),
        problem,
        h('div', { class: 'row-buttons' }, save, cancel, reset)));
    }

    /** Goes to another view; typing not yet saved in an open form is asked about first. */
    async function go(next: View): Promise<void> {
      if (!(await leaveForm())) return;
      view = next;
      draw();
      body.scrollTop = 0;
    }

    // ---- Booking ---------------------------------------------------------------------------------------------------
    async function saveEntry(entry: CalEvent): Promise<void> {
      try {
        events = await calendar.change(list => [...list, entry]);
      } catch (error) {
        // The server may have taken it before its answer was lost: the calendar is read again before anything is
        // said, so the row shows what the file holds and "save again" never books it twice.
        const now = await calendar.load().catch(() => null);
        if (now) events = now;
        if (!now?.some(e => e.uid === entry.uid)) {
          await saveFailed('Could not save the calendar', 'The calendar', error);
          if (now && !busyForm) draw();
          return;
        }
      }
      shell.toast(`In the calendar: ${dayWord(entry.date, today())}, ${timeLabel(entry)} · ${entry.title}`, { label: 'Open Calendar', run: () => void shell.openApp('calendar', dayArg(entry.date)) });
      if (!busyForm) draw();
    }

    async function book(p: Project, action: string): Promise<void> {
      const entry = await askEntry(shell, { settings, heading: action, title: entryTitle(action, p), project: p });
      if (entry) await saveEntry(entry);
    }

    async function contactNames(): Promise<string[]> {
      try {
        const text = await shell.fs.readText(CONTACTS_PATH);
        return [...new Set(parseVcf(text).map(c => c.name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)).slice(0, 500);
      } catch {
        return [];
      }
    }

    async function appointment(p?: Project): Promise<void> {
      const active = sortProjects(projects.filter(x => !x.removed && (!x.finished || x.uid === p?.uid)));
      const entry = await askEntry(shell, { settings, heading: 'Appointment', project: p, appointment: { projects: active, people: await contactNames() } });
      if (entry) await saveEntry(entry);
    }

    async function addProject(): Promise<void> {
      if (!(await leaveForm())) return;
      const name = h('input', { type: 'text', class: 'field', maxlength: 200, 'aria-label': 'Name', autocomplete: 'off' });
      const site = h('input', { type: 'text', class: 'field', maxlength: 500, 'aria-label': 'Site', placeholder: 'optional, such as example.com', autocomplete: 'off' });
      const notes = h('textarea', { class: 'field', rows: 3, maxlength: 20000, 'aria-label': 'Notes' });
      const ok = await shell.dialogs.ask<boolean>({
        title: 'Add project',
        body: h('div', {}, h('label', { class: 'form-row' }, 'Name ', name), h('label', { class: 'form-row' }, 'Site (optional) ', site), h('label', { class: 'form-row' }, 'Notes ', notes)),
        buttons: [{ label: 'Add', value: true, primary: true }, { label: 'Cancel', value: false }],
        cancel: false,
        primaryEnabled: () => name.value.trim().length > 0,
        focus: () => name,
      });
      if (!ok || !name.value.trim()) return;
      const p = newProject(name.value, site.value, notes.value);
      if (await changeProjects(list => [...list, p], list => list.some(x => x.uid === p.uid))) {
        if (view.kind !== 'list') view = { kind: 'list' };
        draw();
        body.querySelector<HTMLElement>(`[data-key="open-${p.uid}"]`)?.focus();
      }
    }

    // Another window or device changed the projects or the calendar (both are in Documents).
    // A file that reads as what is shown already (this window's own save, the other file in Documents changing) is not
    // drawn again: with a long list that would rebuild every row.
    // Once the day has turned, though, it is drawn again, so "Tomorrow" becomes "Today".
    const same = (a: unknown, b: unknown) => drawnDay === today() && JSON.stringify(a) === JSON.stringify(b);
    const refresh = (apply: () => void) => {
      apply();
      if (!busyForm) draw();
    };
    const dayTurn = window.setInterval(() => drawnDay !== today() && !busyForm && draw(), 60000);
    signal.addEventListener('abort', () => clearInterval(dayTurn), { once: true });
    file.watch(shell.changes, signal, list => !same(list, projects) && refresh(() => (projects = list)));
    calendar.watch(shell.changes, signal, list => !same(list, events) && refresh(() => (events = list)));

    /**
     * Projects.json is damaged: says so and offers a way out. Starting again keeps the damaged copy beside it (nothing
     * is lost) and writes in its place the projects that could still be read. Closing leaves the file as it is.
     * True when the list was started again and loaded.
     */
    async function setDamagedAside(error: ProjectsDamaged): Promise<boolean> {
      const again = await shell.dialogs.ask({
        title: 'My Projects cannot read its list',
        text: `${error.message} You can open it in Light Notes to look, or start again: the damaged copy is kept beside it in Documents under another name, and the projects that can still be read are kept.`,
        buttons: [{ label: 'Start again', value: true, primary: true }, { label: 'Close', value: false }],
        cancel: false,
      });
      if (!again) return false;
      try {
        const entry = await shell.fs.stat(PROJECTS_PATH);
        if (!entry || entry.kind !== 'file') throw new FsError('Projects.json is not there any more, so nothing was changed. Open My Projects again.');
        const text = await shell.fs.readText(PROJECTS_PATH);
        const keptAs = await keepDamaged(shell.fs, PROJECTS_PATH, text, false);
        const mended = mendProjects(text);
        // Only over the copy just read: one another window saved meanwhile is not replaced.
        await shell.fs.writeText(PROJECTS_PATH, writeProjects(mended, null), { replacing: entry.id });
        await loadAll();
        shell.toast(`The damaged list is kept as ${keptAs.slice(keptAs.lastIndexOf('/') + 1)} in Documents. ${mended.length === 1 ? '1 project' : `${mended.length} projects`} could still be read.`);
        return true;
      } catch (failed) {
        await shell.report('Could not start the list again', failed);
        return false;
      }
    }

    /** "project:<uid>" (from the Panel's Focus tile) opens that project's page. */
    const openArg = (a: string | undefined) => {
      const uid = a?.startsWith('project:') ? a.slice(8) : '';
      if (uid && find(uid)) go({ kind: 'project', uid, from: 'list' });
    };
    app.onReopen(a => openArg(a));

    try {
      await loadAll();
    } catch (error) {
      if (!(error instanceof ProjectsDamaged) || !(await setDamagedAside(error))) {
        if (!(error instanceof ProjectsDamaged)) await shell.report('Could not open My Projects', error);
        app.close();
        return;
      }
    }
    draw();
    openArg(arg);
  },
};
