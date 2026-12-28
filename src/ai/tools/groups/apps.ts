// The Apps group: which apps there are and which is in front (look), and opening one, or a file in one (change: a card
// first). Opening is all it does: what happens in the app then is the person's to do.
import { fileTypeOf } from '../../../shell/filetypes.ts';
import { nameKey } from '../../../fs/names.ts';
import { reach } from '../paths.ts';
import { ToolRefused, type ToolContext, type ToolDef, type ToolGroup } from '../types.ts';

/** An app by its id or its title, in any case ("Light Notes", "editor"). */
function findApp(ctx: ToolContext, asked: unknown): { id: string; title: string } {
  const want = String(asked ?? '').trim().toLowerCase();
  const apps = ctx.host.apps();
  const app = apps.find(a => a.id.toLowerCase() === want) ?? apps.find(a => a.title.toLowerCase() === want);
  if (!app) throw new ToolRefused(`There is no app called "${want.slice(0, 60)}". Use list_apps to see them.`);
  return app;
}

/** The file to open and the app that opens it: one that opens this kind of file, the first such when none is named. */
async function fileAndApp(ctx: ToolContext, path: unknown, app: unknown) {
  const { path: at, entry } = await reach(ctx.host.fs, path);
  if (!entry) throw new ToolRefused('Name a file or folder inside your folders, like /Documents/notes.txt.');
  const type = fileTypeOf(entry.name, entry.kind);
  const apps = ctx.host.apps();
  const fits = type.apps.map(id => apps.find(a => a.id === id)).filter((a): a is { id: string; title: string } => !!a);
  if (!fits.length) throw new ToolRefused(`No app on this desktop opens a ${type.label.toLowerCase()}.`);
  if (app === undefined || app === '') return { path: at, name: entry.name, app: fits[0] };
  const chosen = findApp(ctx, app);
  if (!fits.some(a => a.id === chosen.id)) throw new ToolRefused(`${chosen.title} does not open a ${type.label.toLowerCase()}. These do: ${fits.map(a => a.title).join(', ')}.`);
  return { path: at, name: entry.name, app: chosen };
}

const listApps: ToolDef = {
  name: 'list_apps', group: 'Apps', kind: 'look',
  description: 'Lists the apps on this desktop, by id and name.',
  parameters: { type: 'object', properties: {} },
  async run(_args, ctx) {
    const apps = ctx.host.apps();
    return { ok: true, words: `${apps.length} apps:`, data: { from: 'the app list', text: apps.map(a => `${a.id}: ${a.title}`).join('\n') } };
  },
};

const whichAppIsOpen: ToolDef = {
  name: 'which_app_is_open', group: 'Apps', kind: 'look',
  description: 'Says which app is in front, the file it shows, and which app the person asked from.',
  parameters: { type: 'object', properties: {} },
  async run(_args, ctx) {
    const front = ctx.host.frontApp();
    const from = ctx.host.openedFrom();
    const fromTitle = from ? ctx.host.apps().find(a => a.id === from)?.title ?? from : null;
    const lines = [
      front ? `In front: ${front.title} (${front.id})${front.file ? `, showing ${front.file}` : ''}` : 'No other app is open.',
      ...(fromTitle ? [`The person asked from: ${fromTitle}`] : []),
    ];
    return { ok: true, words: 'Open now:', data: { from: 'the open windows', text: lines.join('\n') } };
  },
};

const openApp: ToolDef = {
  name: 'open_app', group: 'Apps', kind: 'change',
  description: 'Opens an app (by id or name) in a new window.',
  parameters: { type: 'object', properties: { app: { type: 'string', description: 'The app\'s id or name, from list_apps', maxLength: 80 } }, required: ['app'] },
  async describe(args, ctx) {
    const app = findApp(ctx, args.app);
    const open = alreadyShowing(ctx, app.id);
    return open ? { what: `Use ${app.title}, already open`, where: open } : { what: `Open ${app.title}`, where: 'a new window' };
  },
  async run(args, ctx) {
    const app = findApp(ctx, args.app);
    // Already showing a document: a second, empty window would take the tools away from it (a drawing made there
    // instead of in the open file). The open one is used.
    const open = alreadyShowing(ctx, app.id);
    if (open) return { ok: true, words: `${app.title} is already open, showing ${open}: the tools work on that. No new window was opened; use open_file_in for another file.` };
    await ctx.host.openApp(app.id);
    return { ok: true, words: `Opened ${app.title}.` };
  },
};

const openFileIn: ToolDef = {
  name: 'open_file_in', group: 'Apps', kind: 'change',
  description: 'Opens a file or folder in an app that opens that kind of file (the usual one when no app is named).',
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'Like /Documents/notes.txt', maxLength: 1024 }, app: { type: 'string', description: 'Optional: the app\'s id or name', maxLength: 80 } }, required: ['path'] },
  async describe(args, ctx) {
    const f = await fileAndApp(ctx, args.path, args.app);
    return { what: `Open “${f.name}” in ${f.app.title}`, where: f.path };
  },
  async run(args, ctx) {
    const f = await fileAndApp(ctx, args.path, args.app);
    await ctx.host.openApp(f.app.id, f.path);
    const shown = await documentShown(ctx, f.app.id, f.path);
    return { ok: true, words: `Opened it in ${f.app.title}.${shown ? '' : ' Its document has not shown yet (the app may be asking the person something, or could not read the file), so do not change anything else in its place.'}` };
  },
};

/** The file (or "an unsaved document") an open window of `app` shows to the tools, or null when none does. */
function alreadyShowing(ctx: ToolContext, app: string): string | null {
  const doc = ctx.host.documents?.().find(d => d.app === app);
  if (!doc) return null;
  const path = doc.path();
  return path ? `“${path}”` : 'an unsaved document';
}

/** The apps whose window offers its document to the tools once the file is read (ai/tools/surfaces.ts). */
const DOCUMENT_APPS = ['write', 'editor', 'notepadpro', 'sheet', 'pdf', 'reader', 'photoedit', 'photos', 'cad'];
const SHOWN_WAIT_MS = 8000;

/**
 * Waits (a few seconds at most) until the opened file's document is offered, so the next step can read and change it:
 * a window reads its file after it appears.
 */
async function documentShown(ctx: ToolContext, app: string, path: string): Promise<boolean> {
  if (!ctx.host.documents || !DOCUMENT_APPS.includes(app)) return true;
  const key = nameKey(path);
  const until = Date.now() + SHOWN_WAIT_MS;
  while (!ctx.signal.aborted && Date.now() < until) {
    const shown = ctx.host.documents().some(d => {
      const p = d.path();
      return d.app === app && ((p !== null && nameKey(p) === key) || !!d.holds?.(key));
    });
    if (shown) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

export const appsGroup: ToolGroup = { name: 'Apps', tools: [listApps, whichAppIsOpen, openApp, openFileIn] };
