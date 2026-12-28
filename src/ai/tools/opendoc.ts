// Which open document a Documents, Sheet, PDF or Images tool works on: the one named by its path (open in a window), or
// the one in front. The tools work on documents open in their apps, never on a file behind the person's back: a file
// that is not open is refused with words that say to open it first (open_file_in, which asks the person). Every path
// goes through the path rules (paths.ts): a document in the System folder, or hidden, is never reached.
//
// A change remembers, from its card (describe) to its run, which window's document the card named, so a window brought
// to the front while the card waits does not get the change instead. The run checks that document is still open.
import { nameKey } from '../../fs/names.ts';
import { defuse } from './fence.ts';
import { pathParts, reach } from './paths.ts';
import type { DocSurface } from './surfaces.ts';
import { ToolRefused, type Args, type ToolContext, type ToolHost } from './types.ts';

type Kind = DocSurface['kind'];
type Of<K extends Kind> = Extract<DocSurface, { kind: K }>;

/** The apps of each kind, as the words say them. */
const APPS_OF: Record<Kind, string> = { text: 'Write, Light Notes or Light Code', sheet: 'Spreadsheet', pages: 'PDF Viewer or Reader', image: 'Photo Editor or Pictures', cad: 'CAD Draft' };

/** The card's choice, kept for the run (the same arguments object goes to both). */
const chosen = new WeakMap<Args, DocSurface>();

/** Whether the path rules let the AI see this document's file (an unsaved one has none, and is seen). */
function seen(s: DocSurface): boolean {
  const p = s.path();
  if (p === null) return true;
  try {
    return !!pathParts(p);
  } catch {
    return false;
  }
}

/** The document this answer's last change was asked of: what save_file saves when it names none. */
export const workedOn = new WeakMap<ToolContext, DocSurface>();

/** The document a change's card named, for what follows the change (auto-save). */
export const chosenDoc = (args: Args): DocSurface | undefined => chosen.get(args);

/** The open documents of a kind the AI may see, front first. */
export function openOf<K extends Kind>(host: ToolHost, kind: K): Array<Of<K>> {
  return (host.documents?.() ?? []).filter((s): s is Of<K> => s.kind === kind && seen(s));
}

/**
 * The document a call works on: its `path` (open in a window), else the one in front. `prefer`: with no path, the front
 * one of those it likes, when there is one (a picture in Photo Editor before one in Pictures, for a change).
 */
export async function documentFor<K extends Kind>(args: Args, ctx: ToolContext, kind: K, prefer?: (doc: Of<K>) => boolean): Promise<Of<K>> {
  const open = openOf(ctx.host, kind);
  const kept = chosen.get(args);
  if (kept) {
    if (!open.includes(kept as Of<K>)) throw new ToolRefused(`${named(kept)} is no longer open, so nothing was changed.`);
    return kept as Of<K>;
  }
  let doc: Of<K> | undefined;
  if (args.path !== undefined && String(args.path).trim()) {
    const { path, entry } = await reach(ctx.host.fs, args.path, 'file');
    const key = nameKey(path);
    doc = open.find(s => {
      const p = s.path();
      return p !== null && nameKey(p) === key;
    });
    if (!doc) {
      doc = open.find(s => s.holds?.(key));
      doc?.choose?.(key);
    }
    if (!doc) throw new ToolRefused(`“${plainWords(entry!.name)}” is not open in ${APPS_OF[kind]}. Open it first with open_file_in (the person is asked), then ask again.`);
  } else {
    doc = (prefer && open.find(prefer)) || open[0];
    if (!doc) throw new ToolRefused(`No ${APPS_OF[kind]} document is open. Open one first with open_file_in (the person is asked), then ask again.`);
  }
  return doc;
}

/** For a change's card: the document, kept for its run. */
export async function documentForCard<K extends Kind>(args: Args, ctx: ToolContext, kind: K, prefer?: (doc: Of<K>) => boolean): Promise<Of<K>> {
  const doc = await documentFor(args, ctx, kind, prefer);
  chosen.set(args, doc);
  return doc;
}

/** Where a change happens, for its card: the file, or the unsaved document and its app. */
export function whereOf(doc: DocSurface, ctx: ToolContext): string {
  const p = doc.path();
  if (p) return p;
  const app = ctx.host.apps().find(a => a.id === doc.app)?.title ?? doc.app;
  return `the unsaved “${doc.name()}” in ${app}`;
}

/** The app's name, for the words after a change ("one step on Write's Undo"). */
export const appTitle = (doc: DocSurface, ctx: ToolContext): string => ctx.host.apps().find(a => a.id === doc.app)?.title ?? doc.app;

/** The words after a change: done, one Undo step, not saved. */
export function doneWords(doc: DocSurface, ctx: ToolContext, what: string): string {
  return `${what} in ${named(doc)}. It is one step on ${appTitle(doc, ctx)}'s Undo (Ctrl+Z takes it back). It is not saved yet: the person saves it.`;
}

/**
 * Words from a document (its name, a sheet's name in a refusal) put into the harness's own words: on one line, with
 * anything that could pass for a fence, a tool call or a turn marker broken up, as fenced data is.
 */
export const plainWords = (text: string): string => defuse(text).replace(/[\r\n]+/g, ' ');

/** A document's name, quoted, for the words. */
export const named = (doc: DocSurface): string => `“${plainWords(doc.name())}”`;
