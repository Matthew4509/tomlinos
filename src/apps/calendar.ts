// Calendar: a month to look at, the chosen day's events beside it, and a form to add or change one. Events are kept
// in Documents/Calendar.ics (a standard calendar file: download it into a phone or another calendar program, or
// open any .ics file here). Every change reads the file again first and changes only that one event, so two open
// windows or devices never undo each other's other events. Reminders appear as notifications while the desktop is open.
// The month is one keyboard stop: arrow keys move the day, Enter or a double-click adds an event on it.
//
// Beside the person's own events: other calendars subscribed to by their link (read-only, fetched by the server on a
// schedule and on demand) and the public and school holidays for a chosen place, each in its own colour with a tick to
// show or hide it (calendar-sources.ts). File > Import adds the events of another .ics file and says what happened to
// each; File > Export saves this calendar as an .ics file, line for line.
import { css, h, on, svg } from '../core/dom.ts';
import { FsError } from '../fs/errors.ts';
import { baseName } from '../fs/names.ts';
import { COUNTRIES, regionOf, schoolNote, schoolYears } from '../core/holidays.ts';
import { daysBetween, weekdayOf } from '../core/dates.ts';
import { addDays, addMonths, calendarName, dateKey, dayLabel, eventsShownByDay, eventsShownOn, everyOf, importEvents, icsWhole, importSummary, isDate, isOverride, isTime, monthCells, occursOn, parseIcs, showingStart, timeLabel, weekdayNames, weekdaysOf, writeIcs, type CalEvent, type ImportReport, type Repeat } from '../core/ical.ts';
import { ServiceApi } from '../net/service.ts';
import { writeChosen } from '../shell/docwindow.ts';
import { pickFile, pickSave, type FileTypeChoice } from '../shell/filepicker.ts';
import { changeFile, keepDamaged } from '../shell/jsonfile.ts';
import { classicBar, type BarItem } from '../shell/menubar.ts';
import { MAX_RECORD_FILE, decodeText, recordFile } from '../shell/recordfile.ts';
import { formBusy } from '../shell/formbusy.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { helpMenu } from './classic-menus.ts';
import { CALENDAR_PATH, REMIND_CHOICES, dayOfArg, repeatLabel, repeatSkipHint, weekdayName } from './calendar-words.ts';
import { changeAll, changeLater, changeShowing, withoutEvent, withoutLater, withoutShowing, type Scope } from './calendar/repeats.ts';
import { findEvents } from './calendar/find.ts';
import { blocksOn, hourLabel, slotLabel, weekOf, type CalView } from './calendar/time.ts';
import { toolIcon } from '../shell/toolicons.ts';
import { COLOURS, MAX_SUBSCRIPTIONS, REFRESH_CHOICES, SETTINGS_PATH, SUBSCRIPTIONS_FOLDER, applyRefreshes, colourValue, fetchLink, fetchedLabel, keepFetched, holidayNotes, isDue, linkSite, normaliseLink, publicEvents, readSettings, schoolEvents, settingsDamaged, writeSettings, yearsAround, type CalendarSettings, type LinkFetched, type RefreshOutcome, type Subscription } from './calendar-sources.ts';

export { CALENDAR_PATH, withoutEvent };

