// The things a person does to files, shared by the desktop, File Explorer and the Recycle Bin: make, rename,
// delete (to the bin), cut, copy, paste, move, look at properties. Each one reports a failure in words
// (what, why, what to do) and never leaves the screen silent.
import { h } from '../core/dom.ts';
import { formatDate, formatSize, plural } from '../core/format.ts';
import { versionsOf, type Entry, type Version } from '../fs/fs.ts';
import { baseName, cleanName, joinPath, nameKey, nameProblem, parentPath, splitPath, uniqueName } from '../fs/names.ts';
import { webAddress } from '../core/urls.ts';
import { describeError } from './dialogs.ts';
import { fileTypeOf } from './filetypes.ts';
import { isStorageFull, TRASH_DIR, type Failure } from './trash.ts';
import type { Shell } from './types.ts';

const PROTECTED_TOP = ['Desktop', 'Documents', 'Pictures', 'Videos', 'Music', 'System'];

/** The standard folders (and everything about the desktop's own System folder) cannot be deleted, moved or renamed. */
export function protectedReason(path: string): string | null {
  const parts = splitPath(path);
  if (parts.length === 0) return 'That is the top folder; it cannot be changed.';
  if (parts.length === 1 && PROTECTED_TOP.some(n => nameKey(n) === nameKey(parts[0]))) {
    return `"${parts[0]}" is one of the desktop's standard folders, so it cannot be deleted, moved or renamed.`;
  }
  if (nameKey(parts[0]) === 'system') return 'That belongs to the desktop itself and cannot be changed here.';
  return null;
}

/**
 * Why nothing may be put into `folder`, or null. The desktop's own System folder takes nothing from a person: what was
 * put there could never be deleted, moved, copied or downloaded again.
 */
/** Why a path cannot be copied, or null: the top folder, and anything of the desktop's own System folder. */
export function copyReason(path: string): string | null {
  const parts = splitPath(path);
  if (parts.length === 0) return 'That is the top folder; it cannot be copied.';
  return nameKey(parts[0]) === 'system' ? 'That belongs to the desktop itself and cannot be copied.' : null;
}

export function destinationReason(folder: string): string | null {
  const parts = splitPath(folder);
  return parts.length && nameKey(parts[0]) === 'system' ? 'The System folder belongs to the desktop itself; nothing can be put there. Choose another folder.' : null;
}

export class FileActions {
  private shell: Shell;

  constructor(shell: Shell) {
    this.shell = shell;
  }

  private failed(title: string, failures: Failure[]): Promise<void> {
    const shown = failures.slice(0, 5).map(f => `“${f.name}”: ${f.reason}`);
    if (failures.length > 5) shown.push(`...and ${failures.length - 5} more.`);
    return this.shell.dialogs.alert(title, shown.join('\n'), 'The items listed were left where they were.');
  }

  // ---- Making things -------------------------------------------------------------------------------------------

  /** A new folder or empty text file with a free name; returns its entry so the view can start renaming it. */
  async create(kind: 'folder' | 'text' | 'sheet' | 'link', folder: string): Promise<Entry | null> {
    const refused = destinationReason(folder);
    if (refused) {
      await this.shell.dialogs.alert('Cannot make that here', refused);
      return null;
    }
    try {
      if (kind === 'link') {
        const address = await this.shell.dialogs.prompt({ title: 'New web link', label: 'Web address (starting https://)', ok: 'Next', check: v => (webAddress(v) ? null : 'Type a full web address, starting https:// or http://') });
        if (address === null) return null;
        const url = webAddress(address)!;
        const taken = (await this.shell.fs.list(folder, true)).map(e => e.name);
        const name = uniqueName(`${cleanName(url.hostname.replace(/^www\./, '')) || 'Web link'}.url`, taken);
        return await this.shell.fs.writeFile(joinPath(folder, name), new TextEncoder().encode(`[InternetShortcut]\r\nURL=${url.href}\r\n`), { mustBeNew: true });
      }
      const taken = (await this.shell.fs.list(folder, true)).map(e => e.name);
      if (kind === 'folder') return await this.shell.fs.mkdir(joinPath(folder, uniqueName('New folder', taken, true)));
      // The spreadsheet's code loads only when a spreadsheet is made or opened, not with the page.
      if (kind === 'sheet') {
        const { Workbook } = await import('../apps/sheet/workbook.ts');
        return await this.shell.fs.writeFile(joinPath(folder, uniqueName('New Spreadsheet.sheet', taken)), new TextEncoder().encode(new Workbook().serialize()), { mustBeNew: true });
      }
      return await this.shell.fs.writeFile(joinPath(folder, uniqueName('New Text Document.txt', taken)), new Uint8Array(0), { mustBeNew: true });
    } catch (error) {
      await this.shell.report(kind === 'folder' ? 'Could not create the folder' : 'Could not create the file', error);
      return null;
    }
  }

