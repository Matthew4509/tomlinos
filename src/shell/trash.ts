// The Recycle Bin. Deleting moves things here; only emptying the bin (or deleting from inside it) destroys them,
// and both ask first. Each deleted item sits in its own slot folder under /System/Trash, keeping its name, and a
// small list (/System/trash.json) remembers where each one came from. Each slot also keeps its own note of that
// (<slot>.json beside it), so a lost or damaged list still knows where every item goes back to.
import { FolderDamaged, FsError, type Entry, type FileSystem } from '../fs/fs.ts';
import { jsonFile, type JsonFile } from './jsonfile.ts';
import { baseName, joinPath, parentPath, splitPath } from '../fs/names.ts';
import { newKey, StoreError } from '../store/store.ts';
import { serverDate } from '../net/fetchjson.ts';

export const TRASH_DIR = '/System/Trash';
const META_PATH = '/System/trash.json';
const FALLBACK_FOLDER = '/Documents';
/** A slot's own note of where its item came from, beside the slot folder. */
const originPath = (slot: string) => `${TRASH_DIR}/${slot}.json`;
/** How long an empty slot is left alone before it is tidied away: one may be filling in another tab or device. */
const EMPTY_SLOT_GRACE = 10 * 60 * 1000;
/** Slot folders read at once when the bin is listed: one after another is slow on a slow link, all at once too many. */
const SLOT_READS_AT_ONCE = 4;

export interface BinItem {
  /** The slot's folder name; identifies the item in every call below. */
  slot: string;
  name: string;
  kind: 'file' | 'folder';
  size: number;
  /** Where it was deleted from, or '' when unknown. */
  from: string;
  deleted: number;
}

interface Meta {
  v: 1;
  items: Array<{ slot: string; name: string; from: string; deleted: number }>;
  /**
   * By slot: when the automatic clearing first saw the item, on the clock of the device that clears. An item goes only
   * when both this and its "deleted" time are past the cutoff, so a device whose clock was behind when it binned
   * something cannot make it look old enough to delete for good.
   */
  seen?: Record<string, number>;
}

type MetaItem = Meta['items'][number];

const isMetaItem = (i: any): i is MetaItem => !!i && typeof i.slot === 'string' && typeof i.name === 'string' && typeof i.from === 'string' && typeof i.deleted === 'number';

function cleanMeta(raw: unknown): Meta | null {
  const r = raw as { v?: unknown; items?: unknown } | null;
  if (!r || r.v !== 1 || !Array.isArray(r.items)) return null;
  const items = r.items.filter(isMetaItem).map(({ slot, name, from, deleted }) => ({ slot, name, from, deleted }));
  const raw2 = (r as { seen?: unknown }).seen;
  const seen: Record<string, number> = {};
  if (raw2 && typeof raw2 === 'object' && !Array.isArray(raw2)) for (const [k, t] of Object.entries(raw2)) if (typeof t === 'number' && Number.isFinite(t)) seen[k] = t;
  return Object.keys(seen).length ? { v: 1, items, seen } : { v: 1, items };
}

/** The whole item lines that can still be read from a damaged list (one cut short, say). */
function mendMeta(text: string): Meta | null {
  const items: MetaItem[] = [];
  for (let at = text.indexOf('{"slot"'); at >= 0; at = text.indexOf('{"slot"', at + 1)) {
    // An item ends at one of the next few "}" (a name may hold one); the first that reads as a whole item is it.
    for (let end = text.indexOf('}', at), tries = 0; end >= 0 && tries < 20; end = text.indexOf('}', end + 1), tries++) {
      try {
        const item: unknown = JSON.parse(text.slice(at, end + 1));
        if (isMetaItem(item)) items.push(item);
        break;
      } catch {
        // Not the end of this item yet.
      }
    }
  }
  return items.length ? { v: 1, items } : null;
}

/** An item put back: its name now and the folder it went to. */
export interface Restored {
  name: string;
  to: string;
  /** Not the folder it came from: that folder is gone, or where it came from is not known (unknown). */
  fallback: boolean;
  unknown: boolean;
  /** Its name was taken there, so it came back with " (2)" added. */
  renamed: boolean;
}

export interface Failure {
  name: string;
  reason: string;
  /** put(): the path of the item that stayed where it was, so it is told apart from another of the same name. */
  path?: string;
  /** put(): the item's path, when it stayed where it was because storage is full (it can still be deleted for good). */
  full?: string;
}

