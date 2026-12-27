// Archive opener: looks inside .zip, .gz, .tar and .tar.gz/.tgz files and extracts them into a new folder made in the
// folder the person picks. Reading and the safety rules (names, size caps) are in core/unzip.ts. Nothing inside is ever run.
import { h, on } from '../core/dom.ts';
import { formatSize } from '../core/format.ts';
import { baseName, joinPath, nameKey, parentPath, splitExtension, uniqueName } from '../fs/names.ts';
import { fileTypeOf } from '../shell/filetypes.ts';
import { icon } from '../shell/icons.ts';
import { pickFolder, type FileTypeChoice } from '../shell/filepicker.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { ArchiveError, ArchiveStopped, readArchive, type ArchiveEntry } from '../core/unzip.ts';
import { APPS } from './catalog.ts';
import { MAX_DEPTH, extractEntries, extractRun } from './archive/extract.ts';
import { openableViewer } from './viewer.ts';

const MAX_ARCHIVE_BYTES = 300 * 1024 * 1024;

interface Row {
  name: string;
  folder: boolean;
  size: number;
  /** For a file row: the entry it shows (opened by double-click or Enter). */
  entry?: ArchiveEntry;
}

/** At most this many skipped or renamed items are named in the end message; the rest are counted. */
const MAX_LISTED = 15;

/** A count as the desktop writes it, grouped in thousands: "20,000". */
const num = (n: number) => n.toLocaleString('en-GB');
/** "1 file", "20,000 files". */
export const counted = (n: number, one: string) => `${num(n)} ${n === 1 ? one : one + 's'}`;

/** The end message's list: a few lines, then "and 3 more". */
function listed(lines: string[]): string {
  const shown = lines.slice(0, MAX_LISTED).map(l => '• ' + l);
  if (lines.length > MAX_LISTED) shown.push(`and ${num(lines.length - MAX_LISTED)} more`);
  return shown.join('\n');
}

/**
 * "photos.tar.gz" -> "photos". The spaces and dots a folder name may not start or end with come off ("a..zip" -> "a",
 * "Report final .zip" -> "Report final"), or the folder made for it would be refused and nothing could be extracted.
 */
export function archiveStem(name: string): string {
  const stripped = name.replace(/\.(tar\.gz|tgz|tar|zip|gz)$/i, '');
  const stem = stripped && stripped !== name ? stripped : splitExtension(name)[0];
  return stem.trim().replace(/[\s.]+$/, '') || 'Extracted';
}

/** The new folder an archive's files go into, beside names already `taken`: "photos.v1 (2)", as a folder's dot is part of its name. */
export function extractFolderName(archiveName: string, taken: Iterable<string>): string {
  return uniqueName(archiveStem(archiveName), taken, true);
}

export const archiveApp: AppDef = {
  ...APPS.archive,
  launch(app, arg) {
    app.root.classList.add('archive');
    return openableViewer(app, arg, { name: 'Archive Opener', openTitle: 'Open an archive', folder: '/Downloads', types: ARCHIVE_TYPES, load: showArchive });
  },
};

const ARCHIVE_TYPES: FileTypeChoice[] = [
  { label: 'All archives', ext: ['zip', 'tar', 'tgz', 'gz'] },
  { label: 'Zip archive', ext: ['zip'] },
  { label: 'Tar archive', ext: ['tar', 'tgz', 'gz'] },
];