  async rename(path: string, newName: string): Promise<Entry | null> {
    if (baseName(path) === newName) return null;
    const reason = protectedReason(path);
    if (reason) {
      await this.shell.dialogs.alert('Could not rename', reason);
      return null;
    }
    try {
      return await this.shell.fs.rename(path, newName);
    } catch (error) {
      await this.shell.report('Could not rename', error);
      return null;
    }
  }

  /** Why this name cannot be used for a rename in this folder, or null. Shown live while typing. */
  async nameCheck(folder: string, current: string, value: string): Promise<string | null> {
    const problem = nameProblem(value);
    if (problem) return problem;
    if (nameKey(value) === nameKey(current) && value !== current) return null;
    const taken = (await this.shell.fs.list(folder, true)).find(e => nameKey(e.name) === nameKey(value) && e.name !== current);
    return taken ? `There is already something called "${taken.name}" here.` : null;
  }

  // ---- Deleting (to the Recycle Bin) ---------------------------------------------------------------------------

  /** Paths a delete is under way for: a second Delete press on them while it runs does nothing (the first does it). */
  private deleting = new Set<string>();

  /**
   * Returns what happened, for a caller that reports it in words of its own (the Terminal). An item a delete already
   * under way is doing, or one found gone when its move failed (deleted meanwhile, in another window or by an earlier
   * press), is not counted as kept and gets no error box: what the delete was for is done.
   */
  async deleteToBin(paths: string[]): Promise<{ binned: number; gone: number; kept: number }> {
    const fresh = paths.filter(p => !this.deleting.has(joinPath(p)));
    if (!fresh.length) return { binned: 0, gone: 0, kept: 0 };
    const keys = fresh.map(p => joinPath(p));
    for (const key of keys) this.deleting.add(key);
    try {
      return await this.deleteNow(fresh);
    } finally {
      for (const key of keys) this.deleting.delete(key);
    }
  }

