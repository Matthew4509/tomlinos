// Task Manager: the open windows (switch to one, or end it; a window with unsaved work still asks first), the background
// jobs (uploads, downloads, Extract all, AI answers being written: how far each has got, and Stop where it can stop), and how the
// desktop is doing: smoothness (frames a second and how often the page stalls), memory (where the browser tells us),
// and how much your files take up (measured on request, as it reads every folder).
import { h, on } from '../core/dom.ts';
import { formatSize, plural } from '../core/format.ts';
import { folderRecordSizes, versionsOf } from '../fs/fs.ts';
import { joinPath } from '../fs/names.ts';
import { icon } from '../shell/icons.ts';
import { bindContextMenu } from '../shell/menu.ts';
import type { AppDef } from '../shell/types.ts';
import type { Win } from '../shell/windows.ts';
import { APPS } from './catalog.ts';

interface ChromeMemory {
  usedJSHeapSize: number;
  jsHeapSizeLimit: number;
}


/** How long a close may run before End task offers to end the window by force (a save may still be on its way). */
const CLOSE_GRACE = 1500;

/**
 * When each close of a window began, as first seen here, keyed by the close itself (a new close of the same window is
 * a new one). A close started from the window's own title bar is first seen when Task Manager next looks at it, so
 * it gets the same grace time as one Task Manager started.
 */
// Measured on the page's own clock, which never steps back: by Date.now, a clock put back an hour during a close held
// End now back for that hour.
export function closeClock(now: () => number = () => performance.now()) {
  const since = new WeakMap<object, number>();
  const note = (closing: object) => void (since.has(closing) || since.set(closing, now()));
  return {
    note,
    /** True once this close has run for the grace time. */
    overdue(closing: object): boolean {
      note(closing);
      return now() - since.get(closing)! >= CLOSE_GRACE;
    },
  };
}