/** Storage is full (the server's quota or file limit, or the browser out of room): a bin slot cannot be made. */
export function isStorageFull(error: unknown): boolean {
  return error instanceof StoreError && error.status === 507;
}

export interface RecycleBinOptions {
  /** Told, in words for the person, when the bin's own folder was damaged and has been mended (see mendNote). */
  onMended?: (words: string) => void;
  /** The server's time now (ms since 1970), or null when it cannot be read; by default from its answer's Date header. */
  serverNow?: () => Promise<number | null>;
}

const serverNow = async (): Promise<number | null> => clearingNow(await serverDate())?.getTime() ?? null;

export class RecycleBin {
  private fs: FileSystem;
  private onMended: ((words: string) => void) | undefined;
  private serverNow: () => Promise<number | null>;
  /** What the last mend of the bin's folder said, for the Recycle Bin window to show; null when none was needed. */
  mendNote: string | null = null;

  constructor(fs: FileSystem, options: RecycleBinOptions = {}) {
    this.fs = fs;
    this.onMended = options.onMended;
    this.serverNow = options.serverNow ?? serverNow;
    this.meta = jsonFile<Meta>(fs, META_PATH, cleanMeta, () => ({ v: 1, items: [] }), { mend: mendMeta });
  }

  /**
   * The list of where each item came from. Missing, it reads as empty: the slots themselves are the source of truth.
   * Damaged, what can still be read of it is kept (and the damaged copy set aside as trash.damaged-*.json), so a cut-short
   * list never costs the other items their "deleted from". Before a change it is read strictly: a list that is there but
   * could not be read (the server out of reach, say) throws, so the change is not written over it.
   */
  private readonly meta: JsonFile<Meta>;

  private readMeta(): Promise<Meta> {
    return this.meta.load();
  }

  /**
   * Changes the list on top of the copy there now, so two deletes (or a delete and a restore) close together, in this
   * window or another, never drop each other's lines. A copy saved in between is read again and the change redone.
   */
  private async changeMeta(apply: (meta: Meta) => void): Promise<void> {
    await this.meta.change(apply);
  }

  /** The slot folders, or none when the bin was never made. */
  private async slotFolders(): Promise<Entry[]> {
    return (await this.binEntries()).filter(e => e.kind === 'folder');
  }

  /**
   * Everything in the bin's folder: the slots and their origin notes; none when the bin was never made. A bin folder
   * (or System folder) whose record is damaged is mended first (FileSystem.mendFolder), never read as an empty bin.
   */
  private async binEntries(): Promise<Entry[]> {
    try {
      return await this.fs.list(TRASH_DIR, true);
    } catch (error) {
      if (error instanceof FolderDamaged) {
        await this.mend();
        return this.fs.list(TRASH_DIR, true);
      }
      if (error instanceof FsError) return [];
      throw error;
    }
  }

  /** Mends the System folder and the bin's folder where damaged, and says so once for each. */
  private async mend(): Promise<void> {
    for (const path of ['/System', TRASH_DIR]) {
      const mended = await this.fs.mendFolder(path);
      if (!mended) continue;
      const kept = mended.keptAs ? `A copy of the damaged list was kept as “${mended.keptAs}”.` : 'Part of that list was missing altogether.';
      let words: string;
      if (path === TRASH_DIR) {
        const items = mended.entries.filter(e => e.kind === 'folder').length;
        words = items
          ? `The Recycle Bin's own list of what it holds was damaged. ${items === 1 ? '1 item' : `${items} items`} could still be read and ${items === 1 ? 'is' : 'are'} shown. ${kept} Nothing was deleted.`
          : `The Recycle Bin's own list of what it holds was damaged and none of it could be read, so the bin shows as empty. ${kept} Nothing was deleted: what it held is still kept, and a store check on the server can find it.`;
      } else {
        words = `The desktop's System folder was damaged. ${mended.entries.length === 1 ? '1 entry' : `${mended.entries.length} entries`} in it could still be read. ${kept} Nothing was deleted.`;
      }
      this.mendNote = words;
      this.onMended?.(words);
    }
  }

  /**
   * The slot's own note of where its item came from (`<slot>.json` beside the slot), read only when the list has no
   * line for it: a lost or damaged list then still knows where each item goes back to. Null when there is none.
   */
  private async originOf(slot: string): Promise<{ from: string; deleted: number } | null> {
    try {
      const raw = JSON.parse(await this.fs.readText(originPath(slot))) as { from?: unknown; deleted?: unknown };
      return typeof raw.from === 'string' && typeof raw.deleted === 'number' ? { from: raw.from, deleted: raw.deleted } : null;
    } catch {
      return null;
    }
  }