  private async deleteNow(paths: string[]): Promise<{ binned: number; gone: number; kept: number }> {
    const done = { binned: 0, gone: 0, kept: paths.length };
    const blocked = paths.map(p => ({ path: p, reason: protectedReason(p) })).filter(p => p.reason);
    const allowed = paths.filter(p => !protectedReason(p));
    if (blocked.length) {
      await this.failed('Some items cannot be deleted', blocked.map(b => ({ name: baseName(b.path), reason: b.reason! })));
    }
    if (!allowed.length) return done;
    try {
      const { toBin, over } = await this.splitByLimit(allowed);
      if (over.length) {
        const limit = this.shell.session.data.bin.limitMb;
        const list = over.map(o => `“${baseName(o.path)}” (${formatSize(o.size)})`).slice(0, 5).join(', ');
        const ok = await this.shell.dialogs.confirm({
          title: 'Too big for the Recycle Bin',
          text: `${list} ${over.length === 1 ? 'is' : 'are'} over the Recycle Bin size limit of ${limit} MB, so ${over.length === 1 ? 'it' : 'they'} cannot be kept there. Confirm delete: ${over.length === 1 ? 'it' : 'they'} will be deleted for good and cannot be restored. You can change the limit in Settings.`,
          ok: 'Delete for good',
          danger: true,
        });
        if (ok) {
          await this.shell.fs.remove(over.map(o => o.path));
          this.shell.toast(`Deleted ${plural(over.length, 'item')} for good.`);
          done.gone = over.length;
          done.kept -= over.length;
        }
      }
      if (!toBin.length) return done;
      let put: { slots: string[]; failures: Failure[]; unplaced?: string[] };
      try {
        put = await this.shell.bin.put(toBin);
      } catch (error) {
        // Storage full before anything could be moved (the bin's own folder could not be made): nothing went.
        if (!isStorageFull(error)) throw error;
        put = { slots: [], failures: toBin.map(p => ({ name: baseName(p), path: p, reason: error instanceof Error ? error.message : String(error), full: p })) };
      }
      const { slots } = put;
      let failures = put.failures;
      // With storage full the bin cannot take anything (each item needs a small new record there), so "Empty the Recycle
      // Bin" may be no help at all: these can still be deleted for good, which frees room. Asked first, as always.
      const full = failures.filter(f => f.full).map(f => f.full!);
      if (full.length) {
        const list = full.slice(0, 5).map(p => `“${baseName(p)}”`).join(', ') + (full.length > 5 ? ` and ${full.length - 5} more` : '');
        const ok = await this.shell.dialogs.confirm({
          title: 'Storage is full',
          text: `Your storage is full, so ${list} cannot be moved to the Recycle Bin. Confirm delete: ${full.length === 1 ? 'it' : 'they'} will be deleted for good and cannot be restored.`,
          ok: 'Delete for good',
          danger: true,
        });
        if (ok) {
          await this.shell.fs.remove(full);
          this.shell.toast(`Deleted ${plural(full.length, 'item')} for good.`);
          done.gone += full.length;
          done.kept -= full.length;
        }
        failures = failures.filter(f => !f.full);
      }
      // A move that failed because the item is not there any more: the delete's aim is met, so no box for it. Any other
      // failure (the item still there, or the look itself failing) is still named.
      const vanished = new Set<string>();
      for (const f of failures) {
        if (f.path && (await this.shell.fs.stat(f.path).then(e => !e, () => false))) vanished.add(f.path);
      }
      if (vanished.size) {
        failures = failures.filter(f => !f.path || !vanished.has(f.path));
        done.kept -= vanished.size;
      }
      done.binned = slots.length;
      done.kept -= slots.length;
      if (slots.length) {
        // The one that went: not allowed[0], which may have been too big for the Bin, nor one that failed to move (a
        // storage-full one included, also once deleted for good). Told apart by path: from a search, two items of one
        // name are two items.
        const stayed = new Set(put.failures.map(f => f.path ?? f.full));
        const moved = slots.length === 1 ? (toBin.find(p => !stayed.has(p)) ?? toBin[0]) : '';
        this.shell.toast(
          slots.length === 1 ? `Moved “${baseName(moved)}” to the Recycle Bin.` : `Moved ${plural(slots.length, 'item')} to the Recycle Bin.`,
          { label: 'Undo', run: () => void this.undoDelete(slots) },
        );
      }
      if (failures.length) await this.failed('Some items could not be deleted', failures);
      if (put.unplaced?.length) {
        const names = put.unplaced.slice(0, 5).map(n => `“${n}”`).join(', ') + (put.unplaced.length > 5 ? ` and ${put.unplaced.length - 5} more` : '');
        await this.shell.dialogs.alert('Moved to the Recycle Bin', `${names} ${put.unplaced.length === 1 ? 'is' : 'are'} in the Recycle Bin, but where ${put.unplaced.length === 1 ? 'it' : 'they'} came from could not be saved, so Restore will put ${put.unplaced.length === 1 ? 'it' : 'them'} in Documents.`);
      }
    } catch (error) {
      await this.shell.report('Could not delete', error);
    }
    return done;
  }

  /** Total bytes in a file, or in everything inside a folder. */
  async treeSize(path: string): Promise<number> {
    const entry = await this.shell.fs.stat(path);
    if (!entry) return 0;
    return entry.kind === 'file' ? entry.size : this.folderBytes(path);
  }

  /**
   * Total bytes inside a folder, from each folder's own list: a file's size is in its folder's entry, so each folder is
   * read once (a lookup per file read the folder again for every file, minutes for a few thousand).
   */
  private async folderBytes(path: string): Promise<number> {
    let total = 0;
    for (const child of await this.shell.fs.list(path, true)) {
      total += child.kind === 'file' ? child.size : await this.folderBytes(joinPath(path, child.name));
    }
    return total;
  }

  /** Items over the Recycle Bin's size limit are set apart: they need a yes before they are deleted for good. */
  async splitByLimit(paths: string[]): Promise<{ toBin: string[]; over: Array<{ path: string; size: number }> }> {
    const limit = this.shell.session.data.bin.limitMb * 1024 * 1024;
    const toBin: string[] = [];
    const over: Array<{ path: string; size: number }> = [];
    for (const path of paths) {
      const size = await this.treeSize(path);
      if (size > limit) over.push({ path, size });
      else toBin.push(path);
    }
    return { toBin, over };
  }