const REPEATS: Array<[Repeat, string]> = [['none', 'Does not repeat'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year']];
const REMINDS = REMIND_CHOICES;
const ICS_TYPES: FileTypeChoice[] = [{ label: 'Calendar file', ext: ['ics'] }];
/** How often the window looks for subscriptions due a refresh while it is open. */
const CHECK_EVERY_MS = 5 * 60_000;

/** The same date `n` months on (back when below 0), or that month's last day when it is shorter (31 Jan -> 28 Feb). */
export function monthOn(day: string, n: number): string {
  const [y, m] = addMonths(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, n);
  return dateKey(new Date(y, m, Math.min(Number(day.slice(8)), new Date(y, m + 1, 0).getDate())));
}

/** Where a shown event comes from. */
interface Source {
  id: string;
  kind: 'own' | 'sub' | 'public' | 'school';
  name: string;
  colour: string;
  /** For a subscription: its site only (the link itself can be a secret). */
  site?: string;
}

/** Steps for finding a calendar's link, shown in Add a calendar and in Help. */
export const LINK_HELP: Array<[string, string[]]> = [
  ['Google Calendar', [
    'Open Google Calendar on a computer (the phone app does not show the link).',
    'Choose the cog at the top, then Settings.',
    'On the left, under “Settings for my calendars”, choose the calendar.',
    'Choose Integrate calendar, then copy “Secret address in iCal format”.',
    'Keep that address private: anyone who has it can see the calendar. If it gets out, choose Reset there.',
  ]],
  ['Outlook.com and Microsoft 365', ['Settings > Calendar > Shared calendars > Publish a calendar. Choose the calendar and “Can view all details”, then Publish, and copy the ICS link.']],
  ['Apple iCloud', ['In the Calendar app, share the calendar as a Public Calendar and copy its link (it starts webcal://).']],
];

export const calendarApp: AppDef = {
  ...APPS.calendar,
  async launch(app, given) {
    const shell = app.shell;
    // Another app (My Projects) may ask for a day rather than a file: the person's own calendar, open on that day.
    const openDay = dayOfArg(given);
    const arg = openDay ? undefined : given;
    const file = recordFile(shell.fs, arg ?? CALENDAR_PATH, parseIcs, writeIcs);
    app.root.classList.add('calendar-app');
    if (arg) app.setTitle(`${baseName(arg)} - Calendar`);
    const api = shell.account ? new ServiceApi(shell.account.api.base, 'calendar') : null;

    let events: CalEvent[] = [];
    let settings: CalendarSettings = readSettings(null);
    /** Each subscription's events, from its last copy. */
    const subEvents = new Map<string, CalEvent[]>();
    const sourceOf = new WeakMap<CalEvent, Source>();
    /** Holidays by kind, region and year, worked out once. */
    const holidayCache = new Map<string, CalEvent[]>();
    const refreshing = new Set<string>();
    let locked = false;
    shell.lockChanged.on(l => (locked = l), app.signal);

    /** Today here, worked out each time it is needed: the window may stay open past midnight. */
    const todayKey = () => dateKey(new Date());
    /** The day the month last marked as today. */
    let markedToday = todayKey();
    let chosen = markedToday;
    let [year, month] = [new Date().getFullYear(), new Date().getMonth()];
    /** The side panel holds a form: looking at another month must not throw away what is typed in it. */
    let editing = false;
    /** The side panel shows what Find events found (drawn again with any change, until the day is shown). */
    let finding = false;
    /** Month, week or day. */
    let view: CalView = 'month';
    /** In the week and day views, the hour chosen on the chosen day (the one keyboard stop there). */
    let chosenTime = '09:00';
    /** Set while a form is open: whether anything in it differs from what it opened with. */
    let formDirty: (() => boolean) | null = null;
    const isDirty = () => !!formDirty?.();
    /** Set while a save from the form is on its way, until the form has been redrawn after it. */
    let saving: Promise<void> | null = null;
    /** True when it is fine to leave the form (it holds nothing unsaved, or the person chose to discard it). */
    async function leaveForm(): Promise<boolean> {
      // A save on its way is waited for: once saved, nothing is left to lose; if it failed, the form is still there.
      while (saving) await saving;
      if (!isDirty()) return true;
      const ok = await shell.dialogs.confirm({ title: 'Discard your changes?', text: 'This event has changes that are not saved. If you leave, they are lost.', ok: 'Discard', danger: true, cancel: 'Keep editing' });
      if (ok) {
        formDirty = null;
        app.setDirty(false);
      }
      return ok;
    }
    /** Aborted on every redraw of the side panel, so its buttons' listeners never pile up. */
    let sideDraw = new AbortController();
    const fresh = () => {
      sideDraw.abort();
      sideDraw = new AbortController();
      return sideDraw.signal;
    };
    const showMonthOf = (day: string) => [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1];
    if (openDay) {
      chosen = openDay;
      showMonthOf(openDay);
    }

    // ---- The calendars shown ----

    const ownName = arg ? baseName(arg).replace(/\.ics$/i, '') : 'My calendar';
    const ownSource = (): Source => ({ id: 'own', kind: 'own', name: ownName, colour: settings.own.colour });

    function holidaysFor(kind: 'public' | 'school', region: string, y: number): CalEvent[] {
      const k = `${kind}:${region}:${y}`;
      let list = holidayCache.get(k);
      if (!list) {
        list = kind === 'public' ? publicEvents(region, [y]) : schoolEvents(region, [y]).events;
        holidayCache.set(k, list);
      }
      return list;
    }

    /** Every event of every calendar that is shown, each with its source noted. */
    function allShown(): CalEvent[] {
      const out: CalEvent[] = [];
      const put = (list: CalEvent[], src: Source) => {
        for (const e of list) {
          sourceOf.set(e, src);
          out.push(e);
        }
      };
      if (settings.own.shown) put(events, ownSource());
      for (const s of settings.subscriptions) {
        if (s.shown) put(subEvents.get(s.id) ?? [], { id: s.id, kind: 'sub', name: s.name, colour: s.colour, site: linkSite(s.url) });
      }
      const hol = settings.holidays;
      const r = regionOf(hol.region);
      if (r) {
        for (const y of yearsAround(year)) {
          if (hol.publicOn && hol.publicShown) put(holidaysFor('public', r.code, y), { id: 'public', kind: 'public', name: `Public holidays (${r.short})`, colour: hol.publicColour });
          if (hol.schoolOn && hol.schoolShown) put(holidaysFor('school', r.code, y), { id: 'school', kind: 'school', name: `School holidays (${r.short})`, colour: hol.schoolColour });
        }
      }
      return out;
    }

    /** Only the events that can show between two days (a long subscribed calendar is mostly other months). */
    function within(list: CalEvent[], from: string, to: string): CalEvent[] {
      const a = addDays(from, -1);
      const b = addDays(to, 1);
      return list.filter(e => e.repeat !== 'none' || !!e.keep?.rule.length || !!e.keep?.extra?.length || (e.date <= b && (e.endDate ?? e.date) >= a));
    }

    const sourceFor = (e: CalEvent): Source => sourceOf.get(e.of ?? e) ?? ownSource();

    // ---- The window ----

    const title = h('h2', { class: 'cal-month', 'aria-live': 'polite' });
    const prev = h('button', { type: 'button', class: 'tool', 'aria-label': 'Previous month' }, '‹');
    const next = h('button', { type: 'button', class: 'tool', 'aria-label': 'Next month' }, '›');
    const todayBtn = h('button', { type: 'button', class: 'tool wide' }, 'Today');
    const grid = h('div', { class: 'cal-month-grid', role: 'grid', 'aria-label': 'Month' });
    // The week and day views: the days across the top (with their all-day events), then the hours, which scroll.
    const timeHead = h('div', { class: 'cal-time-head', role: 'rowgroup' });
    const timeBody = h('div', { class: 'cal-time-body', role: 'rowgroup' });
    const timeGrid = h('div', { class: 'cal-time-grid', role: 'grid', 'aria-label': 'Week', hidden: true }, timeHead, timeBody);
    const side = h('div', { class: 'cal-side' });
    const list = h('div', { class: 'cal-list', role: 'group', 'aria-label': 'Calendars' });
    const status = h('div', { class: 'cal-status', role: 'status' });
    const findIn = h('input', { type: 'search', class: 'field cal-find', 'aria-label': 'Find events', placeholder: 'Find events', maxlength: 200, autocomplete: 'off', spellcheck: false });

    /** What Previous and Next move by in the view shown. */
    const unit = () => (view === 'month' ? 'month' : view === 'week' ? 'week' : 'day');
    /** The view's one keyboard stop: the chosen day in the month, the chosen hour of it in the week or the day. */
    const stop = () => (view === 'month' ? grid : timeGrid).querySelector<HTMLElement>('[tabindex="0"]');
    const viewPicture = (kind: CalView) => {
      const lines = kind === 'month' ? 'M1.5 7h13M1.5 10.5h13M5.8 4v10.5M10.2 4v10.5' : kind === 'week' ? 'M4.5 4v10.5M6.5 4v10.5M8.5 4v10.5M10.5 4v10.5M12.5 4v10.5' : 'M4.5 7.5h8M4.5 10h8M4.5 12.5h5';
      return svg('svg', { viewBox: '0 0 16 16', width: 16, height: 16, class: `ti ti-view-${kind}`, fill: 'none', stroke: 'currentColor', 'stroke-width': '1', 'stroke-linecap': 'round', 'aria-hidden': 'true', focusable: 'false' },
        svg('rect', { x: '1.5', y: '1.5', width: '13', height: '13', rx: '1' }), svg('path', { d: 'M1.5 4h13' }), svg('path', { d: lines }));
    };
    const showView = (kind: CalView) => void setView(kind);

    const canAdd = () => !!api;
    const bar = classicBar({
      menus: [
        { label: 'File', items: [
          { label: 'New event', icon: 'new', action: () => void leaveForm().then(ok => ok && edit(null)) },
          { separator: true },
          { label: 'Import from an .ics file...', icon: 'open', action: () => void importFile() },
          { label: 'Export as an .ics file...', icon: 'save-as', action: () => void exportFile() },
          { separator: true },
          { label: 'Close', icon: 'close', action: () => app.close() },
        ] },
        { label: 'Edit', items: [
          { label: 'Find events', icon: 'find', shortcut: 'Ctrl+F', action: () => findIn.focus() },
        ] },
        { label: 'View', items: () => [
          { label: 'Month', checked: () => view === 'month', action: () => showView('month') },
          { label: 'Week', checked: () => view === 'week', action: () => showView('week') },
          { label: 'Day', checked: () => view === 'day', action: () => showView('day') },
          { separator: true },
          { label: 'Today', action: () => void leaveForm().then(ok => ok && choose(todayKey(), true)) },
          { label: `Previous ${unit()}`, icon: 'back', action: () => shift(-1) },
          { label: `Next ${unit()}`, icon: 'forward', action: () => shift(1) },
        ] },
        { label: 'Calendars', items: () => [
          { label: 'Add a calendar by its link...', enabled: canAdd, action: () => void addSubscription() },
          { label: 'Public and school holidays...', icon: 'settings', action: () => void holidaySettings() },
          { separator: true },
          { label: 'Refresh subscribed calendars', icon: 'refresh', enabled: () => !!api && settings.subscriptions.length > 0, action: () => void refreshAll(true) },
          { separator: true },
          ...calendarTicks(),
          ...(settings.subscriptions.length ? [{ separator: true }, { label: 'Calendar settings', submenu: () => settings.subscriptions.map(s => ({ label: `${s.name}...`, action: () => void subscriptionSettings(s.id) })) }] : []),
        ] },
        helpMenu(shell, [{ label: 'Finding a calendar’s link', icon: 'help', action: () => void linkHelp() }], app),
      ],
      tools: [
        { id: 'new', label: 'New event', icon: 'new', action: () => void leaveForm().then(ok => ok && edit(null)) },
        '|',
        { id: 'import', label: 'Import from an .ics file', icon: 'open', action: () => void importFile() },
        { id: 'export', label: 'Export as an .ics file', icon: 'save-as', action: () => void exportFile() },
        '|',
        { id: 'refresh', label: 'Refresh subscribed calendars', icon: 'refresh', enabled: () => !!api && settings.subscriptions.length > 0, action: () => void refreshAll(true) },
        { id: 'holidays', label: 'Public and school holidays', icon: 'settings', action: () => void holidaySettings() },
        '|',
        { id: 'month', label: 'Month', picture: () => viewPicture('month'), pressed: () => view === 'month', action: () => showView('month') },
        { id: 'week', label: 'Week', picture: () => viewPicture('week'), pressed: () => view === 'week', action: () => showView('week') },
        { id: 'day', label: 'Day', picture: () => viewPicture('day'), pressed: () => view === 'day', action: () => showView('day') },
        '|',
        { widget: h('label', { class: 'cal-search' }, toolIcon('find'), findIn) },
      ],
    }, { layer: shell.menus, signal: app.signal, scope: app.root, label: 'Calendar menu bar', doc: () => stop() });

    // The list of calendars shows on the left but comes after the month for the keyboard: Tab goes from the month's
    // buttons to its days first.
    app.root.append(bar.el, h('div', { class: 'toolbar' }, prev, next, todayBtn, title), h('div', { class: 'cal-main with-list' }, grid, timeGrid, list, side), status);
    on(app.root, 'keydown', (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        findIn.focus();
        findIn.select();
      }
    }, app.signal);

    function calendarTicks(): BarItem[] {
      const items: BarItem[] = [{ label: ownName, checked: () => settings.own.shown, action: () => void toggle('own') }];
      for (const s of settings.subscriptions) items.push({ label: s.name, checked: () => s.shown, action: () => void toggle(s.id) });
      if (regionOf(settings.holidays.region)) {
        if (settings.holidays.publicOn) items.push({ label: 'Public holidays', checked: () => settings.holidays.publicShown, action: () => void toggle('public') });
        if (settings.holidays.schoolOn) items.push({ label: 'School holidays', checked: () => settings.holidays.schoolShown, action: () => void toggle('school') });
      }
      return items;
    }


    function drawMonth(): void {
      title.textContent = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      const rows: Node[] = [h('div', { class: 'cal-row', role: 'row' }, ...weekdayNames('short').map(n => h('span', { class: 'cal-dow', role: 'columnheader' }, n)))];
      const days = monthCells(year, month);
      const today = (markedToday = todayKey());
      const byDay = eventsShownByDay(within(allShown(), dateKey(days[0]), dateKey(days[days.length - 1])), days.map(dateKey));
      for (let w = 0; w < 6; w++) {
        rows.push(h('div', { class: 'cal-row', role: 'row' }, ...days.slice(w * 7, w * 7 + 7).map(d => {
          const key = dateKey(d);
          const list = byDay.get(key) ?? [];
          return h('div', {
            role: 'gridcell', tabindex: key === chosen ? 0 : -1,
            class: `cal-cell${d.getMonth() !== month ? ' other' : ''}${key === today ? ' today' : ''}${key === chosen ? ' chosen' : ''}${list.length ? ' busy' : ''}`,
            'aria-selected': String(key === chosen), 'aria-current': key === today ? 'date' : null,
            'aria-label': `${d.toLocaleDateString(undefined, { dateStyle: 'full' })}${list.length ? `, ${list.length} event${list.length === 1 ? '' : 's'}` : ''}`,
            'data-day': key,
          }, h('span', { class: 'cal-num', 'aria-hidden': 'true' }, d.getDate()),
          ...list.slice(0, 3).map(e => coloured(h('span', { class: 'cal-chip', 'aria-hidden': 'true' }, `${e.start ? e.start + ' ' : ''}${e.title}`), sourceFor(e))),
          list.length > 3 ? h('span', { class: 'cal-more', 'aria-hidden': 'true' }, `+${list.length - 3} more`) : null);
        })));
      }
      grid.replaceChildren(...rows);
      drawStatus();
    }

    function coloured<T extends HTMLElement>(el: T, src: Source): T {
      css(el, { '--cal': colourValue(src.colour) });
      return el;
    }

    /** Under the month: what is not known for the year shown (school dates, a day not announced yet), and failed refreshes. */
    function drawStatus(): void {
      const lines = holidayNotes(settings.holidays, year);
      const failed = settings.subscriptions.filter(s => s.problem);
      if (failed.length) lines.push(`${failed.map(s => s.name).join(', ')} could not be refreshed; the last copy is shown.`);
      status.replaceChildren(...lines.map(l => h('p', {}, l)));
      status.hidden = !lines.length;
    }

    function drawList(): void {
      const now = Date.now();
      const row = (id: string, name: string, colour: string, shown: boolean, detail: string, problem = '', settingsOf?: () => void) => {
        const tick = h('input', { type: 'checkbox', checked: shown, 'aria-label': `Show ${name}` });
        tick.addEventListener('change', () => void toggle(id));
        const label = settingsOf
          ? h('button', { type: 'button', class: 'cal-list-name link', title: `Settings for ${name}` }, name)
          : h('span', { class: 'cal-list-name' }, name);
        if (settingsOf) label.addEventListener('click', settingsOf);
        return h('div', { class: 'cal-list-row', 'data-calendar': id },
          tick, coloured(h('span', { class: 'cal-swatch', 'aria-hidden': 'true' }), { id, kind: 'own', name, colour }),
          h('span', { class: 'cal-list-text' }, label,
            detail ? h('span', { class: 'hint' }, detail) : null,
            problem ? h('span', { class: 'hint cal-problem' }, `Could not refresh: ${problem}`) : null));
      };
      const rows: Node[] = [h('h3', {}, 'Calendars'), row('own', ownName, settings.own.colour, settings.own.shown, '')];
      for (const s of settings.subscriptions) {
        rows.push(row(s.id, s.name, s.colour, s.shown, `Read-only · ${refreshing.has(s.id) ? 'Refreshing...' : fetchedLabel(s, now)}`, s.problem, () => void subscriptionSettings(s.id)));
      }
      const r = regionOf(settings.holidays.region);
      if (r && settings.holidays.publicOn) rows.push(row('public', `Public holidays (${r.short})`, settings.holidays.publicColour, settings.holidays.publicShown, 'Read-only', '', () => void holidaySettings()));
      if (r && settings.holidays.schoolOn) rows.push(row('school', `School holidays (${r.short})`, settings.holidays.schoolColour, settings.holidays.schoolShown, 'Read-only', '', () => void holidaySettings()));
      const add = h('button', { type: 'button', class: 'btn' }, 'Add by link...');
      add.disabled = !api;
      add.title = api ? 'Subscribe to a Google, Outlook, Apple or other calendar by its iCal link' : 'Needs the desktop’s server: sign in to a desktop kept on a server';
      add.addEventListener('click', () => void addSubscription());
      const hol = h('button', { type: 'button', class: 'btn' }, 'Holidays...');
      hol.addEventListener('click', () => void holidaySettings());
      rows.push(h('div', { class: 'row-buttons' }, add, hol));
      list.replaceChildren(...rows);
      bar.refresh();
    }

    function drawDay(focusAfter = false): void {
      const signal = fresh();
      editing = false;
      finding = false;
      formDirty = null;
      app.setDirty(false);
      const [y, m, d] = chosen.split('-').map(Number);
      const rows = eventsShownOn(within(allShown(), chosen, chosen), chosen).map(e => {
        const src = sourceFor(e);
        const b = coloured(h('button', { type: 'button', class: `cal-event${src.kind === 'own' ? '' : ' other-calendar'}` },
          h('span', { class: 'cal-event-time' }, timeLabel(e)),
          h('span', { class: 'cal-event-title' }, e.title),
          e.where ? h('span', { class: 'hint' }, e.where) : null,
          e.repeat !== 'none' ? h('span', { class: 'hint' }, repeatLabel(e)) : null,
          src.kind === 'own' ? null : h('span', { class: 'hint' }, src.name)), src);
        b.addEventListener('click', () => openEvent(e, chosen), { signal });
        return b;
      });
      const add = h('button', { type: 'button', class: 'btn' }, 'Add an event on this day');
      add.addEventListener('click', () => edit(null), { signal });
      side.replaceChildren(
        h('h3', {}, new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })),
        ...(rows.length ? rows : [h('p', { class: 'hint' }, 'Nothing on this day.')]),
        add,
      );
      if (focusAfter) stop()?.focus();
    }

    /** The side panel drawn again after a change from elsewhere: what it shows stays (a form being filled in, what was found). */
    function sideAgain(): void {
      if (editing) return;
      if (finding) drawFound();
      else drawDay();
    }

    /** An event opened from the day `day` it shows on: its own form, or what a read-only one says. */
    function openEvent(e: CalEvent, day: string): void {
      const src = sourceFor(e);
      if (src.kind === 'own') edit(e, { day: showingStart(e, day) ?? day });
      else viewEvent(e, src);
    }

    /** The view shown (month, week or day), its title and what Previous and Next say. */
    function drawView(): void {
      grid.hidden = view !== 'month';
      timeGrid.hidden = view === 'month';
      prev.setAttribute('aria-label', `Previous ${unit()}`);
      next.setAttribute('aria-label', `Next ${unit()}`);
      if (view === 'month') drawMonth();
      else drawTime();
    }

    /** Each drawn event of the week or day, with the day it was drawn on. */
    let drawnEvents = new WeakMap<Element, [CalEvent, string]>();
    const HOUR_PX = 40;

    function drawTime(): void {
      showMonthOf(chosen);
      const days = view === 'week' ? weekOf(chosen) : [chosen];
      const today = (markedToday = todayKey());
      const said = (day: string, o: Intl.DateTimeFormatOptions) => {
        const [y, m, d] = day.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString(undefined, o);
      };
      title.textContent = view === 'week'
        ? `${said(days[0], { day: 'numeric', month: 'short' })} – ${said(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}`
        : said(chosen, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      timeGrid.setAttribute('aria-label', view === 'week' ? 'Week' : 'Day');
      css(timeGrid, { '--days': String(days.length) });
      const byDay = eventsShownByDay(within(allShown(), days[0], days[days.length - 1]), days);
      const laid = new Map(days.map(d => [d, blocksOn(byDay.get(d) ?? [], d)]));
      drawnEvents = new WeakMap();
      const drawn = <T extends HTMLElement>(el: T, e: CalEvent, day: string): T => {
        drawnEvents.set(el, [e, day]);
        return coloured(el, sourceFor(e));
      };
      const place = <T extends HTMLElement>(el: T, row: number | string, col: number): T => {
        css(el, { 'grid-row': String(row), 'grid-column': String(col) });
        return el;
      };
      const mark = (d: string) => `${d === today ? ' today' : ''}${d === chosen ? ' chosen-day' : ''}`;
      timeHead.replaceChildren(
        h('div', { class: 'cal-row', role: 'row' }, place(h('span', { class: 'cal-time-corner', role: 'columnheader' }, h('span', { class: 'sr-only' }, 'Time')), 1, 1),
          ...days.map((d, i) => place(h('span', { role: 'columnheader', class: `cal-time-dow${mark(d)}`, 'data-day': d, 'aria-current': d === today ? 'date' : null, title: view === 'week' ? 'Show this day' : null },
            `${said(d, { weekday: 'short' })} `, h('span', { class: 'cal-num' }, Number(d.slice(8)))), 1, i + 2))),
        h('div', { class: 'cal-row', role: 'row' }, place(h('span', { class: 'cal-time-label', role: 'rowheader' }, 'All day'), 2, 1),
          ...days.map((d, i) => {
            const all = laid.get(d)!.allDay;
            return place(h('div', { role: 'gridcell', class: `cal-allday${mark(d)}`, 'data-day': d, 'aria-label': `${said(d, { weekday: 'long', day: 'numeric', month: 'long' })}, all day${all.length ? `: ${all.map(e => e.title).join(', ')}` : ''}` },
              ...all.map(e => drawn(h('span', { class: 'cal-chip cal-tchip', 'aria-hidden': 'true', title: `${timeLabel(e)}: ${e.title}` }, `${e.start ? `${e.start} ` : ''}${e.title}`), e, d))), 2, i + 2);
          })),
      );
      const rows: HTMLElement[] = [];
      const stopHour = Number(chosenTime.slice(0, 2));
      for (let hour = 0; hour < 24; hour++) {
        const time = hourLabel(hour);
        rows.push(h('div', { class: 'cal-row', role: 'row' }, place(h('span', { class: 'cal-time-label', role: 'rowheader' }, time), hour + 1, 1),
          ...days.map((d, i) => {
            const isStop = d === chosen && hour === stopHour;
            const busy = laid.get(d)!.timed.filter(b => b.from < (hour + 1) * 60 && Math.max(b.to, b.from + 30) > hour * 60);
            return place(h('div', {
              role: 'gridcell', tabindex: isStop ? 0 : -1, class: `cal-slot${mark(d)}${isStop ? ' chosen' : ''}`, 'data-day': d, 'data-time': time,
              'aria-selected': String(isStop),
              'aria-label': `${slotLabel(d, time)}${busy.length ? `, ${busy.map(b => `${b.event.title} ${timeLabel(b.event)}`).join(', ')}` : ''}`,
            }), hour + 1, i + 2);
          })));
      }
      const columns = days.map((d, i) => place(h('div', { class: 'cal-time-col', 'aria-hidden': 'true' }, ...laid.get(d)!.timed.map(b => {
        const e = b.event;
        const el = drawn(h('div', { class: `cal-tevent${sourceFor(e).kind === 'own' ? '' : ' other-calendar'}`, title: `${timeLabel(e)}: ${e.title}${e.where ? ` (${e.where})` : ''}` },
          h('span', { class: 'cal-tevent-time' }, timeLabel(e)), h('span', { class: 'cal-tevent-title' }, e.title)), e, d);
        css(el, { top: `${(b.from / 1440) * 100}%`, height: `${(Math.max(b.to - b.from, 30) / 1440) * 100}%`, left: `${(b.col / b.cols) * 100}%`, width: `${100 / b.cols}%` });
        return el;
      })), '1 / span 24', i + 2));
      timeBody.replaceChildren(...rows, ...columns);
      drawStatus();
    }

    function draw(focusAfter = false): void {
      drawView();
      drawDay(focusAfter);
    }

    /** Shows the month, the week or the day, on the day chosen. */
    function setView(kind: CalView): void {
      const was = view;
      view = kind;
      drawView();
      if (kind !== 'month' && was === 'month') timeBody.scrollTop = Math.max(0, (Number(chosenTime.slice(0, 2)) - 1) * HOUR_PX);
      bar.refresh();
    }

    /** An event from a read-only calendar: what it says, and where to change it. */
    function viewEvent(e: CalEvent, src: Source): void {
      const signal = fresh();
      const back = h('button', { type: 'button', class: 'btn' }, 'Back to the day');
      back.addEventListener('click', () => drawDay(true), { signal });
      // Escape goes back to the day, as it leaves the form (nothing can be changed here, so nothing is asked).
      side.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        drawDay(true);
      }, { signal });
      const facts: Array<[string, string]> = [['When', timeLabel(e)]];
      if (e.repeat !== 'none') facts.push(['Repeats', repeatLabel(e)]);
      if (e.where) facts.push(['Where', e.where]);
      if (e.notes) facts.push(['Notes', e.notes]);
      const where = src.kind === 'sub'
        ? `Read-only: this event comes from “${src.name}”${src.site ? ` (${src.site})` : ''}. Change it there; the change shows here at the next refresh.`
        : `Read-only: from the ${src.name.toLowerCase()}, worked out by the Calendar. Check with your employer or school for days that matter.`;
      side.replaceChildren(
        h('h3', {}, e.title),
        h('dl', { class: 'person-facts' }, ...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
        coloured(h('p', { class: 'hint cal-readonly' }, where), src),
        h('div', { class: 'row-buttons' }, back),
      );
      back.focus();
    }

    /** `form`: the open form, locked while the save runs (it is drawn again after it, which would wipe typing). */
    async function save(apply: (list: CalEvent[]) => CalEvent[], busy: HTMLButtonElement[], form?: HTMLElement): Promise<boolean> {
      const unlock = form ? formBusy(form) : () => {};
      for (const b of busy) b.disabled = true;
      try {
        events = await file.change(apply);
        return true;
      } catch (error) {
        await shell.report('Could not save the calendar', error);
        return false;
      } finally {
        for (const b of busy) b.disabled = false;
        unlock();
      }
    }

    /** After a save from a form that was closed meanwhile: the month and the day shown, with the change in them. */
    function redrawBehind(): void {
      drawView();
      sideAgain();
    }

    /** Runs a save from the form, with `saving` set until it and the redraw after it are done. */
    async function whileSaving(run: () => Promise<void>): Promise<void> {
      let done = () => {};
      saving = new Promise<void>(r => (done = r));
      try {
        await run();
      } finally {
        saving = null;
        done();
      }
    }

    /** Asks which showings of a repeat a change or a delete is for, as other calendars do; null when the person cancels. */
    async function askScope(kind: 'change' | 'delete', name: string, can: { one: boolean; later: boolean }): Promise<Scope | null> {
      const buttons: Array<{ label: string; value: Scope | null; primary?: boolean }> = [];
      if (can.one) buttons.push({ label: 'Only this one', value: 'one', primary: true });
      if (can.later) buttons.push({ label: 'This and later ones', value: 'later', primary: !can.one });
      buttons.push({ label: 'All of them', value: 'all', primary: !can.one && !can.later });
      buttons.push({ label: 'Cancel', value: null });
      const text = kind === 'change'
        ? `“${name}” repeats. Which showings should change?${can.one ? '' : ' A change to how it repeats is made from this showing on, or to all of them.'}`
        : `“${name}” repeats. Which showings should be deleted?`;
      return shell.dialogs.ask<Scope | null>({ title: kind === 'change' ? 'Change a repeating event' : 'Delete a repeating event', text, buttons, cancel: null });
    }

    /** An hour after a time ("09:30" gives "10:30"); '' past 23:00, where the day ends. */
    const hourAfter = (time: string): string => {
      const [hh, mm] = time.split(':').map(Number);
      return hh < 23 ? `${String(hh + 1).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : '';
    };

    /**
     * The form for a new event (on `at.day`, at `at.time` when a time was clicked) or for one to change. A repeat opened
     * on one of its showings shows that showing's day; Save and Delete ask whether they are for that one, that one and
     * the later ones, or all of them.
     */
    function edit(existing: CalEvent | null, at: { day?: string; time?: string } = {}): void {
      const signal = fresh();
      editing = true;
      finding = false;
      const base = existing ? existing.of ?? existing : null;
      const isSeries = !!base && base.repeat !== 'none' && !isOverride(base);
      const isOne = !!base && isOverride(base);
      const showDay = base ? (isSeries && at.day && isDate(at.day) && at.day >= base.date ? at.day : base.date) : at.day && isDate(at.day) ? at.day : chosen;
      const time = at.time && isTime(at.time) ? at.time : '';
      const e: CalEvent = base
        ? { ...base, date: showDay, ...(base.endDate ? { endDate: addDays(base.endDate, daysBetween(base.date, showDay)) } : {}) }
        : { uid: crypto.randomUUID(), title: '', date: showDay, start: time, end: time ? hourAfter(time) : '', notes: '', repeat: 'none', remind: -1 };
      const titleIn = h('input', { type: 'text', class: 'field', value: e.title, maxlength: 500, 'aria-label': 'What' });
      const dateIn = h('input', { type: 'date', class: 'field', value: e.date, 'aria-label': 'Date' });
      const allDay = h('input', { type: 'checkbox', checked: !e.start });
      const startIn = h('input', { type: 'time', class: 'field', value: e.start || '09:00', 'aria-label': 'Starts' });
      const endIn = h('input', { type: 'time', class: 'field', value: e.end, 'aria-label': 'Ends' });
      // Only for an event past midnight or over several days. It moves along with the date, so it keeps its length.
      const endDayIn = h('input', { type: 'date', class: 'field', value: e.endDate ?? '', 'aria-label': 'Ends on' });
      // Plain text: an address, a room, a contact's address (a place to go, later, for a day's route).
      const whereIn = h('input', { type: 'text', class: 'field', value: e.where ?? '', maxlength: 500, 'aria-label': 'Where' });

      // ---- How it repeats: how often, every how many, on which weekdays, and when it ends ----
      const repeatSel = h('select', { class: 'field', 'aria-label': 'Repeats' }, ...REPEATS.map(([v, l]) => h('option', { value: v }, l)));
      repeatSel.value = e.repeat;
      const everyIn = h('input', { type: 'number', class: 'field cal-every-n', min: 1, max: 99, step: 1, value: String(everyOf(e)), 'aria-label': 'Every how many' });
      const everyUnit = h('span', { class: 'cal-every-unit' });
      const everyRow = h('div', { class: 'cal-every' }, h('span', {}, 'Every'), everyIn, everyUnit);
      // A weekday is a button that stays pressed (Monday first, as the month is drawn).
      const dayTicks = [1, 2, 3, 4, 5, 6, 0].map(d => h('button', { type: 'button', class: 'cal-wd', 'aria-pressed': 'false', 'aria-label': weekdayName(d, 'long'), 'data-weekday': d }, weekdayName(d)));
      const ticksRow = h('div', { class: 'cal-weekdays', role: 'group', 'aria-label': 'On these days' }, h('span', {}, 'On'), ...dayTicks);
      const pressed = (t: HTMLElement) => t.getAttribute('aria-pressed') === 'true';
      const setTicks = (days: number[]) => dayTicks.forEach(t => t.setAttribute('aria-pressed', String(days.includes(Number(t.dataset.weekday)))));
      const ticked = () => dayTicks.filter(pressed).map(t => Number(t.dataset.weekday)).sort((a, b) => a - b);
      for (const t of dayTicks) {
        t.addEventListener('click', () => {
          t.setAttribute('aria-pressed', String(!pressed(t)));
          t.dispatchEvent(new Event('change', { bubbles: true }));
        }, { signal });
      }
      setTicks(weekdaysOf(e).length ? weekdaysOf(e) : isDate(e.date) ? [weekdayOf(e.date)] : []);
      const endSel = h('select', { class: 'field', 'aria-label': 'Repeat ends' },
        h('option', { value: 'never' }, 'Never'), h('option', { value: 'date' }, 'On a date'), h('option', { value: 'count' }, 'After a number of times'));
      endSel.value = e.count ? 'count' : e.until ? 'date' : 'never';
      const untilIn = h('input', { type: 'date', class: 'field', value: e.until ?? '', 'aria-label': 'Last day' });
      const countIn = h('input', { type: 'number', class: 'field cal-every-n', min: 1, max: 999, step: 1, value: String(e.count || 10), 'aria-label': 'How many times' });
      const endsRow = h('div', { class: 'cal-repeat-ends' }, h('label', { class: 'form-row' }, 'Repeat ends ', endSel), untilIn, countIn);
      /** The repeat as the form now sets it. */
      const repeatNow = (): Pick<CalEvent, 'repeat' | 'count' | 'until' | 'every' | 'weekdays'> => {
        const repeat = repeatSel.value as Repeat;
        if (repeat === 'none') return { repeat, count: 0, until: '', every: undefined, weekdays: undefined };
        const n = Number(everyIn.value);
        const days = ticked();
        const own = isDate(dateIn.value) ? weekdayOf(dateIn.value) : -1;
        const c = Number(countIn.value);
        return {
          repeat,
          every: Number.isInteger(n) && n > 1 ? n : undefined,
          // The first day's own weekday alone is a plain weekly repeat.
          weekdays: repeat === 'weekly' && days.length && !(days.length === 1 && days[0] === own) ? days : undefined,
          count: endSel.value === 'count' && Number.isInteger(c) && c >= 1 ? c : 0,
          until: endSel.value === 'date' ? untilIn.value : '',
        };
      };
      // What the repeat comes to, in words ("Every 2 weeks on Mon, Thu, until Fri 18 Dec 2026").
      const ends = h('p', { class: 'hint cal-ends' });
      // Monthly on the 31st (or 29th, 30th) leaves out the months without that day: said before the person relies on it.
      const skips = h('p', { class: 'hint cal-skips' });
      const syncRepeat = () => {
        const r = repeatNow();
        const repeats = r.repeat !== 'none';
        everyRow.hidden = !repeats;
        ticksRow.hidden = r.repeat !== 'weekly';
        endsRow.hidden = !repeats;
        untilIn.hidden = endSel.value !== 'date';
        countIn.hidden = endSel.value !== 'count';
        const n = Number(everyIn.value);
        const unitWords: Record<string, [string, string]> = { daily: ['day', 'days'], weekly: ['week', 'weeks'], monthly: ['month', 'months'], yearly: ['year', 'years'] };
        everyUnit.textContent = repeats ? unitWords[r.repeat][n === 1 ? 0 : 1] : '';
        const label = repeats && isDate(dateIn.value) ? repeatLabel(r) : '';
        ends.textContent = label;
        ends.hidden = !label;
        skips.textContent = repeatSkipHint(r.repeat, dateIn.value);
        skips.hidden = !skips.textContent;
      };
      let dateWas = e.date;
      dateIn.addEventListener('change', () => {
        if (endDayIn.value && isDate(endDayIn.value) && isDate(dateWas) && isDate(dateIn.value)) {
          endDayIn.value = addDays(endDayIn.value, daysBetween(dateWas, dateIn.value));
        }
        // A weekly repeat on the first day's own weekday follows the day when it moves.
        if (isDate(dateWas) && isDate(dateIn.value)) {
          const days = ticked();
          if (!days.length || (days.length === 1 && days[0] === weekdayOf(dateWas))) setTicks([weekdayOf(dateIn.value)]);
        }
        if (isDate(dateIn.value)) dateWas = dateIn.value;
        syncRepeat();
      }, { signal });
      // Another kind of repeat starts again from every one (2 weeks are not 2 months).
      let kindWas = repeatSel.value;
      repeatSel.addEventListener('change', () => {
        if (repeatSel.value !== kindWas && kindWas !== 'none') everyIn.value = '1';
        kindWas = repeatSel.value;
      }, { signal });
      for (const el of [repeatSel, everyIn, endSel, untilIn, countIn, ...dayTicks]) {
        el.addEventListener('change', syncRepeat, { signal });
        el.addEventListener('input', syncRepeat, { signal });
      }
      syncRepeat();

      const remindSel = h('select', { class: 'field', 'aria-label': 'Reminder' }, ...REMINDS.map(([v, l]) => h('option', { value: v }, l)));
      remindSel.value = String(REMINDS.some(r => r[0] === e.remind) ? e.remind : -1);
      const notesIn = h('textarea', { class: 'field', rows: 4, 'aria-label': 'Notes' });
      notesIn.value = e.notes;
      const problem = h('p', { class: 'dialog-problem', role: 'alert' });
      const saveBtn = h('button', { type: 'button', class: 'btn primary' }, 'Save');
      const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
      const del = h('button', { type: 'button', class: 'btn danger' }, 'Delete');
      const times = h('div', { class: 'cal-times' }, h('label', {}, 'Starts ', startIn), h('label', {}, 'Ends ', endIn));
      const syncTimes = () => (times.hidden = allDay.checked);
      syncTimes();
      allDay.addEventListener('change', syncTimes, { signal });
      side.replaceChildren(
        h('h3', {}, existing ? 'Change event' : 'New event'),
        h('label', { class: 'form-row' }, 'What ', titleIn),
        h('label', { class: 'form-row' }, 'Date ', dateIn),
        ...(isOne ? [h('p', { class: 'hint cal-series' }, 'One showing of a repeating event, changed on its own: what you change here is for this showing only.')] : []),
        h('label', { class: 'form-check' }, allDay, ' All day'),
        times,
        h('label', { class: 'form-row' }, 'Ends on, if a later day ', endDayIn),
        h('label', { class: 'form-row' }, 'Where ', whereIn),
        ...(isOne ? [] : [h('label', { class: 'form-row' }, 'Repeats ', repeatSel), everyRow, ticksRow, endsRow, skips, ends]),
        h('label', { class: 'form-row' }, 'Reminder ', remindSel),
        h('label', { class: 'form-row' }, 'Notes ', notesIn),
        problem,
        h('div', { class: 'row-buttons' }, saveBtn, cancel, existing ? del : null),
      );
      const repeatSnap = () => JSON.stringify([repeatSel.value, everyIn.value, ticked().join(','), endSel.value, untilIn.value, countIn.value]);
      const snap = () => JSON.stringify([titleIn.value, dateIn.value, allDay.checked, startIn.value, endIn.value, endDayIn.value, whereIn.value, repeatSnap(), remindSel.value, notesIn.value]);
      const was = snap();
      formDirty = () => snap() !== was;
      side.addEventListener('input', () => app.setDirty(isDirty()), { signal });
      side.addEventListener('change', () => app.setDirty(isDirty()), { signal });
      titleIn.focus();
      saveBtn.addEventListener('click', async () => {
        const start = allDay.checked ? '' : startIn.value;
        const end = allDay.checked ? '' : endIn.value;
        if (!titleIn.value.trim()) return void (problem.textContent = 'Give the event a name.');
        if (!isDate(dateIn.value)) return void (problem.textContent = 'Choose a date.');
        if (!allDay.checked && !isTime(start)) return void (problem.textContent = 'Choose a start time, or tick All day.');
        const endDay = endDayIn.value;
        if (endDay && !isDate(endDay)) return void (problem.textContent = 'That end day is not a real date.');
        if (endDay && endDay < dateIn.value) return void (problem.textContent = 'The end day cannot be before the start.');
        const later = endDay > dateIn.value;
        if (later && !allDay.checked && !end) return void (problem.textContent = 'Choose an end time for that end day, or clear the end day.');
        if (end && (!isTime(end) || (!later && end <= start))) return void (problem.textContent = 'The end time must be after the start time, or choose a later end day (or leave it empty).');
        if (repeatSel.value !== 'none' && !isOne) {
          const n = Number(everyIn.value);
          if (!Number.isInteger(n) || n < 1 || n > 99) return void (problem.textContent = 'Repeat every 1 to 99, as a whole number.');
          if (endSel.value === 'date' && (!isDate(untilIn.value) || untilIn.value < dateIn.value)) return void (problem.textContent = 'Choose the last day of the repeat, on or after this event’s date.');
          const c = Number(countIn.value);
          if (endSel.value === 'count' && (!Number.isInteger(c) || c < 1 || c > 999)) return void (problem.textContent = 'Say how many times it happens: 1 to 999.');
        }
        const typed: CalEvent = { ...e, title: titleIn.value.trim(), date: dateIn.value, start, end, endDate: later ? endDay : undefined, notes: notesIn.value, where: whereIn.value.trim(), ...(isOne ? {} : repeatNow()), remind: Number(remindSel.value) };
        // Only what was changed in the form is saved, onto the event as the file holds it now (as Contacts does): a change
        // made in another window since the form opened is kept. The day and times go together, as do a repeat and its end.
        const [o, f] = [JSON.parse(was) as unknown[], JSON.parse(snap()) as unknown[]];
        const differs = (...at: number[]) => at.some(i => o[i] !== f[i]);
        const changes: Partial<CalEvent> = {};
        if (differs(0)) changes.title = typed.title;
        if (differs(1, 2, 3, 4, 5)) Object.assign(changes, { date: typed.date, start, end, endDate: typed.endDate });
        if (differs(6)) changes.where = typed.where;
        if (differs(7) && !isOne) Object.assign(changes, repeatNow());
        if (differs(8)) changes.remind = typed.remind;
        if (differs(9)) changes.notes = typed.notes;
        // A repeat: which showings the change is for. A change to how it repeats is not for one showing alone.
        let scope: Scope | null = null;
        if (isSeries) {
          if (!isDirty()) return drawDay(true);
          scope = await askScope('change', typed.title, { one: !differs(7), later: showDay > base!.date });
          if (!scope || signal.aborted) return;
        }
        // An edit of an event someone deleted meanwhile (another window) is refused, not quietly put back.
        const edited = existing !== null;
        let saved = typed;
        await whileSaving(async () => {
          if (!(await save(list => {
            const now = list.find(x => x.uid === typed.uid);
            if (edited && !now) throw new FsError('This event was deleted in another window, so your changes were not saved. Choose New event to add it again.');
            if (scope === 'one') return changeShowing(list, now!, showDay, typed);
            if (scope === 'later') return changeLater(list, now!, showDay, changes, typed, crypto.randomUUID());
            if (scope === 'all') return changeAll(list, now!, showDay, changes, typed);
            saved = edited && now ? { ...now, ...changes } : typed;
            if (saved.endDate === undefined) delete saved.endDate;
            return [...list.filter(x => x.uid !== typed.uid), saved];
          }, [saveBtn, del, cancel], side))) return;
          // The form was closed meanwhile (Cancel): what is shown now stays, with the saved event in it.
          if (signal.aborted) return redrawBehind();
          // Saving stays on the day shown, unless the event (or the showing) was moved off it.
          if (scope ? typed.date !== showDay : saved.date !== showDay || !occursOn(saved, chosen)) {
            chosen = scope ? typed.date : saved.date;
            showMonthOf(chosen);
          }
          draw(true);
        });
      }, { signal });
      cancel.addEventListener('click', () => drawDay(true), { signal });
      // Escape leaves the form as Cancel does, asking first when something was changed (a key is easier to press by
      // mistake than the button). An open list or date picker takes its own Escape first.
      side.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        void leaveForm().then(ok => ok && !signal.aborted && drawDay(true));
      }, { signal });
      del.addEventListener('click', async () => {
        let scope: Scope | null = 'all';
        if (isSeries) {
          scope = await askScope('delete', e.title, { one: true, later: showDay > base!.date });
          if (!scope) return;
        } else if (!(await shell.dialogs.confirm({ title: 'Delete this event?', text: `“${e.title}” will be removed from the calendar.`, ok: 'Delete', danger: true, cancel: 'Keep it' }))) return;
        await whileSaving(async () => {
          if (!(await save(list => {
            const now = list.find(x => x.uid === e.uid) ?? e;
            if (isSeries && scope === 'one') return withoutShowing(list, now, showDay);
            if (isSeries && scope === 'later') return withoutLater(list, now, showDay);
            return withoutEvent(list, now);
          }, [saveBtn, del]))) return;
          if (signal.aborted) return redrawBehind();
          draw(true);
        });
      }, { signal });
    }

    function choose(day: string, focus: boolean): void {
      chosen = day;
      if (Number(day.slice(5, 7)) - 1 !== month || Number(day.slice(0, 4)) !== year) showMonthOf(day);
      draw(focus);
    }

    // ---- Import and export ----

    async function importFile(): Promise<void> {
      if (!(await leaveForm())) return;
      const path = await pickFile(shell, { title: 'Import from an .ics file', folder: '/Documents', ok: 'Import', types: ICS_TYPES });
      if (!path || app.signal.aborted) return;
      if (path.toLowerCase() === file.path.toLowerCase()) {
        await shell.dialogs.alert('That is this calendar', 'Its events are already here. Choose another .ics file to import.');
        return;
      }
      let text: string;
      try {
        const entry = await shell.fs.stat(path);
        if (!entry || entry.kind !== 'file') throw new Error('gone');
        if (entry.size > MAX_RECORD_FILE) {
          await shell.dialogs.alert('Too large to import', `“${entry.name}” is larger than ${MAX_RECORD_FILE >> 20} MB, so it was not read.`);
          return;
        }
        text = decodeText(await shell.fs.readFile(path));
      } catch (error) {
        await shell.report('Could not read that file', error);
        return;
      }
      if (!/BEGIN:VCALENDAR/i.test(text)) {
        await shell.dialogs.alert('Not a calendar file', `“${baseName(path)}” is not an iCalendar (.ics) file, so nothing was imported.`);
        return;
      }
      // A file cut off part way still holds the events before the cut: the person says whether to take those.
      if (!icsWhole(text) && !(await shell.dialogs.confirm({ title: 'This file looks cut off', text: `“${baseName(path)}” does not end as a whole calendar file should, so some events may be missing. Import the events it does hold?`, ok: 'Import', cancel: 'Cancel' }))) return;
      let report: ImportReport | null = null;
      try {
        events = await file.change(current => {
          const done = importEvents(current, text);
          report = done.report;
          return done.list;
        });
      } catch (error) {
        await shell.report('Could not import the events', error);
        return;
      }
      draw();
      const r = report as ImportReport | null;
      if (!r) return;
      const lines = importSummary(r);
      await shell.dialogs.ask({
        title: 'Import finished',
        body: h('div', { class: 'cal-report' }, h('p', {}, `From “${baseName(path)}”:`), h('ul', {}, ...lines.map(l => h('li', {}, l)))),
        buttons: [{ label: 'OK', value: true, primary: true }],
        cancel: true,
      });
    }

    async function exportFile(): Promise<void> {
      const chosenPath = await pickSave(shell, { title: 'Export as an .ics file', folder: '/Documents', name: `${ownName}.ics`, unique: true, ok: 'Export', types: ICS_TYPES });
      if (!chosenPath) return;
      const target = /\.ics$/i.test(chosenPath.path) ? chosenPath.path : `${chosenPath.path}.ics`;
      if (target.toLowerCase() === file.path.toLowerCase()) {
        await shell.dialogs.alert('That is this calendar', 'Choose another name: exporting over the calendar itself would change nothing.');
        return;
      }
      try {
        // The file as it is, line for line (everything another program wrote into it comes too).
        const entry = await shell.fs.stat(file.path);
        const bytes = entry ? await shell.fs.readFile(file.path) : new TextEncoder().encode(writeIcs([]));
        const there = target === chosenPath.path ? null : await shell.fs.stat(target).catch(() => null);
        const replace = target === chosenPath.path ? chosenPath.replace : !!there;
        // Replace replaces only the copy that was there when the person agreed; a save made to it since is asked about.
        const saved = await writeChosen(shell, { path: target, replace, id: target === chosenPath.path ? chosenPath.id : there?.id }, bytes);
        if (!saved) return;
        shell.toast(`Exported ${events.length} event${events.length === 1 ? '' : 's'} to “${saved.name}”.`);
      } catch (error) {
        await shell.report('Could not export the calendar', error);
      }
    }

    // ---- Settings, subscriptions and holidays ----

    /** The settings file's text as it is now, or null when there is none. A read that fails throws. */
    const settingsText = async (): Promise<string | null> => ((await shell.fs.stat(SETTINGS_PATH)) ? await shell.fs.readText(SETTINGS_PATH) : null);

    async function loadSettings(): Promise<void> {
      try {
        settings = readSettings(await settingsText());
      } catch {
        settings = readSettings(null);
      }
    }

    /**
     * Reads the settings again, applies one change and writes them, so another window's changes are kept. A file that
     * could not be read (the server busy) is never written over; a damaged one is first kept under another name, and the
     * person told, so its subscriptions and holiday choices are not lost to the defaults.
     */
    async function changeSettings(apply: (s: CalendarSettings) => void): Promise<boolean> {
      try {
        // Written only over the copy just read: another window's change saved in between is read and this one redone.
        const keptAs = await changeFile(shell.fs, SETTINGS_PATH, async () => {
          const entry = await shell.fs.stat(SETTINGS_PATH);
          const text = entry ? await shell.fs.readText(SETTINGS_PATH) : null;
          settings = readSettings(text);
          apply(settings);
          let aside = '';
          if (text !== null && settingsDamaged(text)) {
            aside = await keepDamaged(shell.fs, SETTINGS_PATH, text, true);
          }
          return { id: entry?.id ?? '', text: writeSettings(settings), result: aside };
        }, { hidden: true });
        if (keptAs) void shell.dialogs.alert('The calendar settings were damaged', `The calendar settings file could not be read in full. It is kept as ${keptAs}; what could be read of it is kept, and anything else starts again from the usual settings.`);
        return true;
      } catch (error) {
        await shell.report('Could not save the calendar settings', error);
        return false;
      } finally {
        // A form being filled in stays as it is (a refresh can finish while someone types).
        if (!app.signal.aborted) {
          drawList();
          drawView();
          sideAgain();
        }
      }
    }

    const copyPath = (id: string) => `${SUBSCRIPTIONS_FOLDER}/${id}.ics`;

    async function loadCopies(): Promise<void> {
      for (const s of settings.subscriptions) {
        try {
          const entry = await shell.fs.stat(copyPath(s.id));
          if (entry && entry.size <= MAX_RECORD_FILE) subEvents.set(s.id, parseIcs(decodeText(await shell.fs.readFile(copyPath(s.id)))));
        } catch {
          // No copy yet: the next refresh brings one.
        }
      }
      // A copy whose calendar is not (or not yet) in the settings is kept: only calendars in the settings are shown, and
      // one being added in this window has its copy before its settings are written.
    }

    async function toggle(id: string): Promise<void> {
      await changeSettings(s => {
        if (id === 'own') s.own.shown = !s.own.shown;
        else if (id === 'public') s.holidays.publicShown = !s.holidays.publicShown;
        else if (id === 'school') s.holidays.schoolShown = !s.holidays.schoolShown;
        else {
          const sub = s.subscriptions.find(x => x.id === id);
          if (sub) sub.shown = !sub.shown;
        }
      });
    }

    /** Fetches a calendar by its link through the server (calendar-sources.ts says what counts as fetched). */
    async function fetchByLink(url: string, keptCopy: boolean): Promise<LinkFetched> {
      if (!api) return { problem: 'Subscribing needs the desktop’s server.' };
      return fetchLink(() => api.call<{ text?: unknown }>('fetch', { body: { url } }), url, keptCopy);
    }

    /**
     * Fetches one subscription and keeps its copy; says how it went without touching the settings (refresh and
     * refreshAll write them). Null: not fetched now (already being fetched, or nothing to fetch with).
     */
    async function fetchOne(id: string): Promise<RefreshOutcome | null> {
      const sub = settings.subscriptions.find(s => s.id === id);
      if (!sub || refreshing.has(id) || !api || locked) return null;
      refreshing.add(id);
      drawList();
      try {
        const kept = await keepFetched(id, await fetchByLink(sub.url, true), async text => {
          await shell.fs.ensureFolder(SUBSCRIPTIONS_FOLDER, { hidden: true });
          await shell.fs.writeText(copyPath(id), text, { hidden: true });
        });
        if (kept.events) subEvents.set(id, kept.events);
        return kept.outcome;
      } finally {
        refreshing.delete(id);
      }
    }

    /** Fetches one subscription now and keeps its copy; a failure keeps the last copy and is noted. */
    async function refresh(id: string): Promise<boolean> {
      const outcome = await fetchOne(id);
      if (!outcome) return false;
      if (!app.signal.aborted) await changeSettings(s => applyRefreshes(s, [outcome], Date.now()));
      return outcome.ok;
    }

    /**
     * Refreshes the subscriptions due (or all, when asked from the menu): all fetched at once, then the settings written
     * once. One after another, a calendar server that did not answer held up every calendar after it until it timed out.
     */
    async function refreshAll(all: boolean): Promise<void> {
      if (!api || locked) return;
      const now = Date.now();
      const due = settings.subscriptions.filter(s => all || isDue(s, now));
      const outcomes = (await Promise.all(due.map(s => fetchOne(s.id)))).filter((o): o is RefreshOutcome => o !== null);
      if (app.signal.aborted) return;
      if (outcomes.length) await changeSettings(s => applyRefreshes(s, outcomes, Date.now()));
      if (all && due.length) {
        const failed = settings.subscriptions.filter(s => s.problem).length;
        shell.toast(failed ? `Refreshed; ${failed} calendar${failed === 1 ? '' : 's'} could not be fetched (the last copy is shown).` : `Refreshed ${due.length} calendar${due.length === 1 ? '' : 's'}.`);
      }
    }

    function colourSelect(value: string, label: string): HTMLSelectElement {
      const sel = h('select', { class: 'field', 'aria-label': label }, ...COLOURS.map(c => h('option', { value: c.id }, c.name)));
      sel.value = value;
      return sel;
    }
    function refreshSelect(value: number): HTMLSelectElement {
      const sel = h('select', { class: 'field', 'aria-label': 'Refresh' }, ...REFRESH_CHOICES.map(([v, l]) => h('option', { value: String(v) }, l)));
      sel.value = String(value);
      return sel;
    }
    function helpBlock(open = false): HTMLElement {
      const d = h('details', { class: 'cal-help' }, h('summary', {}, 'Where to find the link'),
        ...LINK_HELP.map(([name, steps]) => h('div', {}, h('strong', {}, name), steps.length > 1 ? h('ol', {}, ...steps.map(s => h('li', {}, s))) : h('p', {}, steps[0]))));
      d.open = open;
      return d;
    }

    async function linkHelp(): Promise<void> {
      await shell.dialogs.ask({ title: 'Finding a calendar’s link', body: helpBlock(true), buttons: [{ label: 'OK', value: true, primary: true }], cancel: true });
    }

    async function addSubscription(start = { url: '', name: '', colour: 'purple', every: 6 }): Promise<void> {
      if (!api) {
        await shell.dialogs.alert('Needs the desktop’s server', 'Adding a calendar by its link needs the desktop’s server, which fetches it for you. Sign in to a desktop kept on a server to use it.');
        return;
      }
      const urlIn = h('input', { type: 'url', class: 'field', value: start.url, 'aria-label': 'Calendar link', placeholder: 'Paste the link here', spellcheck: false, autocomplete: 'off' });
      const nameIn = h('input', { type: 'text', class: 'field', value: start.name, maxlength: 100, 'aria-label': 'Name', placeholder: 'The calendar’s own name' });
      const colourIn = colourSelect(start.colour, 'Colour');
      const everyIn = refreshSelect(start.every);
      const body = h('div', { class: 'cal-add' },
        h('label', { class: 'form-row' }, 'Link (iCal or ICS address) ', urlIn),
        h('label', { class: 'form-row' }, 'Name ', nameIn),
        h('label', { class: 'form-row' }, 'Colour ', colourIn),
        h('label', { class: 'form-row' }, 'Refresh ', everyIn),
        h('p', { class: 'hint' }, 'Read-only: its events show here and are changed where the calendar comes from. Changes there show here at the next refresh. The link is kept with your files, and only the desktop’s server uses it.'),
        helpBlock());
      const ok = await shell.dialogs.ask({
        title: 'Add a calendar by its link',
        body,
        buttons: [{ label: 'Add', value: true, primary: true }, { label: 'Cancel', value: false }],
        cancel: false,
        primaryEnabled: () => !!urlIn.value.trim(),
        focus: () => urlIn,
      });
      if (!ok) return;
      const values = { url: urlIn.value, name: nameIn.value, colour: colourIn.value, every: Number(everyIn.value) };
      const url = normaliseLink(values.url);
      if (typeof url !== 'string') {
        await shell.dialogs.alert('That link cannot be used', url.problem);
        return addSubscription(values);
      }
      if (settings.subscriptions.some(s => s.url === url)) {
        await shell.dialogs.alert('Already added', 'That calendar is already in your list.');
        return;
      }
      if (settings.subscriptions.length >= MAX_SUBSCRIPTIONS) {
        await shell.dialogs.alert('Too many calendars', `The calendar keeps up to ${MAX_SUBSCRIPTIONS} calendars added by link. Remove one you no longer use, then add this one.`);
        return;
      }
      shell.toast('Fetching the calendar...');
      const got = await fetchByLink(url, false);
      if ('problem' in got) {
        await shell.dialogs.alert('Could not add that calendar', got.problem);
        return addSubscription(values);
      }
      const id = crypto.randomUUID().slice(0, 8);
      const list = parseIcs(got.text);
      try {
        await shell.fs.ensureFolder(SUBSCRIPTIONS_FOLDER, { hidden: true });
        await shell.fs.writeText(copyPath(id), got.text, { hidden: true });
      } catch (error) {
        await shell.report('Could not keep a copy of that calendar', error);
        return;
      }
      subEvents.set(id, list);
      const sub: Subscription = { id, name: values.name.trim() || calendarName(got.text) || linkSite(url) || 'Calendar', url, colour: values.colour, shown: true, every: values.every, fetched: Date.now(), problem: '' };
      if (await changeSettings(s => {
        // Another window may have added calendars meanwhile: one past the most is refused, never dropped on reading.
        if (s.subscriptions.length >= MAX_SUBSCRIPTIONS) throw new Error(`The calendar keeps up to ${MAX_SUBSCRIPTIONS} calendars added by link. Remove one you no longer use, then add this one.`);
        s.subscriptions.push(sub);
      })) shell.toast(`Added “${sub.name}” with ${list.length} event${list.length === 1 ? '' : 's'}.`);
    }

    async function subscriptionSettings(id: string): Promise<void> {
      const sub = settings.subscriptions.find(s => s.id === id);
      if (!sub) return;
      const nameIn = h('input', { type: 'text', class: 'field', value: sub.name, maxlength: 100, 'aria-label': 'Name' });
      const colourIn = colourSelect(sub.colour, 'Colour');
      const everyIn = refreshSelect(sub.every);
      const now = Date.now();
      const body = h('div', { class: 'cal-add' },
        h('label', { class: 'form-row' }, 'Name ', nameIn),
        h('label', { class: 'form-row' }, 'Colour ', colourIn),
        h('label', { class: 'form-row' }, 'Refresh ', everyIn),
        h('p', { class: 'hint' }, `From ${linkSite(sub.url) || 'its link'}. Read-only. ${fetchedLabel(sub, now)}; ${(subEvents.get(id) ?? []).length} events.`),
        sub.problem ? h('p', { class: 'dialog-problem' }, `The last refresh failed: ${sub.problem}`) : null);
      const answer = await shell.dialogs.ask<'save' | 'refresh' | 'remove' | 'cancel'>({
        title: `Calendar settings: ${sub.name}`,
        body,
        buttons: [{ label: 'Save', value: 'save', primary: true }, { label: 'Refresh now', value: 'refresh' }, { label: 'Remove', value: 'remove', danger: true }, { label: 'Cancel', value: 'cancel' }],
        cancel: 'cancel',
        focus: () => nameIn,
      });
      if (answer === 'save' || answer === 'refresh') {
        await changeSettings(s => {
          const x = s.subscriptions.find(y => y.id === id);
          if (!x) return;
          x.name = nameIn.value.trim().slice(0, 100) || x.name;
          x.colour = colourIn.value;
          x.every = Number(everyIn.value);
        });
        if (answer === 'refresh') {
          const ok = await refresh(id);
          shell.toast(ok ? `Refreshed “${sub.name}”.` : `“${sub.name}” could not be refreshed: ${settings.subscriptions.find(s => s.id === id)?.problem ?? ''}`);
        }
      } else if (answer === 'remove') {
        if (!(await shell.dialogs.confirm({ title: 'Remove this calendar?', text: `“${sub.name}” and its events go from this Calendar. The calendar itself, where it comes from, is not changed.`, ok: 'Remove', danger: true, cancel: 'Keep it' }))) return;
        subEvents.delete(id);
        await changeSettings(s => void (s.subscriptions = s.subscriptions.filter(x => x.id !== id)));
        try {
          // Only the desktop's own hidden copy goes; the calendar where it comes from is not touched.
          if (await shell.fs.stat(copyPath(id))) await shell.fs.remove([copyPath(id)]);
        } catch {
          // Its copy is left in the hidden folder; it is never shown.
        }
      }
    }

    async function holidaySettings(): Promise<void> {
      const hol = settings.holidays;
      const r = regionOf(hol.region);
      const countryIn = h('select', { class: 'field', 'aria-label': 'Country' }, h('option', { value: '' }, 'None'), ...COUNTRIES.map(c => h('option', { value: c.code }, c.name)));
      countryIn.value = r?.country ?? '';
      const regionIn = h('select', { class: 'field', 'aria-label': 'State or region' });
      const publicIn = h('input', { type: 'checkbox', checked: hol.publicOn });
      const schoolIn = h('input', { type: 'checkbox', checked: hol.schoolOn });
      const publicColour = colourSelect(hol.publicColour, 'Public holidays colour');
      const schoolColour = colourSelect(hol.schoolColour, 'School holidays colour');
      const note = h('div', { class: 'hint cal-data-note' });
      const fillRegions = (keep: string) => {
        const c = COUNTRIES.find(x => x.code === countryIn.value);
        regionIn.replaceChildren(...(c?.regions ?? []).map(x => h('option', { value: x.code }, x.name)));
        regionIn.disabled = !c;
        if (c) regionIn.value = c.regions.some(x => x.code === keep) ? keep : c.regions[0].code;
      };
      const syncNote = () => {
        const code = regionIn.disabled ? '' : regionIn.value;
        const region = regionOf(code);
        const lines: string[] = [];
        if (!region) lines.push('Choose a country, then a state or region.');
        else if (region.country === 'AU') {
          lines.push('Public holidays are worked out from each state’s rules, with Easter worked out for each year. Days the government sets each year (Western Australia’s King’s Birthday until 2027, Victoria’s Grand Final Friday) are included once announced; until then the Calendar says they are not known. Regional days (a show day for one town) are not included.');
          const years = schoolYears(code);
          lines.push(years ? `School holidays: government schools, ${years[0]} to ${years[1]}, from the state’s education department. Other years show as not known yet, never guessed.` : 'School holidays: not known yet for this state.');
          const extra = schoolNote(code);
          if (extra) lines.push(extra);
        } else {
          lines.push('Bank holidays are worked out from the rules for England and Wales, Scotland and Northern Ireland, with Easter for each year and the one-off days announced so far.');
          lines.push('School holidays in the UK are set by each council or school, so they are not included. If your school or council offers a calendar link, add it with Calendars > Add a calendar by its link.');
        }
        schoolIn.disabled = !region || region.country !== 'AU';
        note.replaceChildren(...lines.map(l => h('p', {}, l)));
      };
      fillRegions(hol.region);
      syncNote();
      countryIn.addEventListener('change', () => {
        fillRegions('');
        syncNote();
      });
      regionIn.addEventListener('change', syncNote);
      const body = h('div', { class: 'cal-add' },
        h('label', { class: 'form-row' }, 'Country ', countryIn),
        h('label', { class: 'form-row' }, 'State or region ', regionIn),
        h('div', { class: 'cal-hol-row' }, h('label', { class: 'form-check' }, publicIn, ' Public holidays'), publicColour),
        h('div', { class: 'cal-hol-row' }, h('label', { class: 'form-check' }, schoolIn, ' School holidays'), schoolColour),
        note);
      const ok = await shell.dialogs.ask({
        title: 'Public and school holidays',
        body,
        buttons: [{ label: 'Save', value: true, primary: true }, { label: 'Cancel', value: false }],
        cancel: false,
        focus: () => countryIn,
      });
      if (!ok) return;
      const region = regionIn.disabled ? '' : regionIn.value;
      await changeSettings(s => {
        s.holidays.region = region;
        s.holidays.publicOn = !!region && publicIn.checked;
        s.holidays.schoolOn = !!region && !schoolIn.disabled && schoolIn.checked;
        s.holidays.publicColour = publicColour.value;
        s.holidays.schoolColour = schoolColour.value;
        if (s.holidays.publicOn) s.holidays.publicShown = true;
        if (s.holidays.schoolOn) s.holidays.schoolShown = true;
      });
    }

    // ---- The keyboard and the mouse ----

    on(grid, 'click', (event: MouseEvent) => {
      const cell = event.target instanceof Element ? event.target.closest<HTMLElement>('.cal-cell') : null;
      const day = cell?.dataset.day;
      if (day) void leaveForm().then(ok => ok && choose(day, true));
    }, app.signal);
    on(grid, 'dblclick', (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.cal-cell')) void leaveForm().then(ok => ok && edit(null));
    }, app.signal);
    on(grid, 'keydown', (event: KeyboardEvent) => {
      const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      if (event.key in steps) {
        event.preventDefault();
        const day = addDays(chosen, steps[event.key]);
        void leaveForm().then(ok => ok && choose(day, true));
      } else if (event.key === 'PageUp' || event.key === 'PageDown') {
        // The same date a month back or on (the month's last day when it is shorter), as in a month view elsewhere.
        event.preventDefault();
        const day = monthOn(chosen, event.key === 'PageDown' ? 1 : -1);
        void leaveForm().then(ok => ok && choose(day, true));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        void leaveForm().then(ok => ok && edit(null));
      }
    }, app.signal);
    function shift(n: number): void {
      if (view === 'month') {
        [year, month] = addMonths(year, month, n);
        // The chosen day comes along (the same date, or the month's last if shorter): it is the month's one keyboard
        // stop, so the month shown always has one.
        const day = Math.min(Number(chosen.slice(8)), new Date(year, month + 1, 0).getDate());
        chosen = dateKey(new Date(year, month, day));
      } else {
        // A week or a day on (or back), the chosen hour kept.
        chosen = addDays(chosen, n * (view === 'week' ? 7 : 1));
        showMonthOf(chosen);
      }
      drawView();
      sideAgain();
    }

    // The week and the day: a click on an hour makes an event then (on the half hour when the click is in the lower
    // half), a click on an event opens it, a click on a day's name shows that day. The chosen hour is the one keyboard
    // stop: the arrow keys move it, Enter makes an event then.
    on(timeGrid, 'click', (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest('.cal-tevent, .cal-tchip');
      const opened = item ? drawnEvents.get(item) : undefined;
      if (opened) {
        const [e, day] = opened;
        void leaveForm().then(ok => {
          if (!ok) return;
          chosen = day;
          drawView();
          openEvent(e, day);
        });
        return;
      }
      const slot = target?.closest<HTMLElement>('.cal-slot');
      if (slot?.dataset.day && slot.dataset.time) {
        const lower = event.offsetY > slot.clientHeight / 2;
        const time = `${slot.dataset.time.slice(0, 3)}${lower ? '30' : '00'}`;
        const day = slot.dataset.day;
        void leaveForm().then(ok => {
          if (!ok) return;
          [chosen, chosenTime] = [day, slot.dataset.time!];
          draw();
          stop()?.focus({ preventScroll: true });
          edit(null, { day, time });
        });
        return;
      }
      const allDayCell = target?.closest<HTMLElement>('.cal-allday');
      if (allDayCell?.dataset.day) {
        const day = allDayCell.dataset.day;
        void leaveForm().then(ok => {
          if (!ok) return;
          chosen = day;
          draw();
          edit(null, { day });
        });
        return;
      }
      const head = target?.closest<HTMLElement>('.cal-time-dow');
      if (head?.dataset.day && view === 'week') {
        const day = head.dataset.day;
        void leaveForm().then(ok => {
          if (!ok) return;
          chosen = day;
          setView('day');
          drawDay();
        });
      }
    }, app.signal);
    on(timeGrid, 'keydown', (event: KeyboardEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.classList.contains('cal-slot')) return;
      const days: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 };
      const hours: Record<string, number> = { ArrowUp: -1, ArrowDown: 1 };
      if (event.key in days) {
        event.preventDefault();
        const day = addDays(chosen, view === 'day' && event.key.startsWith('Page') ? Math.sign(days[event.key]) : days[event.key]);
        void leaveForm().then(ok => ok && choose(day, true));
      } else if (event.key in hours || event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const hour = event.key === 'Home' ? 0 : event.key === 'End' ? 23 : Math.min(23, Math.max(0, Number(chosenTime.slice(0, 2)) + hours[event.key]));
        chosenTime = hourLabel(hour);
        drawTime();
        stop()?.focus();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        void leaveForm().then(ok => ok && edit(null, { day: chosen, time: chosenTime }));
      }
    }, app.signal);

    // ---- Find events ----

    /** What Find events found, in the side panel: each opens on its day. */
    function drawFound(): void {
      const query = findIn.value.trim();
      if (!query) return drawDay();
      const signal = fresh();
      editing = false;
      finding = true;
      formDirty = null;
      app.setDirty(false);
      const { found, more } = findEvents(allShown(), query, todayKey());
      const row = (e: CalEvent, day: string) => {
        const src = sourceFor(e);
        const b = coloured(h('button', { type: 'button', class: `cal-event cal-found${src.kind === 'own' ? '' : ' other-calendar'}` },
          h('span', { class: 'cal-event-time' }, `${dayLabel(day, true)} · ${timeLabel(e)}`),
          h('span', { class: 'cal-event-title' }, e.title),
          e.where ? h('span', { class: 'hint' }, e.where) : null,
          e.repeat !== 'none' ? h('span', { class: 'hint' }, repeatLabel(e)) : null,
          src.kind === 'own' ? null : h('span', { class: 'hint' }, src.name)), src);
        b.addEventListener('click', () => {
          chosen = day;
          showMonthOf(day);
          drawView();
          openEvent(e, day);
        }, { signal });
        return b;
      };
      const coming = found.filter(f => f.upcoming);
      const earlier = found.filter(f => !f.upcoming);
      const clear = h('button', { type: 'button', class: 'btn' }, 'Clear and show the day');
      clear.addEventListener('click', () => {
        findIn.value = '';
        drawDay(true);
      }, { signal });
      const n = found.length + more;
      side.replaceChildren(
        h('h3', {}, n ? `${n} event${n === 1 ? '' : 's'} found for “${query}”` : `Nothing found for “${query}”`),
        ...(coming.length ? [h('h4', { class: 'cal-found-group' }, 'Coming up'), ...coming.map(f => row(f.event, f.day))] : []),
        ...(earlier.length ? [h('h4', { class: 'cal-found-group' }, 'Earlier'), ...earlier.map(f => row(f.event, f.day))] : []),
        ...(more ? [h('p', { class: 'hint' }, `And ${more} more: add a word to find fewer.`)] : []),
        ...(n ? [] : [h('p', { class: 'hint' }, 'Events are found by their name, place and notes, in every month of the calendars shown.')]),
        h('div', { class: 'row-buttons' }, clear),
      );
    }
    on(findIn, 'input', () => {
      // A form being filled in stays: Enter shows what was found, after asking about any changes in it.
      if (editing) return;
      if (findIn.value.trim()) drawFound();
      else if (finding) drawDay();
    }, app.signal);
    on(findIn, 'keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void leaveForm().then(ok => {
          if (!ok) return;
          if (findIn.value.trim()) drawFound();
          side.querySelector<HTMLElement>('.cal-found')?.focus();
        });
      } else if (event.key === 'Escape' && findIn.value) {
        event.preventDefault();
        event.stopPropagation();
        findIn.value = '';
        if (finding) drawDay();
      }
    }, app.signal);
    on(prev, 'click', () => shift(-1), app.signal);
    on(next, 'click', () => shift(1), app.signal);
    on(todayBtn, 'click', () => void leaveForm().then(ok => ok && choose(todayKey(), true)), app.signal);
    app.onClose(leaveForm);
    file.watch(shell.changes, app.signal, list => {
      events = list;
      drawView();
      if (finding && !editing) drawFound();
    });
    // Another window changed the calendars (a tick, a new subscription, a refresh): shown here too.
    shell.changes.on(paths => {
      const copies = paths.some(p => p.toLowerCase() === SUBSCRIPTIONS_FOLDER.toLowerCase());
      if (!copies && !paths.some(p => p.toLowerCase() === '/system')) return;
      // The copies are read again only when one changed (a refresh): a tick changes the settings alone.
      void loadSettings().then(() => (copies ? loadCopies() : undefined)).then(() => {
        if (app.signal.aborted) return;
        drawList();
        drawView();
        sideAgain();
      });
    }, app.signal);

    let cutOff = false;
    try {
      const got = await file.loadWithText();
      events = got.list;
      cutOff = got.text !== null && !!got.text.trim() && /^\s*BEGIN:VCALENDAR/i.test(got.text) && !icsWhole(got.text);
    } catch (error) {
      await shell.report('Could not open the calendar', error);
      app.close();
      return;
    }
    await loadSettings();
    await loadCopies();
    drawList();
    draw();
    // Said as Import says it: a file cut off part way (a save or copy that stopped) is missing its end.
    if (cutOff) {
      void shell.dialogs.alert('This calendar file looks cut off', `“${baseName(file.path)}” does not end as a whole calendar file should (a save or a copy may have stopped part way), so its end is missing and the event it ends in may not show. The other events are shown. The next change you save here keeps what the file holds and closes it, so the file is whole again.`);
    }
    // Subscriptions due a refresh are fetched now, and looked at again every few minutes while the window is open.
    void refreshAll(false);
    const timer = setInterval(() => void refreshAll(false), CHECK_EVERY_MS);
    // Midnight passed with the window open (or the clock was changed): the today mark moves to the new day.
    const dayCheck = setInterval(() => {
      if (todayKey() !== markedToday) drawView();
    }, 30_000);
    app.signal.addEventListener('abort', () => {
      clearInterval(timer);
      clearInterval(dayCheck);
    }, { once: true });
  },
};