  /** Takes a slot's origin note away with it (an item restored or destroyed); a note left behind is tidied when listed. */
  private dropOrigin(slot: string): Promise<void> {
    return this.fs.remove([originPath(slot)]).then(() => {}, () => {});
  }

  private async ensureDir(): Promise<void> {
    // A damaged bin folder is mended rather than met with "That name is kept for the desktop itself".
    await this.binEntries();
    await this.fs.ensureFolder('/System', { hidden: true });
    await this.fs.ensureFolder(TRASH_DIR, { hidden: true });
  }

  /** What is in the bin, newest first. */
  /** Slots made by put() whose item is still on its way in: empty for a moment, and never to be tidied away. */
  private filling = new Set<string>();
  /** Item names by slot, as last seen here: a failure names the item even once its slot and line are gone. */
  private known = new Map<string, string>();

  async list(): Promise<BinItem[]> {
    const entries = await this.binEntries();
    const slots = entries.filter(e => e.kind === 'folder');
    const notes = new Set(entries.filter(e => e.kind === 'file').map(e => e.name));
    const meta = await this.readMeta();
    // Origin notes whose slot is gone (a restore or destroy that could not tidy up), once past the grace time.
    const slotNames = new Set(slots.map(e => e.name));
    for (const note of entries) {
      if (note.kind !== 'file' || !note.name.endsWith('.json')) continue;
      if (!slotNames.has(note.name.slice(0, -5)) && Date.now() - note.modified > EMPTY_SLOT_GRACE) void this.fs.remove([`${TRASH_DIR}/${note.name}`]).catch(() => {});
    }
    // Each slot's folder is what is really in the bin: read a few at a time, then gone through one by one as before.
    const insides: (Entry | undefined)[] = new Array(slots.length);
    let next = 0;
    const reader = async (): Promise<void> => {
      while (next < slots.length) {
        const i = next++;
        insides[i] = (await this.fs.list(`${TRASH_DIR}/${slots[i].name}`, true))[0];
      }
    };
    await Promise.all(Array.from({ length: Math.min(SLOT_READS_AT_ONCE, slots.length) }, reader));
    const items: BinItem[] = [];
    for (const [at, slot] of slots.entries()) {
      const inside = insides[at];
      if (!inside) {
        // An empty slot (a restore that moved its item out but could not tidy up) is removed when seen, so the count is
        // right. Not one being filled now, here or in another tab or device (a slot made in the last minutes): removing
        // it would take the item being deleted with it once its move lands.
        const fresh = Date.now() - slot.modified < EMPTY_SLOT_GRACE;
        if (!this.filling.has(slot.name) && !fresh) {
          await this.fs.remove([`${TRASH_DIR}/${slot.name}`]).catch(() => {});
          await this.dropOrigin(slot.name);
        }
        continue;
      }
      const info = meta.items.find(i => i.slot === slot.name) ?? (notes.has(`${slot.name}.json`) ? await this.originOf(slot.name) : null);
      this.known.set(slot.name, inside.name);
      items.push({
        slot: slot.name,
        name: inside.name,
        kind: inside.kind,
        size: inside.size,
        from: info?.from ?? '',
        deleted: info?.deleted ?? slot.modified,
      });
    }
    return items.sort((a, b) => b.deleted - a.deleted);
  }

  /** How many items: the slot folders alone (one request, not one per item: it runs on every change to the bin). */
  async count(): Promise<number> {
    return (await this.slotFolders()).length;
  }