  /**
   * The Undo on a delete's message. The person may have restored some of it from the Recycle Bin by hand meanwhile (or
   * emptied the bin): those are already done, so only what is still in the bin is restored, and nothing is said about
   * the rest.
   */
  async undoDelete(slots: string[]): Promise<void> {
    const still: string[] = [];
    for (const slot of slots) {
      // Gone, or there but empty: already done. One that cannot be looked at just now is tried anyway, so a real
      // failure is still reported.
      const path = `${TRASH_DIR}/${slot}`;
      if (!(await this.shell.fs.exists(path).catch(() => true))) continue;
      const inside = await this.shell.fs.list(path, true).catch(() => null);
      if (!inside || inside.length) still.push(slot);
    }
    if (still.length) await this.restoreFromBin(still);
  }

  /** Slots a restore is putting back now: a second press of Restore (a double-click, Enter twice) leaves them to it. */
  private restoring = new Set<string>();

  async restoreFromBin(slots: string[]): Promise<void> {
    slots = slots.filter(s => !this.restoring.has(s));
    if (!slots.length) return;
    for (const s of slots) this.restoring.add(s);
    try {
      const { restored, failures } = await this.shell.bin.restore(slots);
      const moved = restored.filter(r => r.fallback);
      const names = (list: typeof restored) => list.map(m => `“${m.name}”`).join(', ');
      // Several put back at once: the ones whose names were taken are named, as one put back alone is.
      const renamed = restored.length > 1 ? restored.filter(r => r.renamed) : [];
      const renamedWords = renamed.length ? `${names(renamed)} came back under ${renamed.length === 1 ? 'a new name, as its name was' : 'new names, as their names were'} taken.` : '';
      if (moved.length) {
        // Two reasons, said apart: the folder it came from is gone, or where it came from was never known.
        const gone = moved.filter(m => !m.unknown);
        const unknown = moved.filter(m => m.unknown);
        const put = (list: typeof moved) => (list.length === 1 ? 'it was' : 'they were');
        await this.shell.dialogs.alert('Restored to a different folder', [
          gone.length ? `The original ${gone.length === 1 ? 'folder' : 'folders'} of ${names(gone)} ${gone.length === 1 ? 'is' : 'are'} gone, so ${put(gone)} put in ${gone[0].to.slice(1)}.` : '',
          unknown.length ? `Where ${names(unknown)} came from is not known, so ${put(unknown)} put in ${unknown[0].to.slice(1)}.` : '',
          renamedWords,
        ].filter(Boolean).join(' '));
      } else if (restored.length) {
        this.shell.toast(restored.length === 1 ? `Restored “${restored[0].name}”.` : `Restored ${plural(restored.length, 'item')}.${renamedWords ? ' ' + renamedWords : ''}`);
      }
      if (failures.length) await this.failed('Some items could not be restored', failures);
    } catch (error) {
      await this.shell.report('Could not restore', error);
    } finally {
      for (const s of slots) this.restoring.delete(s);
    }
  }

  // ---- Cut, copy, paste, move ----------------------------------------------------------------------------------

  setClipboard(mode: 'copy' | 'cut', paths: string[]): void {
    // Copying leaves the original as it was, so a standard folder (Documents...) may be copied; only the top folder and
    // the desktop's own System folder may not. Cut moves, so it takes only what may be moved.
    const why = (p: string) => (mode === 'cut' ? protectedReason(p) : copyReason(p));
    const usable = paths.filter(p => !why(p));
    this.shell.clipboard = usable.length ? { mode, paths: usable } : null;
    this.shell.clipboardChanged.emit();
    if (!usable.length && paths.length) void this.shell.dialogs.alert(mode === 'cut' ? 'Nothing to cut' : 'Nothing to copy', why(paths[0]) ?? 'That cannot be copied.');
  }

