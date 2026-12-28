// The Saving group: save_file, a change like any other (a card, or none with Auto-approve), saving an open document
// into its own file through the app's own Save (ai/tools/save.ts).
import { documentFor, named, plainWords, workedOn } from '../opendoc.ts';
import { reach } from '../paths.ts';
import { saveDocument } from '../save.ts';
import type { DocSurface } from '../surfaces.ts';
import { ToolRefused, type Args, type ToolContext, type ToolDef, type ToolGroup, type ToolHost } from '../types.ts';
import { nameKey } from '../../../fs/names.ts';

const savable = (host: ToolHost): DocSurface[] => (host.documents?.() ?? []).filter(d => !!d.saving);

/** The card's choice, kept for the run. */
const chosen = new WeakMap<Args, DocSurface>();

/** The open document named by its path, else the one this answer changed, else the front one that can be saved. */
async function target(args: Args, ctx: ToolContext): Promise<DocSurface> {
  const kept = chosen.get(args);
  if (kept) {
    if (!savable(ctx.host).includes(kept)) throw new ToolRefused(`${named(kept)} is no longer open, so nothing was saved.`);
    return kept;
  }
  if (args.path !== undefined && String(args.path).trim()) {
    const { path, entry } = await reach(ctx.host.fs, args.path, 'file');
    const key = nameKey(path);
    const doc = savable(ctx.host).find(d => {
      const p = d.path();
      return (p !== null && nameKey(p) === key) || !!d.holds?.(key);
    });
    if (!doc) throw new ToolRefused(`“${plainWords(entry!.name)}” is not open, so there is nothing to save in it.`);
    doc.choose?.(key);
    return doc;
  }
  const open = savable(ctx.host);
  const changed = workedOn.get(ctx);
  if (changed && open.includes(changed)) return changed;
  const front = open[0];
  if (!front) throw new ToolRefused('No document that can be saved is open.');
  // The same path rules as any other document tool (a System or hidden file is never seen).
  return documentFor(args, ctx, front.kind);
}

const saveFile: ToolDef = {
  name: 'save_file', group: 'Saving', kind: 'change', repeatable: true,
  description: 'Saves an open document into its own file (the one just changed, else the one in front, when no path is given). Never a new name.',
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'Optional: the open file, like /Documents/letter.docx', maxLength: 1024 } } },
  async describe(args, ctx) {
    const doc = await target(args, ctx);
    const path = doc.path();
    if (path === null) throw new ToolRefused(`${named(doc)} has never been saved. The person saves it, and chooses its name.`);
    await reach(ctx.host.fs, path, 'file');
    chosen.set(args, doc);
    const keep = (await ctx.host.saving?.())?.keepBak ?? true;
    return { what: `Save ${named(doc)}, with everything in its window (your own unsaved changes too)${keep ? ', keeping the file as it was as a .bak' : ''}`, where: path };
  },
  async run(args, ctx) {
    const done = await saveDocument(await target(args, ctx), ctx);
    return { ok: done.ok, words: done.words };
  },
};

export const savingGroup: ToolGroup = { name: 'Saving', tools: [saveFile], offered: host => savable(host).some(d => d.path() !== null) };