export const taskManagerApp: AppDef = {
  ...APPS.taskmanager,
  launch(app) {
    const shell = app.shell;
    app.root.classList.add('tm');
    const tabApps = h('button', { type: 'button', class: 'tm-tab', role: 'tab', id: `${app.id}-tab-apps`, 'aria-controls': `${app.id}-pane-apps`, 'aria-selected': 'true', tabindex: '0' }, 'Apps');
    const tabPerf = h('button', { type: 'button', class: 'tm-tab', role: 'tab', id: `${app.id}-tab-perf`, 'aria-controls': `${app.id}-pane-perf`, 'aria-selected': 'false', tabindex: '-1' }, 'Performance');
    const appsPane = h('div', { class: 'tm-pane', role: 'tabpanel', id: `${app.id}-pane-apps`, 'aria-labelledby': `${app.id}-tab-apps` });
    const perfPane = h('div', { class: 'tm-pane', role: 'tabpanel', id: `${app.id}-pane-perf`, 'aria-labelledby': `${app.id}-tab-perf`, hidden: true });
    const status = h('div', { class: 'statusbar', role: 'status' });
    const tablist = h('div', { class: 'tm-tabs', role: 'tablist', 'aria-label': 'Task Manager' }, tabApps, tabPerf);
    app.root.append(tablist, appsPane, perfPane, status);

    // ---- Apps ----
    let chosen: string | null = null;
    // The list can be sorted by a column: press its heading, and again to turn the order round. Unsorted, it keeps
    // the order the windows were opened in.
    type SortKey = 'name' | 'app' | 'state';
    let sortBy: SortKey | null = null;
    let sortUp = true;
    const list = h('div', { class: 'tm-list', role: 'listbox', 'aria-label': 'Open windows', tabindex: '0' });
    const heads = (['name', 'app', 'state'] as const).map(key =>
      h('button', { type: 'button', class: `tm-head tm-${key}`, 'data-key': key, title: 'Sort by this column' },
        key === 'name' ? 'Name' : key === 'app' ? 'App' : 'State'));
    const headRow = h('div', { class: 'tm-heads' }, h('span', { class: 'tm-head-icon' }), ...heads);
    const switchBtn = h('button', { type: 'button', class: 'btn' }, 'Switch to');
    const endBtn = h('button', { type: 'button', class: 'btn' }, 'End task');
    // The background jobs (src/shell/jobs.ts), under the windows: each with how far it has got, and Stop where it has one.
    const jobsList = h('div', { class: 'tm-jobs', role: 'list', 'aria-labelledby': `${app.id}-jobs-head` });
    appsPane.append(headRow, list, h('div', { class: 'row-buttons' }, switchBtn, endBtn),
      h('h3', { class: 'tm-jobs-head', id: `${app.id}-jobs-head` }, 'Background jobs'), jobsList);
    const titleOf = (id: string) => shell.apps().find(a => a.id === id)?.title ?? id;
    // A window whose close is under way (its question open, or a save on its way) says so, so End task is seen to work.
    const stateOf = (w: Win) => (w.closing ? 'Closing...' : w.dirty ? 'Not saved' : w.state === 'min' ? 'Minimised' : 'Running');
    /** The other windows, in the order shown. */
    const shown = (): Win[] => {
      const wins = shell.windows.list().filter(w => w.id !== app.id);
      if (!sortBy) return wins;
      const keyOf = (w: Win) => (sortBy === 'name' ? w.title : sortBy === 'app' ? titleOf(w.appId) : stateOf(w));
      const sorted = [...wins].sort((a, b) => keyOf(a).localeCompare(keyOf(b), undefined, { sensitivity: 'base', numeric: true }));
      return sortUp ? sorted : sorted.reverse();
    };
    heads.forEach(head => on(head, 'click', () => {
      const key = head.dataset.key as SortKey;
      if (sortBy === key) sortUp = !sortUp;
      else (sortBy = key), (sortUp = true);
      paintApps();
    }, app.signal));
    // When each close began, however it was started: "End now" waits for the grace time either way.
    const clock = closeClock();
    let drawn = '';
    const rowId = (win: string) => `${app.id}-row-${win}`;
    function paintApps() {
      const wins = shown();
      // A close seen here for the first time (begun from the window's own title bar) starts its grace time now.
      for (const w of wins) if (w.closing) clock.note(w.closing);
      if (chosen && !wins.some(w => w.id === chosen)) chosen = null;
      for (const head of heads) {
        const isOn = head.dataset.key === sortBy;
        head.classList.toggle('on', isOn);
        head.setAttribute('aria-pressed', String(isOn));
        head.title = isOn ? `Sorted by this column, ${sortUp ? 'A to Z' : 'Z to A'}: press to turn round` : 'Sort by this column';
      }
      // Rebuild only when something shown here changed: bringing a window to the front also announces a change, and
      // rebuilding then would swap the row under the pointer between its press and its click.
      const now = JSON.stringify([chosen, sortBy, sortUp, wins.map(w => [w.id, w.title, w.state, w.dirty, !!w.closing])]);
      if (now === drawn) return;
      drawn = now;
      list.replaceChildren(...wins.map(w => {
        const row = h('div', { class: `tm-row${w.id === chosen ? ' on' : ''}`, id: rowId(w.id), role: 'option', 'aria-selected': String(w.id === chosen), tabindex: '-1', 'data-win': w.id },
          icon(w.iconName, 20), h('span', { class: 'tm-name' }, w.title), h('span', { class: 'tm-app' }, titleOf(w.appId)),
          h('span', { class: 'tm-state' }, stateOf(w)));
        on(row, 'click', () => ((chosen = w.id), paintApps()), app.signal);
        on(row, 'dblclick', () => shell.windows.focus(w), app.signal);
        return row;
      }));
      if (!wins.length) list.append(h('p', { class: 'tm-empty' }, 'No other windows are open.'));
      // The focus stays on the list: a screen reader is told which row is chosen (the one End task would end).
      if (chosen) list.setAttribute('aria-activedescendant', rowId(chosen));
      else list.removeAttribute('aria-activedescendant');
      switchBtn.disabled = endBtn.disabled = !chosen;
      paintStatus();
    }
    const paintStatus = () => {
      const running = shell.jobs.list().length;
      status.textContent = plural(shown().length, 'window') + ' open' + (running ? `, ${plural(running, 'background job')}` : '');
    };
    // Rows are kept and changed in place as a job moves on, so its Stop button is not swapped under the pointer.
    const jobRows = new Map<number, { row: HTMLElement; detail: HTMLElement; bar: HTMLProgressElement; stop: HTMLButtonElement }>();
    const noJobs = h('p', { class: 'tm-empty' }, 'No background jobs are running.');
    function paintJobs() {
      const running = shell.jobs.list();
      for (const [id, r] of jobRows) if (!running.some(j => j.id === id)) (r.row.remove(), jobRows.delete(id));
      for (const job of running) {
        let r = jobRows.get(job.id);
        if (!r) {
          const detail = h('span', { class: 'tm-job-detail' });
          const bar = h('progress', { class: 'tm-job-bar', max: 1, 'aria-label': `${job.name}: how far it has got` });
          const stop = h('button', { type: 'button', class: 'btn tm-job-stop', title: `Stop ${job.name}` }, 'Stop');
          on(stop, 'click', () => void shell.jobs.stop(job.id), app.signal);
          const row = h('div', { class: 'tm-job', role: 'listitem', 'data-job': String(job.id) }, h('span', { class: 'tm-job-name' }, job.name), detail, bar, stop);
          r = { row, detail, bar, stop };
          jobRows.set(job.id, r);
          jobsList.append(row);
        }
        r.detail.textContent = job.stopping ? 'Stopping...' : job.detail;
        // A job that does not know how far it has got shows a moving bar (no value) rather than a made-up figure.
        if (job.fraction === null) r.bar.removeAttribute('value');
        else r.bar.value = job.fraction;
        r.bar.title = job.fraction === null ? 'How far it has got is not known' : `${Math.round(job.fraction * 100)}% done`;
        r.stop.hidden = !job.canStop;
        r.stop.disabled = job.stopping;
      }
      if (running.length) noJobs.remove();
      else if (!noJobs.isConnected) jobsList.append(noJobs);
      paintStatus();
    }
    shell.jobs.changed.on(paintJobs, app.signal);
    const chosenWin = () => shell.windows.list().find(w => w.id === chosen);
    // End task closes the window the same way its Close button does, so unsaved work is asked about. A window whose
    // close is still waiting (its question is open, or its own close check never answers) can be ended by force: the
    // second End task offers that, and says unsaved changes are lost.
    // The windows whose "End it now?" question is open: a held Delete key (key repeat) or a quick double press must not
    // stack questions on top of the window's own one. Nor is it asked within the grace time of the close (see clock).
    const forceAsked = new Set<Win["id"]>();
    // End task is greyed out once its window is gone, and a greyed-out button drops the focus to the page: it goes back
    // to the list, so a keyboard user carries on from there.
    const keepFocus = () => {
      const at = document.activeElement;
      if (!app.signal.aborted && (!at || at === document.body || (at === endBtn && endBtn.disabled))) list.focus();
    };
    const endTask = async (w: Win) => {
      if (w.closing) {
        if (forceAsked.has(w.id) || !clock.overdue(w.closing)) return;
        forceAsked.add(w.id);
        try {
          const force = await shell.dialogs.confirm({
            title: 'End task',
            text: `“${w.title}” has not finished closing. End it now? Any changes not saved in it are lost.`,
            ok: 'End now',
            danger: true,
          });
          if (force) shell.windows.forceClose(w);
        } finally {
          forceAsked.delete(w.id);
        }
        paintApps();
        keepFocus();
        return;
      }
      const run = shell.windows.close(w);
      clock.note(run);
      paintApps();
      await run;
      paintApps();
      keepFocus();
    };
    // Right-click (or the menu key) on a row: the same things the buttons and the window's own menu do.
    bindContextMenu(list, app.signal, shell.menus, target => {
      const id = target?.closest<HTMLElement>('.tm-row')?.dataset.win;
      const w = id ? shell.windows.list().find(x => x.id === id) : chosenWin();
      if (!w) return null;
      if (chosen !== w.id) (chosen = w.id), paintApps();
      const own = shell.windows.windowMenu(w);
      const pick = (label: string) => own.find(item => item.label === label);
      return [
        { label: 'Switch to', action: () => shell.windows.focus(w) },
        { label: 'Minimise', disabled: pick('Minimise')?.disabled, action: () => pick('Minimise')?.action?.() },
        { label: 'Maximise', disabled: pick('Maximise')?.disabled, action: () => pick('Maximise')?.action?.() },
        { separator: true },
        { label: 'End task', action: () => void endTask(w) },
      ];
    });
    // The list by keyboard: arrows, Home and End pick a row, Enter switches to it (Delete ends it, below).
    on(list, 'keydown', (e: KeyboardEvent) => {
      const wins = shown();
      if (!wins.length) return;
      const at = wins.findIndex(w => w.id === chosen);
      let next = -1;
      if (e.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(wins.length - 1, at + 1);
      else if (e.key === 'ArrowUp') next = at < 0 ? wins.length - 1 : Math.max(0, at - 1);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = wins.length - 1;
      else if (e.key === 'Enter' && at >= 0) {
        e.preventDefault();
        shell.windows.focus(wins[at]);
        return;
      } else return;
      e.preventDefault();
      chosen = wins[next].id;
      paintApps();
      list.querySelectorAll<HTMLElement>('.tm-row')[next]?.scrollIntoView({ block: 'nearest' });
    }, app.signal);
    on(switchBtn, 'click', () => {
      const w = chosenWin();
      if (w) shell.windows.focus(w);
    }, app.signal);
    on(endBtn, 'click', () => {
      const w = chosenWin();
      if (w) void endTask(w);
    }, app.signal);
    shell.windows.changed.on(paintApps, app.signal);

    // ---- Performance ----
    const fps = h('strong', {}, '…');
    const stalls = h('strong', {}, '0');
    const heap = h('strong', {}, '…');
    const resetStalls = h('button', { type: 'button', class: 'btn tm-reset' }, 'Reset');
    // The graph is a picture; the line under it says the same in words, and is what a screen reader is pointed to.
    const graphText = h('p', { class: 'tm-graph-text', id: `${app.id}-graph-text` }, 'No frames counted yet.');
    const graph = h('canvas', { class: 'tm-graph', width: 480, height: 90, role: 'img', 'aria-label': 'Frames a second over the last minute', 'aria-describedby': graphText.id });
    const filesOut = h('strong', {}, 'not measured');
    const measureBtn = h('button', { type: 'button', class: 'btn' }, 'Measure my files');
    const stopBtn = h('button', { type: 'button', class: 'btn', hidden: true }, 'Stop');
    perfPane.append(
      h('div', { class: 'tm-cards' },
        h('div', { class: 'tm-card' }, h('span', {}, 'Smoothness'), fps, h('small', {}, 'frames a second (60 is smooth)')),
        h('div', { class: 'tm-card' }, h('span', {}, 'Stalls'), stalls,
          h('small', {}, 'times the page froze for more than 50 ms, since the Task Manager opened or was reset'), resetStalls),
        h('div', { class: 'tm-card' }, h('span', {}, 'Memory'), heap, h('small', {}, 'used by this page\'s scripts'))),
      graph,
      graphText,
      h('div', { class: 'tm-files' }, h('span', {}, 'Your files: '), filesOut, ' ', measureBtn, ' ', stopBtn),
      h('p', { class: 'hint' }, `Files are kept: ${shell.storeLabel}.`));

    // The frame counter runs only while its figures can be seen: not while the Task Manager is minimised, the
    // Performance tab is not shown, the browser tab is hidden or the screen is locked. Counting frames costs a little
    // on every frame, so it is not left running for nothing.
    const history: number[] = [];
    let frames = 0;
    let last = performance.now();
    let longTasks = 0;
    let running = false;
    let locked = false;
    const ownWin = () => shell.windows.list().find(w => w.id === app.id);
    const wanted = () => !app.signal.aborted && !locked && !perfPane.hidden && !document.hidden && ownWin()?.state !== 'min';
    const tick = (now: number) => {
      if (!wanted()) {
        running = false;
        return;
      }
      frames++;
      if (now - last >= 1000) {
        const rate = Math.round((frames * 1000) / (now - last));
        frames = 0;
        last = now;
        history.push(rate);
        if (history.length > 60) history.shift();
        paintPerf(rate);
      }
      requestAnimationFrame(tick);
    };
    /** Starts the counter again if it is wanted and stopped; a fresh second starts, so a pause is not counted as slow. */
    const resume = () => {
      if (running || !wanted()) return;
      running = true;
      frames = 0;
      last = performance.now();
      requestAnimationFrame(tick);
    };
    on(document, 'visibilitychange', resume, app.signal);
    shell.windows.changed.on(resume, app.signal);
    shell.lockChanged.on(isLocked => ((locked = isLocked), resume()), app.signal);
    app.signal.addEventListener('abort', () => (running = false), { once: true });
    if ('PerformanceObserver' in window && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
      const po = new PerformanceObserver(l => (longTasks += l.getEntries().length));
      po.observe({ type: 'longtask', buffered: false });
      app.signal.addEventListener('abort', () => po.disconnect(), { once: true });
    }
    on(resetStalls, 'click', () => {
      longTasks = 0;
      stalls.textContent = '0';
    }, app.signal);
    function paintPerf(rate: number) {
      fps.textContent = String(rate);
      stalls.textContent = String(longTasks);
      const mem = (performance as unknown as { memory?: ChromeMemory }).memory;
      heap.textContent = mem ? `${formatSize(mem.usedJSHeapSize)} of ${formatSize(mem.jsHeapSizeLimit)}` : 'not shown by this browser';
      graphText.textContent = history.length
        ? `Latest ${history[history.length - 1]} frames a second; lowest ${Math.min(...history)} and highest ${Math.max(...history)} over the last ${plural(history.length, 'second')} counted.`
        : 'No frames counted yet.';
      // The colours come from the theme, so the graph follows the light and dark schemes.
      const look = getComputedStyle(app.root);
      const c = graph.getContext('2d')!;
      c.clearRect(0, 0, graph.width, graph.height);
      c.fillStyle = look.getPropertyValue('--paper').trim() || 'white';
      c.fillRect(0, 0, graph.width, graph.height);
      c.strokeStyle = look.getPropertyValue('--accent').trim() || 'blue';
      c.lineWidth = 2;
      c.beginPath();
      history.forEach((v, i) => {
        const x = (i / 59) * graph.width;
        const y = graph.height - (Math.min(v, 75) / 75) * (graph.height - 6) - 3;
        c[i ? 'lineTo' : 'moveTo'](x, y);
      });
      c.stroke();
    }

    // Measuring reads every folder, which can take a while: Stop ends it. A folder that cannot be read is skipped and
    // named in the result, instead of the whole count being lost.
    let measuring: AbortController | null = null;
    on(stopBtn, 'click', () => measuring?.abort(), app.signal);
    on(measureBtn, 'click', async () => {
      const stop = new AbortController();
      measuring = stop;
      const stopped = () => stop.signal.aborted || app.signal.aborted;
      measureBtn.disabled = true;
      stopBtn.hidden = false;
      filesOut.textContent = 'measuring...';
      let bytes = 0;
      let files = 0;
      let folders = 0;
      let versionBytes = 0;
      let versions = 0;
      const unread: string[] = [];
      // What the server counts against the storage limit, by the rule it sends (store.php op=charge): every file and
      // every folder is one record, and a record counts its own size and stamp, but at least a minimum.
      const rule = await shell.fs.store.chargeRule?.().catch(() => null) ?? null;
      const recordCharge = (size: number) => (rule ? Math.max(rule.min, rule.stamp + size) : 0);
      let counted = 0;
      // Stop works at once, also while a folder read is still out (one that never answers would hold it for ever).
      const halted = new Promise<null>(done => stop.signal.addEventListener('abort', () => done(null), { once: true }));
      const walk = async (path: string): Promise<void> => {
        const entries = await Promise.race([shell.fs.list(path, true), halted]);
        if (!entries) return;
        // A folder is one record, or a head and parts for a big one (src/fs/fs.ts): each record counts on its own.
        for (const bytes of folderRecordSizes(entries)) counted += recordCharge(bytes);
        for (const e of entries) {
          if (stopped()) return;
          if (e.kind === 'folder') {
            folders++;
            const inner = joinPath(path, e.name);
            try {
              await walk(inner);
            } catch {
              unread.push(inner);
            }
          } else {
            files++;
            bytes += e.size;
            counted += recordCharge(e.size);
            // Its earlier versions are records of their own, counted too, and named.
            for (const v of versionsOf(e)) {
              versions++;
              versionBytes += v.size;
              counted += recordCharge(v.size);
            }
          }
        }
      };
      try {
        await walk('/');
        if (app.signal.aborted) return;
        const kept = versions ? `, and ${formatSize(versionBytes)} in ${plural(versions, 'earlier version')} of files` : '';
        const plain = `${formatSize(bytes)} in ${plural(files, 'file')} and ${plural(folders, 'folder')}${kept}`;
        const whole = rule
          ? `${formatSize(counted)} counted against your storage limit (${plain}; every file and folder counts at least ${formatSize(rule.min)})`
          : shell.storeLabel.includes('server')
            ? `${plain} (the server did not say how it counts them against your storage limit)`
            : `${plain} (the Recycle Bin and settings included)`;
        const skipped = unread.length
          ? `; ${plural(unread.length, 'folder')} could not be read and ${unread.length === 1 ? 'is' : 'are'} left out: ${unread.slice(0, 3).join(', ')}${unread.length > 3 ? ', ...' : ''}`
          : '';
        filesOut.textContent = stop.signal.aborted ? `stopped, so far: ${whole}${skipped}` : `${whole}${skipped}`;
      } catch (error) {
        filesOut.textContent = 'could not be measured';
        await shell.report('Could not measure your files', error);
      } finally {
        if (measuring === stop) measuring = null;
        measureBtn.disabled = false;
        stopBtn.hidden = true;
      }
    }, app.signal);

    // Tabs: a click, or the arrow keys, Home and End on the tab row, which also move the focus to the tab.
    const tabs = [tabApps, tabPerf];
    const show = (perf: boolean) => {
      appsPane.hidden = perf;
      perfPane.hidden = !perf;
      tabs.forEach((tab, i) => {
        const selected = (i === 1) === perf;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      });
      if (perf) {
        paintPerf(history[history.length - 1] ?? 0);
        resume();
      } else paintApps();
    };
    on(tabApps, 'click', () => show(false), app.signal);
    on(tabPerf, 'click', () => show(true), app.signal);
    on(tablist, 'keydown', (e: KeyboardEvent) => {
      const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
      let next = -1;
      if (e.key === 'ArrowRight') next = (at + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') next = (at - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      else return;
      e.preventDefault();
      show(next === 1);
      tabs[next].focus();
    }, app.signal);
    on(app.root, 'keydown', (e: KeyboardEvent) => {
      if (e.key === 'Delete' && chosen && !appsPane.hidden) endBtn.click();
    }, app.signal);
    paintApps();
    paintJobs();
  },
};