  /** Returns the paths of what was put in the folder (copies, or the moved items under their new names), for the view to select. */
  async paste(destFolder: string): Promise<string[]> {
    const clip = this.shell.clipboard;
    if (!clip) return [];
    const refused = destinationReason(destFolder);
    if (refused) {
      await this.shell.dialogs.alert('Cannot paste here', refused);
      return [];
    }
    try {
      if (clip.mode === 'copy') {
        const copies = await this.shell.fs.copy(clip.paths, destFolder);
        return copies.map(e => joinPath(destFolder, e.name));
      }
      // What could not be moved stays on the clipboard, ready to paste again; what moved (or was skipped) leaves it.
      const { left, placed } = await this.moveInto(clip.paths, destFolder);
      if (this.shell.clipboard === clip) {
        this.shell.clipboard = left.length ? { mode: 'cut', paths: left } : null;
        this.shell.clipboardChanged.emit();
      }
      return placed;
    } catch (error) {
      await this.shell.report('Could not paste', error);
      return [];
    }
  }

  /**
   * Moves paths into a folder, one at a time so one failure does not stop the rest. A name already taken there is never
   * replaced: the person is asked first whether to keep both (the moved item gets " (2)" added, in the same change as
   * the move, so it is never renamed where it stood) or to skip those items. Returns the paths that were not moved
   * because something went wrong (or the question was cancelled), for the clipboard to keep, and where each moved one now is.
   */
  async moveInto(paths: string[], destFolder: string): Promise<{ left: string[]; placed: string[] }> {
    const fs = this.shell.fs;
    const refused = destinationReason(destFolder);
    if (refused) {
      await this.shell.dialogs.alert('Cannot move there', refused);
      return { left: [...paths], placed: [] };
    }
    const failures: Failure[] = [];
    const left: string[] = [];
    const todo: string[] = [];
    for (const path of paths) {
      const reason = protectedReason(path);
      if (reason) {
        failures.push({ name: baseName(path), reason });
        left.push(path);
      } else if (nameKey(parentPath(path)) !== nameKey(joinPath(destFolder))) {
        todo.push(path);
      }
    }
    let skip = new Set<string>();
    let taken: string[] = [];
    try {
      taken = (await fs.list(destFolder, true)).map(e => nameKey(e.name));
    } catch {
      // The move itself will say what is wrong with the folder.
    }
    const clashing = todo.filter(p => taken.includes(nameKey(baseName(p))));
    if (clashing.length) {
      const where = destFolder === '/' ? 'This desktop' : `“${baseName(destFolder)}”`;
      const named = clashing.slice(0, 5).map(p => `“${baseName(p)}”`).join(', ') + (clashing.length > 5 ? ` and ${clashing.length - 5} more` : '');
      const one = clashing.length === 1;
      const answer = await this.shell.dialogs.ask<'keep' | 'skip' | 'cancel'>({
        title: 'Name already taken',
        text: `${where} already has something called ${named}. Keep both (the one moved gets a number added, nothing is replaced), or skip ${one ? 'it' : 'those'} and move the rest?`,
        buttons: [
          { label: 'Keep both', value: 'keep', primary: true },
          { label: one ? 'Skip it' : 'Skip those', value: 'skip' },
          { label: 'Cancel', value: 'cancel' },
        ],
        cancel: 'cancel',
      });
      if (answer !== 'keep' && answer !== 'skip') return { left: [...paths], placed: [] };
      if (answer === 'skip') skip = new Set(clashing);
    }
    const renamed: string[] = [];
    const placed: string[] = [];
    for (const path of todo) {
      if (skip.has(path)) continue;
      const name = baseName(path);
      try {
        const [moved] = await fs.move([path], destFolder, { keepBoth: true });
        if (moved) placed.push(joinPath(destFolder, moved.name));
        if (moved && moved.name !== name) renamed.push(`“${name}” is now “${moved.name}”`);
      } catch (error) {
        failures.push({ name, reason: describeError(error, { oneFileCall: true }) });
        left.push(path);
      }
    }
    if (renamed.length) this.shell.toast(renamed.length === 1 ? `Moved: ${renamed[0]}.` : `Moved ${plural(renamed.length, 'item')} under new names.`);
    if (failures.length) await this.failed('Some items could not be moved', failures);
    return { left, placed };
  }

  // ---- Properties ----------------------------------------------------------------------------------------------

