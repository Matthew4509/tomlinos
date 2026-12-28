// The AI saving a document it works on: always through the app's own Save (surface.saving), only into the file the
// document already has, and never a new name of the AI's choosing. With "Keep the original as a .bak" (on unless the
// person turns it off) the file as it stands is first copied beside it, as <name>.bak, then <name> (2).bak and so on:
// an existing .bak is never written over, and when the copy cannot be made the file is not saved. A copy is made before
// the AI's first save to a file, and again whenever something else has saved it since the AI did, so no version of the
// person's is lost.
import { joinPath, nameKey, parentPath, uniqueName } from '../../fs/names.ts';
import type { FileSystem } from '../../fs/fs.ts';
import { named, plainWords } from './opendoc.ts';
import { reach } from './paths.ts';
import type { DocSurface } from './surfaces.ts';
import type { ToolContext } from './types.ts';

/** The words a change's result ends on until it is saved (opendoc.ts doneWords and the groups' own). */
export const NOT_SAVED_YET = 'It is not saved yet: the person saves it.';

/** For each file system, the copy of each file the AI's last save made (by id). */
const written = new WeakMap<FileSystem, Map<string, string>>();

export interface SaveDone {
  ok: boolean;
  words: string;
  /** Nothing needed saving. */
  nothing?: boolean;
}

export async function saveDocument(doc: DocSurface, ctx: ToolContext): Promise<SaveDone> {
  const saving = doc.saving;
  const open = doc.path();
  if (!saving) return { ok: false, words: `Not saved: ${named(doc)} is only looked at here.` };
  if (open === null) return { ok: false, words: `Not saved: ${named(doc)} has never been saved. The person saves it, and chooses its name.` };
  const rules = (await ctx.host.saving?.()) ?? { auto: false, keepBak: true };
  if (!saving.unsaved()) return { ok: true, nothing: true, words: `Nothing to save: ${named(doc)} is as it was saved.` };
  // The path rules, as for any file (never the System folder or a hidden item).
  const fs = ctx.host.fs;
  const { path, entry } = await reach(fs, open, 'file');
  const key = nameKey(path);
  const mine = written.get(fs) ?? new Map<string, string>();
  written.set(fs, mine);
  let kept = '';
  if (rules.keepBak && mine.get(key) !== entry!.id) {
    try {
      const folder = parentPath(path);
      const bak = uniqueName(`${entry!.name}.bak`, (await fs.list(folder, true)).map(e => e.name));
      await fs.writeFile(joinPath(folder, bak), await fs.readFile(path), { mustBeNew: true });
      kept = ` The file as it was is kept beside it as “${plainWords(bak)}”.`;
    } catch (error) {
      return { ok: false, words: `Not saved: the file as it was could not first be kept as a .bak (${plainWords(error instanceof Error ? error.message : String(error))}).` };
    }
  }
  if (ctx.signal.aborted) return { ok: false, words: `Stopped: ${named(doc)} was not saved.${kept}` };
  // The app's Save may ask the person something of its own (parts it cannot keep, say): Stop does not wait for that.
  const saved = await new Promise<boolean | null>((resolve, reject) => {
    const stopped = () => resolve(null);
    ctx.signal.addEventListener('abort', stopped, { once: true });
    saving.save().then(resolve, reject).finally(() => ctx.signal.removeEventListener('abort', stopped));
  });
  if (saved === null) return { ok: false, words: `Stopped: ${named(doc)} may not be saved.${kept}` };
  if (!saved) return { ok: false, words: `Not saved: ${named(doc)} was not written (the app said why, or the person stopped it).${kept}` };
  const now = doc.path();
  if (now === null || nameKey(now) !== key) return { ok: true, words: `The person saved it under another name, ${named(doc)}.${kept}` };
  const after = await fs.stat(path);
  if (after) mine.set(key, after.id);
  return { ok: true, words: `Saved ${named(doc)}.${kept}` };
}