  /**
   * Moves paths into the bin one at a time, so one failure does not stop the rest. Returns what happened. `unplaced`:
   * the names of items that are in the bin but whose old place could not be saved at all (neither the list nor their
   * own note), so a restore would send them to Documents.
   */
  async put(paths: string[]): Promise<{ slots: string[]; failures: Failure[]; unplaced?: string[] }> {
    await this.ensureDir();
    const slots: string[] = [];
    const failures: Failure[] = [];
    const now = Date.now();
    const added: Meta['items'] = [];
    const noted = new Set<string>();
    for (const path of paths) {
      const name = baseName(path);
      const slot = newKey();
      this.filling.add(slot);
      try {
        await this.fs.mkdir(`${TRASH_DIR}/${slot}`, { hidden: true });
        try {
          await this.fs.move([path], `${TRASH_DIR}/${slot}`);
        } catch (error) {
          await this.fs.remove([`${TRASH_DIR}/${slot}`]).catch(() => {});
          throw error;
        }
        slots.push(slot);
        this.known.set(slot, name);
        added.push({ slot, name, from: joinPath(path), deleted: now });
        // The slot's own note of where it came from, kept beside it: the list below can be lost or damaged.
        await this.fs.writeText(originPath(slot), JSON.stringify({ from: joinPath(path), deleted: now }), { hidden: true, mustBeNew: true }).then(
          () => void noted.add(slot),
          () => {
            // The list still holds it.
          },
        );
      } catch (error) {
        failures.push({ name, path, reason: error instanceof Error ? error.message : String(error), ...(isStorageFull(error) ? { full: path } : {}) });
      } finally {
        this.filling.delete(slot);
      }
    }
    if (added.length) {
      try {
        await this.changeMeta(meta => void meta.items.push(...added));
      } catch {
        // The items are in the bin whatever happened to the list (the server busy, say), so this is not a failed
        // delete; each slot's own note still says where its item came from. Only an item with no note is said.
        const unplaced = added.filter(a => !noted.has(a.slot)).map(a => a.name);
        if (unplaced.length) return { slots, failures, unplaced };
      }
    }
    return { slots, failures };
  }