  async properties(path: string): Promise<void> {
    const entry = await this.shell.fs.stat(path);
    if (!entry) {
      await this.shell.dialogs.alert('Not there any more', 'This item may have been moved or deleted in another window.');
      return;
    }
    let size = entry.kind === 'file' ? formatSize(entry.size) : '';
    if (entry.kind === 'folder') {
      const count = (await this.shell.fs.list(path, true)).length;
      size = plural(count, 'item') + ' inside';
    }
    const rows: Array<[string, string]> = [
      ['Type', fileTypeOf(entry.name, entry.kind).label],
      ['Location', parentPath(path)],
      ['Size', size],
      ['Modified', formatDate(entry.modified)],
    ];
    const kept = versionsOf(entry);
    if (entry.kind === 'file') rows.push(['Earlier versions', kept.length ? `${kept.length} (${formatSize(kept.reduce((n, v) => n + v.size, 0))})` : 'none']);
    const choice = await this.shell.dialogs.ask<'ok' | 'versions'>({
      title: entry.name,
      body: h('dl', { class: 'props' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      buttons: [
        ...(entry.kind === 'file' ? [{ label: 'Earlier versions...', value: 'versions' as const }] : []),
        { label: 'OK', value: 'ok', primary: true },
      ],
      cancel: 'ok',
    });
    if (choice === 'versions') await this.earlierVersions(path);
  }

  // ---- Earlier versions ----------------------------------------------------------------------------------------

  /**
   * The Earlier versions window of a file: each version kept (when it was saved, its size), with Open (a copy of it,
   * downloaded), Restore (the contents there now become a version first, so a restore can be undone) and Delete version.
   */
  async earlierVersions(path: string): Promise<void> {
    const fs = this.shell.fs;
    let picked = '';
    for (;;) {
      let found: { entry: Entry; versions: Version[] };
      try {
        found = await fs.versions(path);
      } catch (error) {
        await this.shell.dialogs.alert('Earlier versions', describeError(error, { oneFileCall: true }));
        return;
      }
      const { entry, versions } = found;
      if (!versions.some(v => v.id === picked)) picked = versions[0]?.id ?? '';
      const list = h('select', { class: 'versions-list', size: String(Math.min(10, Math.max(3, versions.length))), 'aria-label': 'Earlier versions' },
        ...versions.map(v => h('option', { value: v.id, ...(v.id === picked ? { selected: '' } : {}) }, `${formatDate(v.modified)}, ${formatSize(v.size)}`))) as HTMLSelectElement;
      const text = versions.length
        ? `Saved now: ${formatDate(entry.modified)}, ${formatSize(entry.size)}. Choose an earlier version.`
        : 'There are no earlier versions of this file yet. Saving over it keeps the copy from before (at most one every 10 minutes, up to 10, for 30 days).';
      const choice = await this.shell.dialogs.ask<'open' | 'restore' | 'delete' | 'close'>({
        title: `Earlier versions of “${entry.name}”`,
        text,
        body: versions.length ? list : undefined,
        buttons: versions.length
          ? [
              { label: 'Open', value: 'open' },
              { label: 'Restore', value: 'restore' },
              { label: 'Delete version', value: 'delete', danger: true },
              { label: 'Close', value: 'close', primary: true },
            ]
          : [{ label: 'Close', value: 'close', primary: true }],
        cancel: 'close',
        focus: () => (versions.length ? list : null),
      });
      if (choice === 'close') return;
      picked = list.value || picked;
      const v = versions.find(x => x.id === picked);
      if (!v) continue;
      try {
        if (choice === 'open') {
          const bytes = await fs.readVersion(path, v.id);
          this.shell.transfers.save(versionName(entry.name, v.modified), bytes);
        } else if (choice === 'restore') {
          await fs.restoreVersion(path, v.id);
          this.shell.toast(`“${entry.name}” is back as it was on ${formatDate(v.modified)}. What it held before is kept as an earlier version.`);
          picked = '';
        } else if (await this.shell.dialogs.confirm({ title: 'Delete version', text: `Delete the version of “${entry.name}” from ${formatDate(v.modified)} for good? This cannot be undone.`, ok: 'Delete version', danger: true })) {
          await fs.deleteVersion(path, v.id);
          picked = '';
        }
      } catch (error) {
        await this.shell.dialogs.alert('Earlier versions', describeError(error, { oneFileCall: true }));
      }
    }
  }
}

/** The name an earlier version is downloaded as: "Report (2026-12-26 14.05).txt". */
export function versionName(name: string, modified: number): string {
  const d = new Date(modified);
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${stamp})${name.slice(dot)}` : `${name} (${stamp})`;
}