async function showArchive(app: AppHandle, arg: string | undefined): Promise<void> {
  const shell = app.shell;
  // Once the window has moved on to another file (or closed), this file's words are not shown over it.
  const message = (text: string) => {
    if (!app.signal.aborted) app.root.replaceChildren(h('p', { class: 'app-message', role: 'alert' }, text));
  };
  if (!arg) {
    app.setTitle(APPS.archive.title);
    return message('Use File > Open to choose a .zip, .gz or .tar file.');
  }
  const archiveName = baseName(arg);
  app.setTitle(archiveName);
  // A big or crafted .gz can take a while to unpack: Stop (or closing the window, or opening another file) ends it.
  const reading = new AbortController();
  app.signal.addEventListener('abort', () => reading.abort(), { once: true });
  const stopReading = h('button', { type: 'button', class: 'btn', title: 'Stop reading this archive' }, 'Stop');
  stopReading.addEventListener('click', () => reading.abort(), { signal: app.signal });
  app.root.append(h('p', { class: 'app-message' }, 'Reading... ', stopReading));

  let entries: ArchiveEntry[];
  // What the reader had to leave out of an archive damaged only at its end (bytes after a .gz, a .tar cut short).
  const notes: string[] = [];
  try {
    const entry = await shell.fs.stat(arg);
    if (!entry || entry.kind !== 'file') return message('That file is not there any more. It may have been moved or deleted.');
    if (entry.size > MAX_ARCHIVE_BYTES) return message(`This archive is ${formatSize(entry.size)}. The opener reads archives up to ${formatSize(MAX_ARCHIVE_BYTES)}. It is safe where it is.`);
    const bytes = await shell.fs.readFile(arg);
    if (reading.signal.aborted) throw new ArchiveStopped();
    entries = await readArchive(bytes, archiveName, reading.signal, notes);
  } catch (error) {
    if (error instanceof ArchiveStopped) {
      if (app.signal.aborted) return;
      return message('Stopped reading this archive. Nothing was unpacked. Use File > Open to open it again or choose another.');
    }
    if (app.signal.aborted) return;
    if (error instanceof ArchiveError) return message(error.message);
    await shell.report('Could not open the archive', error);
    return message('This archive could not be opened.');
  }
  if (app.signal.aborted) return;

  let here: string[] = [];
  const chosen = new Set<string>();
  const allBtn = h('button', { type: 'button', class: 'tool wide', title: 'Unpack everything into a new folder, in a folder you choose' }, 'Extract all...');
  const someBtn = h('button', { type: 'button', class: 'tool wide', disabled: true, title: 'Unpack only the ticked items' }, 'Extract selected...');
  const upBtn = h('button', { type: 'button', class: 'tool wide', disabled: true, title: 'Up one folder', 'aria-label': 'Up one folder' }, '.. Up');
  const stopBtn = h('button', { type: 'button', class: 'tool wide', title: 'Stop extracting; the files already extracted stay' }, 'Stop');
  stopBtn.hidden = true;
  let stopped = false;
  /** Aborted by Stop (and by closing the window), so a big file's unpacking ends part-way rather than going on. */
  let halt = new AbortController();
  app.signal.addEventListener('abort', () => halt.abort(), { once: true });
  /** Stop, from this window's button or the Task Manager: the files already extracted stay. */
  const stopExtract = () => {
    stopped = true;
    halt.abort();
    stopBtn.disabled = true;
  };
  const where = h('span', { class: 'archive-where' });
  const list = h('div', { class: 'archive-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Inside the archive', tabindex: '0' });
  const files = entries.filter(e => !e.folder);
  const status = h('div', { class: 'statusbar', role: 'status' }, `${counted(files.length, 'file')}, ${formatSize(files.reduce((n, e) => n + e.size, 0))} unpacked`);
  // Said above the list for as long as the archive is open: what is listed is whole, and what is not is named.
  const damage = notes.length ? h('p', { class: 'archive-note', role: 'note' }, notes.join(' ')) : null;
  app.root.replaceChildren(h('div', { class: 'toolbar' }, allBtn, someBtn, upBtn, stopBtn, where), ...(damage ? [damage] : []), list, status);

  const keyOf = (parts: string[]) => parts.map(nameKey).join('/');
  // A file is chosen as itself, by its place in the archive, not by its name: "a.txt" ticked is not also "A.txt", and
  // two entries of one name are each their own row.
  const place = new Map(entries.map((e, i) => [e, i]));
  const fileKey = (e: ArchiveEntry) => '#' + place.get(e);
  /** The key a row is ticked under: a folder's folded path and "/", or the file entry's own. */
  const rowKey = (row: Row) => (row.folder || !row.entry ? keyOf([...here, row.name]) + '/' : fileKey(row.entry));
  const under = (e: ArchiveEntry, parts: string[]) => e.parts.length > parts.length && parts.every((p, i) => nameKey(e.parts[i]) === nameKey(p));

  /** What sits directly in the folder `here`: files, and folders (named or implied by a file's path). */
  function rows(): Row[] {
    const byKey = new Map<string, Row>();
    for (const e of entries) {
      if (!under(e, here)) continue;
      const name = e.parts[here.length];
      const folder = e.folder || e.parts.length > here.length + 1;
      // Folders whose names fold together are one folder; files keep a row each, as they are extracted each under a name.
      const key = folder ? nameKey(name) + '/' : fileKey(e);
      const row: Row = byKey.get(key) ?? { name, folder, size: 0 };
      if (!e.folder) row.size += e.size;
      if (!folder) row.entry = e;
      byKey.set(key, row);
    }
    return [...byKey.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
  }

  /** The rows on show, in order, and the one the keyboard is on. */
  let shown: { row: Row; el: HTMLElement }[] = [];

  function render(focusName?: string) {
    where.textContent = '/' + here.join('/');
    upBtn.disabled = here.length === 0;
    someBtn.disabled = chosen.size === 0;
    shown = rows().map(row => {
      const key = rowKey(row);
      // The tick box is no Tab stop of its own (Space on the row ticks it), so one Tab leaves a list of any length.
      const tick = h('input', { type: 'checkbox', tabindex: '-1', 'aria-label': `Choose ${row.name}`, checked: chosen.has(key) });
      const locked = !row.folder && row.entry?.locked;
      // A link, device or the like in a .tar or a .zip, or a file cut short: listed with why it is not made.
      const leftOut = row.folder ? undefined : row.entry?.leftOut;
      const cut = !row.folder && row.entry?.damaged;
      const el = h('div', {
        class: 'archive-row', role: 'option', tabindex: '-1', 'aria-selected': String(chosen.has(key)),
        title: row.folder ? 'Double-click or press Enter to look inside' : locked ? 'Locked with a password: it cannot be opened or extracted here' : leftOut ?? 'Double-click or press Enter to open',
      },
        tick, icon(row.folder ? 'folder' : fileTypeOf(row.name).icon, 20), h('span', { class: 'archive-name' }, row.name),
        h('span', { class: 'archive-size' }, row.folder ? '' : locked ? 'Locked' : cut ? 'Cut short' : row.entry?.shared ? 'Left out' : leftOut ? 'Not a file' : formatSize(row.size)));
      on(tick, 'change', () => {
        if (tick.checked) chosen.add(key);
        else chosen.delete(key);
        el.setAttribute('aria-selected', String(tick.checked));
        someBtn.disabled = chosen.size === 0;
      }, app.signal);
      on(el, 'dblclick', () => void activate(row), app.signal);
      return { row, el };
    });
    list.replaceChildren(...shown.map(s => s.el));
    if (!list.firstChild) list.append(h('p', { class: 'app-message' }, 'This archive is empty.'));
    if (focusName !== undefined) {
      const at = shown.findIndex(s => s.row.folder && nameKey(s.row.name) === nameKey(focusName));
      moveTo(Math.max(0, at));
    }
  }

  /** A folder row opens the folder; a file row opens the file. */
  async function activate(row: Row) {
    if (row.folder) {
      here = [...here, row.name];
      render('');
    } else if (row.entry) await openEntry(row.entry);
  }

  function goUp() {
    if (!here.length) return;
    const from = here[here.length - 1];
    here = here.slice(0, -1);
    render(from);
  }

  function moveTo(index: number) {
    const target = shown[Math.min(Math.max(index, 0), shown.length - 1)];
    target?.el.focus();
  }

  // The keyboard, as in File Explorer's list: Up, Down, Home and End move through the rows, Enter opens the row,
  // Backspace goes up a folder, Space ticks the row.
  on(list, 'keydown', (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const current = (event.target as HTMLElement).closest('.archive-row');
    const index = shown.findIndex(s => s.el === current);
    const move = (to: number) => {
      event.preventDefault();
      moveTo(to);
    };
    if (event.key === 'ArrowDown') return move(index < 0 ? 0 : index + 1);
    if (event.key === 'ArrowUp') return move(index < 0 ? 0 : index - 1);
    if (event.key === 'Home') return move(0);
    if (event.key === 'End') return move(shown.length - 1);
    if (event.key === 'Backspace') {
      event.preventDefault();
      return goUp();
    }
    if (index < 0) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void activate(shown[index].row);
    } else if (event.key === ' ' && event.target === current) {
      event.preventDefault();
      shown[index].el.querySelector('input')?.click();
    }
  }, app.signal);

  // A file opened from inside the archive is copied out first: into a new folder named after the archive, made beside
  // it the first time and used again for the next file opened from this window.
  let openFolder: string | null = null;
  const openedAt = new Map<ArchiveEntry, string>();
  async function openEntry(e: ArchiveEntry) {
    const name = e.parts[e.parts.length - 1];
    try {
      const before = openedAt.get(e);
      if (before && (await shell.fs.stat(before))?.kind === 'file') return void (await shell.openPath(before));
      if (e.locked) return void (await shell.dialogs.alert('Locked with a password', `“${name}” is locked with a password. This opener does not unlock zip passwords.`));
      const bytes = await e.read();
      if (app.signal.aborted) return;
      if (!openFolder || (await shell.fs.stat(openFolder))?.kind !== 'folder') {
        const beside = parentPath(arg!);
        const taken = (await shell.fs.list(beside, true)).map(x => x.name);
        openFolder = joinPath(beside, (await shell.fs.mkdir(joinPath(beside, extractFolderName(archiveName, taken)))).name);
      }
      const fileName = uniqueName(name, (await shell.fs.list(openFolder, true)).map(x => x.name));
      const path = joinPath(openFolder, fileName);
      await shell.fs.writeFile(path, bytes, { mustBeNew: true });
      openedAt.set(e, path);
      status.textContent = `Opened a copy of “${name}”, put in ${openFolder}.`;
      const folder = openFolder;
      shell.toast(`“${fileName}” was copied out of the archive into ${folder} to open it.`, { label: 'Open folder', run: () => void shell.openPath(folder) });
      await shell.openPath(path);
    } catch (error) {
      if (error instanceof ArchiveError) await shell.dialogs.alert('Could not open that file', error.message);
      else await shell.report('Could not open that file', error);
    }
  }

  async function extract(pick: ArchiveEntry[]) {
    // The files go into a new folder named after the archive, made inside the folder chosen here.
    const folder = await pickFolder(shell, { title: 'Extract to', folder: parentPath(arg!), ok: 'Extract here' });
    if (folder === null || app.signal.aborted) return;
    let taken: string[] = [];
    try {
      taken = (await shell.fs.list(folder, true)).map(e => e.name);
    } catch {
      // Writing will say what is wrong.
    }
    const name = extractFolderName(archiveName, taken);
    allBtn.disabled = someBtn.disabled = true;
    stopped = false;
    halt = new AbortController();
    stopBtn.hidden = false;
    stopBtn.disabled = false;
    const run = extractRun(pick);
    const { fileCount } = run;
    // Listed in the Task Manager while it runs, with the same Stop as the button here.
    const job = shell.jobs.start(`Extracting ${archiveName}`, { stop: stopExtract });
    try {
      const how = await extractEntries(shell.fs, pick, folder, name, run, {
        stopped: () => stopped,
        aborted: () => app.signal.aborted,
        signal: halt.signal,
        reaching: (n, shownAs) => {
          status.textContent = `Extracting ${num(n)} of ${num(fileCount)}: ${shownAs}`;
          job.update(`${num(n)} of ${num(fileCount)}: ${shownAs}`, fileCount ? (n - 1) / fileCount : null);
        },
      });
      if (how === 'aborted') return;
      const { done, deep, skipped, renamed, target, root } = run;
      if (how === 'stopped') {
        status.textContent = `Stopped after ${counted(done, 'file')}, put in “${target}”.`;
        shell.toast(`Stopped: ${counted(done, 'file')} of ${num(fileCount)} were extracted into “${target}”.`, { label: 'Open folder', run: () => void shell.openPath(root) });
        return;
      }
      const left = deep ? ` ${counted(deep, 'item')} nested more than ${MAX_DEPTH} folders deep ${deep === 1 ? 'was' : 'were'} left out.` : '';
      const notSkipped = skipped.length ? ` ${counted(skipped.length, 'file')} could not be extracted.` : '';
      status.textContent = `Extracted ${counted(done, 'file')} into “${target}”.${notSkipped}${left}`;
      shell.toast(`Extracted ${counted(done, 'file')} into “${target}”.${notSkipped}${left}`, { label: 'Open folder', run: () => void shell.openPath(root) });
      if (skipped.length || renamed.length) {
        const parts: string[] = [];
        if (skipped.length) parts.push(`Left out (${num(skipped.length)}):\n${listed(skipped)}`);
        if (renamed.length) parts.push(`Given a new name, as the name was already used in that folder (${num(renamed.length)}):\n${listed(renamed)}`);
        allBtn.disabled = false;
        someBtn.disabled = chosen.size === 0;
        await shell.dialogs.alert(`Extracted ${counted(done, 'file')} into “${target}”`, parts.join('\n\n'));
      }
    } catch (error) {
      // Where the folder made for them is, as the end and Stop messages say: it stays, empty or part-filled.
      const { done, target, root } = run;
      const kept = target ? `${counted(done, 'file')} before it ${done === 1 ? 'was' : 'were'} extracted into “${target}”, in ${folder}; that folder stays as it is.` : 'Nothing was extracted.';
      status.textContent = `Stopped after ${counted(done, 'file')}${target ? `, put in “${target}”` : ''}.`;
      if (target) shell.toast(`Stopped: ${counted(done, 'file')} of ${num(fileCount)} were extracted into “${target}”.`, { label: 'Open folder', run: () => void shell.openPath(root) });
      if (error instanceof ArchiveError) await shell.dialogs.alert('Could not extract everything', `${error.message} ${kept}`);
      else await shell.report(target ? `Could not extract everything into “${target}” (${counted(done, 'file')} before it ${done === 1 ? 'is' : 'are'} there)` : 'Could not extract', error);
    } finally {
      job.end();
      allBtn.disabled = false;
      someBtn.disabled = chosen.size === 0;
      stopBtn.hidden = true;
      // The keyboard comes back to the list: the Extract button was greyed out while it ran, which drops the focus to
      // the page, and the end box gives it back there. Only when it is nowhere else (another window, a dialog, a
      // control in this one). Stop, just hidden, is no place for it either.
      const frame = app.root.closest('.win');
      const now = document.activeElement;
      if (!app.signal.aborted && frame?.classList.contains('active') && (!now || now === document.body || now === frame || now === app.root || now === stopBtn)) {
        if (shown.length) moveTo(0);
        else list.focus({ preventScroll: true });
      }
    }
  }

  on(stopBtn, 'click', stopExtract, app.signal);
  on(upBtn, 'click', goUp, app.signal);
  on(allBtn, 'click', () => void extract(entries), app.signal);
  on(someBtn, 'click', () => {
    const folders = [...chosen].filter(c => c.endsWith('/'));
    void extract(entries.filter(e => {
      const k = keyOf(e.parts) + '/';
      return chosen.has(fileKey(e)) || folders.some(c => k.startsWith(c));
    }));
  }, app.signal);
  render();
}