  /**
   * Puts items back where they came from. If the old folder is gone they go to Documents, and a name already taken
   * there gets " (2)" added. Returns where each ended up. Folders go back before what was inside them, so a file and
   * its folder restored together end up together again.
   */
  async restore(slots: string[]): Promise<{ restored: Restored[]; failures: Failure[] }> {
    // Read strictly: a list that could not be read would send everything to Documents as "location unknown".
    const meta = await this.meta.read();
    const restored: Restored[] = [];
    const failures: Failure[] = [];
    const done: string[] = [];
    // Items with no line in the list: where their slot's own note says they came from.
    const noted = new Map<string, string>();
    for (const slot of slots) if (!meta.items.some(i => i.slot === slot)) noted.set(slot, (await this.originOf(slot))?.from ?? '');
    const fromOf = (slot: string) => meta.items.find(i => i.slot === slot)?.from ?? noted.get(slot) ?? '';
    const depth = (slot: string) => splitPath(fromOf(slot)).length;
    for (const slot of [...slots].sort((a, b) => depth(a) - depth(b))) {
      const slotPath = `${TRASH_DIR}/${slot}`;
      // Shown to the person: the item's own name, never the slot id (which means nothing to them).
      let name = meta.items.find(i => i.slot === slot)?.name ?? this.known.get(slot) ?? 'An item';
      try {
        const slotEntry = await this.fs.stat(slotPath);
        const inside = slotEntry?.kind === 'folder' ? (await this.fs.list(slotPath, true))[0] : undefined;
        if (!inside) throw new FsError('It is not in the Recycle Bin any more.');
        name = inside.name;
        const from = fromOf(slot);
        let dest = from ? parentPath(from) : FALLBACK_FOLDER;
        let fallback = !from;
        const destEntry = dest === '/' ? { kind: 'folder' } : await this.fs.stat(dest);
        if (!destEntry || destEntry.kind !== 'folder') {
          dest = FALLBACK_FOLDER;
          fallback = true;
        }
        // Moved with " (2)" added if its name is taken, in one change: nothing is renamed and then left in the bin.
        const [moved] = await this.fs.move([`${slotPath}/${inside.name}`], dest, { keepBoth: true });
        await this.fs.remove([slotPath]).catch(() => {
          // The item is back; the empty slot goes when the bin is next listed.
        });
        await this.dropOrigin(slot);
        done.push(slot);
        // unknown: no record of where it came from, as against a known folder that is gone.
        restored.push({ name: moved?.name ?? inside.name, to: dest, fallback, unknown: !from, renamed: !!moved && moved.name !== inside.name });
      } catch (error) {
        failures.push({ name, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    if (done.length) await this.dropLines(done);
    return { restored, failures };
  }

  /**
   * Takes the lines of items restored or destroyed out of the list. The items have gone from the bin whatever happens
   * here, and the slots are what the bin shows, so a list that could not be saved (the server busy, say) is not a
   * failed restore or delete: the lines left behind name slots that are gone, and the bin never shows them.
   */
  private async dropLines(slots: string[]): Promise<void> {
    await this.changeMeta(m => void (m.items = m.items.filter(i => !slots.includes(i.slot)), forget(m, slots))).catch(() => {});
  }

  /** Destroys items for good. The caller has already asked the person. */
  async destroy(slots: string[]): Promise<{ failures: Failure[] }> {
    const failures: Failure[] = [];
    const gone: string[] = [];
    for (const slot of slots) {
      try {
        await this.fs.remove([`${TRASH_DIR}/${slot}`]);
        await this.dropOrigin(slot);
        gone.push(slot);
      } catch (error) {
        failures.push({ name: this.known.get(slot) ?? 'An item', reason: error instanceof Error ? error.message : String(error) });
      }
    }
    if (gone.length) await this.dropLines(gone);
    return { failures };
  }

  /**
   * The items the automatic clearing would destroy at this cutoff (ms since 1970): deleted before it, and also first
   * seen here (see Meta.seen) before it, because the "deleted" time comes from the clock of the device that binned the
   * item, which may have been behind. Items not seen before are noted now and kept. Two requests when nothing is new.
   * "Seen" is the server's time, as the cutoff is: this device's clock, a month slow, would note an item as seen a month
   * ago and clear it at once. When the server's time cannot be read, the new items are not noted, so none of them goes.
   */
  async dueBefore(cutoff: number): Promise<string[]> {
    const slots = await this.slotFolders();
    if (!slots.length) return [];
    const meta = await this.readMeta();
    let seen = meta.seen ?? {};
    const unseen = slots.filter(s => typeof seen[s.name] !== 'number').map(s => s.name);
    const now = unseen.length ? await this.serverNow() : null;
    if (unseen.length && now !== null) {
      const there = new Set(slots.map(s => s.name));
      try {
        const written = await this.meta.change(m => {
          const next: Record<string, number> = {};
          // Only slots still in the bin keep a line, so the list does not grow with items long gone.
          for (const [k, t] of Object.entries(m.seen ?? {})) if (there.has(k)) next[k] = t;
          for (const k of unseen) next[k] ??= now;
          m.seen = next;
        });
        seen = written.seen ?? {};
      } catch {
        // Not noted (the server busy, say): those items are taken as seen just now, so none of them goes this time.
        seen = { ...seen };
        for (const k of unseen) seen[k] ??= now;
      }
    }
    // Not noted (the server's time unread): those items have no seen time, so none of them goes this time.
    const due = (slot: Entry) => (meta.items.find(i => i.slot === slot.name)?.deleted ?? slot.modified) < cutoff && (seen[slot.name] ?? Infinity) < cutoff;
    return slots.filter(due).map(s => s.name);
  }

  /** Destroys the items dueBefore() gives. Returns how many went. */
  async purgeBefore(cutoff: number): Promise<number> {
    const old = await this.dueBefore(cutoff);
    if (!old.length) return 0;
    const { failures } = await this.destroy(old);
    return old.length - failures.length;
  }

  /**
   * Empties the bin. `slots`: the items the person was shown when asked, so an item binned while the question was up
   * (in another window or tab) is left alone. Without it, everything in the bin now goes.
   */
  async empty(slots?: string[]): Promise<{ failures: Failure[] }> {
    if (!slots) return this.destroy((await this.list()).map(i => i.slot));
    // One restored or deleted elsewhere meanwhile is already gone: nothing to report about it.
    const there = new Set((await this.slotFolders()).map(s => s.name));
    return this.destroy(slots.filter(s => there.has(s)));
  }
}

/** Drops the "first seen" times of slots that are gone from the bin. */
function forget(meta: Meta, slots: string[]): void {
  if (!meta.seen) return;
  for (const s of slots) delete meta.seen[s];
  if (!Object.keys(meta.seen).length) delete meta.seen;
}

/** When the bin's automatic clearing would delete an item deleted at some time: items older than this go. */
/**
 * The time the Recycle Bin's automatic clearing goes by: the server's clock (its answer's Date header), not this
 * device's, which can be set wrong (a clock a year fast would make every item look a year old and clear it for good).
 * Null when the server's time cannot be read: the clearing then waits for the next time.
 */
export function clearingNow(serverDate: string | null): Date | null {
  if (!serverDate) return null;
  const at = Date.parse(serverDate);
  return Number.isFinite(at) ? new Date(at) : null;
}

export function purgeCutoff(clear: 'days' | 'daily' | 'never', days: number, now = new Date()): number | null {
  if (clear === 'never') return null;
  if (clear === 'daily') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return now.getTime() - days * 86400000;
}
