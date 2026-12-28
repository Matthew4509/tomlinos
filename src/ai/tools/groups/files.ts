// The Files group: list a folder, find files, a file's details, and read a text file up to a limit (look); make a file,
// save a copy, move something to the Recycle Bin, make a folder (change: a card first). Every path goes through the
// path rules (paths.ts): the person's own files only, never the System folder or a hidden item. Nothing here deletes
// for good or writes over a file: a new file must have a free name, and the Recycle Bin can put things back.
import { formatSize, plural } from '../../../core/format.ts';
import { joinPath, nameKey, splitExtension, uniqueName } from '../../../fs/names.ts';
import { fileTypeOf } from '../../../shell/filetypes.ts';
import { searchFiles } from '../../../shell/search.ts';
import { folderOf, isTopFolder, reach, reachNew } from '../paths.ts';
import { AGENT_FOLDER } from '../../../apps/aichat/agents.ts';
import { ToolRefused, type Args, type ToolContext, type ToolDef, type ToolGroup } from '../types.ts';

/** The most entries list_files gives, and hits find_files gives. */
export const LIST_MAX = 200;
export const FIND_MAX = 50;
/** The biggest file read_file opens (it gives back only `readLimit` letters of it). */
export const READ_MAX_BYTES = 2 * 1024 * 1024;
/** The most text create_file writes, and the biggest file save_copy copies. */
export const CREATE_MAX_LETTERS = 100_000;
export const COPY_MAX_BYTES = 50 * 1024 * 1024;

const day = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const PATH = { type: 'string', description: 'Like /Documents/notes.txt', maxLength: 1024 } as const;
const CHATS = nameKey(AGENT_FOLDER);
/** The saved AI chats: the chat being had is one of them, and holds every word just asked, so no search reads them. */
const isChats = (path: string): boolean => nameKey(path) === CHATS || nameKey(path).startsWith(`${CHATS}/`);

const listFiles: ToolDef = {
  name: 'list_files', group: 'Files', kind: 'look',
  description: 'Lists what is in one of the person\'s folders (the top folder when none is named).',
  parameters: { type: 'object', properties: { folder: { type: 'string', description: 'Like /Documents', maxLength: 1024 } } },
  async run(args, ctx) {
    const { path } = await reach(ctx.host.fs, args.folder ?? '/', 'folder');
    const entries = (await ctx.host.fs.list(path)).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1));
    const shown = entries.slice(0, LIST_MAX);
    const lines = shown.map(e => (e.kind === 'folder' ? `${e.name}/  (folder)` : `${e.name}  (${formatSize(e.size)}, changed ${day(e.modified)})`));
    const more = entries.length > shown.length ? ` The first ${LIST_MAX} are shown.` : '';
    return { ok: true, words: entries.length ? `${plural(entries.length, 'item')} in the folder.${more}` : 'The folder is empty.', data: { from: `list_files ${path}`, text: lines.join('\n') } };
  },
};

const findFiles: ToolDef = {
  name: 'find_files', group: 'Files', kind: 'look',
  description: 'Finds files and folders whose names hold all the words (with look_inside, text files too). Saved AI chats are left out.',
  parameters: {
    type: 'object',
    properties: {
      words: { type: 'string', description: 'Words to find', maxLength: 200 },
      folder: { type: 'string', description: 'Where to look (all your folders when none is named)', maxLength: 1024 },
      look_inside: { type: 'boolean', description: 'Also look inside text files' },
    },
    required: ['words'],
  },
  async run(args, ctx) {
    const { path } = await reach(ctx.host.fs, args.folder ?? '/', 'folder');
    if (isChats(path)) return { ok: true, words: `Saved AI chats are not searched. Use list_files on ${AGENT_FOLDER} if the person asks what is there.` };
    const lines: string[] = [];
    const enough = new AbortController();
    const stop = () => enough.abort();
    ctx.signal.addEventListener('abort', stop, { once: true });
    try {
      await searchFiles(ctx.host.fs, path, String(args.words), {
        contents: args.look_inside === true,
        skip: isChats,
        signal: enough.signal,
        onHit: hit => {
          if (lines.length >= FIND_MAX) return enough.abort();
          lines.push(`${hit.path}${hit.kind === 'folder' ? '/  (folder)' : `  (${formatSize(hit.size)})`}${hit.snippet ? `\n    ${hit.snippet}` : ''}`);
        },
      });
    } finally {
      ctx.signal.removeEventListener('abort', stop);
    }
    if (ctx.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    if (!lines.length) return { ok: true, words: 'Nothing found.' };
    return { ok: true, words: `${plural(lines.length, 'match', 'matches')}${lines.length >= FIND_MAX ? ` (the first ${FIND_MAX})` : ''}:`, data: { from: `find_files in ${path}`, text: lines.join('\n') } };
  },
};

const fileInfo: ToolDef = {
  name: 'file_info', group: 'Files', kind: 'look',
  description: 'Gives a file\'s or folder\'s kind, size, when it changed and which apps open it.',
  parameters: { type: 'object', properties: { path: PATH }, required: ['path'] },
  async run(args, ctx) {
    const { path, entry } = await reach(ctx.host.fs, args.path);
    if (!entry) return { ok: true, words: 'That is the top folder, which holds your folders.' };
    const type = fileTypeOf(entry.name, entry.kind);
    const apps = ctx.host.apps();
    const opens = type.apps.map(id => apps.find(a => a.id === id)?.title).filter(Boolean);
    const lines = [
      `Path: ${path}`,
      `Kind: ${type.label}`,
      ...(entry.kind === 'file' ? [`Size: ${formatSize(entry.size)}`, `Changed: ${day(entry.modified)}`, `Earlier versions kept: ${entry.versions?.length ?? 0}`] : [`Items inside: ${(await ctx.host.fs.list(path)).length}`]),
      `Opens in: ${opens.length ? opens.join(', ') : 'no app on this desktop'}`,
    ];
    return { ok: true, words: 'Details:', data: { from: `file_info ${path}`, text: lines.join('\n') } };
  },
};

/** Whether bytes look like text: no zero bytes near the start. */
const looksLikeText = (bytes: Uint8Array) => !bytes.subarray(0, 8192).includes(0);

const readFile: ToolDef = {
  name: 'read_file', group: 'Files', kind: 'look',
  description: 'Reads a text file, from first_line on, up to a limit; it says where it stopped so the rest can be asked for.',
  parameters: { type: 'object', properties: { path: PATH, first_line: { type: 'integer', description: 'The line to start at (1 when not given)', minimum: 1, maximum: 10_000_000 } }, required: ['path'] },
  async run(args, ctx) {
    const { path, entry } = await reach(ctx.host.fs, args.path, 'file');
    const type = fileTypeOf(entry!.name);
    if (entry!.size > READ_MAX_BYTES) throw new ToolRefused(`It is too big to read here (${formatSize(entry!.size)}; ${formatSize(READ_MAX_BYTES)} at most). Open it in an app instead.`);
    const bytes = await ctx.host.fs.readFile(path);
    if (!type.searchText && !looksLikeText(bytes)) throw new ToolRefused(`It is a ${type.label.toLowerCase()}, not plain text: read_file reads text files only.`);
    const part = linesFrom(new TextDecoder('utf-8', { fatal: false }).decode(bytes), Number(args.first_line ?? 1), ctx.readLimit);
    const rest = part.last < part.total ? ` There is more: ask again with first_line ${part.last + 1}.` : ' That is the end of the file.';
    return { ok: true, words: `Lines ${part.first} to ${part.last} of ${part.total}.${rest}`, data: { from: `read_file ${path}`, text: part.text } };
  },
};

/** The lines of a text from line `first` on, as many as fit in `limit` letters (read_file, read_document). */
export function linesFrom(all: string, firstAsked: number, limit: number): { text: string; first: number; last: number; total: number } {
  const lines = all.split(/\r?\n/);
  const first = Math.min(firstAsked, Math.max(1, lines.length));
  let text = '';
  let last = first - 1;
  while (last < lines.length && text.length + lines[last].length + 1 <= limit) text += (last >= first ? '\n' : '') + lines[last++];
  if (last === first - 1 && last < lines.length) {
    // One line longer than the limit: its start is given.
    text = lines[last].slice(0, limit);
    last++;
  }
  return { text, first, last, total: lines.length };
}

const createFile: ToolDef = {
  name: 'create_file', group: 'Files', kind: 'change',
  description: 'Makes a new text file with the given text (never over a file that is already there).',
  parameters: { type: 'object', properties: { path: PATH, text: { type: 'string', description: 'What goes in it', maxLength: CREATE_MAX_LETTERS } }, required: ['path', 'text'] },
  async describe(args, ctx) {
    const at = await reachNew(ctx.host.fs, args.path);
    return { what: `Make a new file “${at.name}” with ${plural(String(args.text).length, 'letter')} of text`, where: at.folder };
  },
  async run(args, ctx) {
    const at = await reachNew(ctx.host.fs, args.path);
    await ctx.host.fs.writeText(at.path, String(args.text), { mustBeNew: true });
    return { ok: true, words: `Made ${at.path}.` };
  },
};

/** Where save_copy puts the copy: the folder asked for (or the file's own) and a free name. */
async function copyPlan(args: Args, ctx: ToolContext) {
  const { path, entry } = await reach(ctx.host.fs, args.path, 'file');
  if (entry!.size > COPY_MAX_BYTES) throw new ToolRefused(`It is too big to copy here (${formatSize(entry!.size)}; ${formatSize(COPY_MAX_BYTES)} at most). Use File Explorer.`);
  const { path: folder } = await reach(ctx.host.fs, args.folder ?? folderOf(path), 'folder');
  let name: string;
  if (args.copy_name !== undefined) name = String(args.copy_name);
  else {
    const [stem, ext] = splitExtension(entry!.name);
    name = uniqueName(`${stem} (copy)${ext}`, (await ctx.host.fs.list(folder, true)).map(e => e.name));
  }
  const to = await reachNew(ctx.host.fs, joinPath(folder, name));
  if (nameKey(to.path) === nameKey(path)) throw new ToolRefused('The copy needs a name of its own.');
  return { from: path, fromName: entry!.name, to };
}

const saveCopy: ToolDef = {
  name: 'save_copy', group: 'Files', kind: 'change',
  description: 'Saves a copy of a file, beside it as "<name> (copy)" or with copy_name, or in another folder.',
  parameters: {
    type: 'object',
    properties: { path: PATH, copy_name: { type: 'string', description: 'Optional: the copy\'s name', maxLength: 255 }, folder: { type: 'string', description: 'Optional: the folder to put it in', maxLength: 1024 } },
    required: ['path'],
  },
  async describe(args, ctx) {
    const p = await copyPlan(args, ctx);
    return { what: `Save a copy of “${p.fromName}” as “${p.to.name}”`, where: p.to.folder };
  },
  async run(args, ctx) {
    const p = await copyPlan(args, ctx);
    await ctx.host.fs.writeFile(p.to.path, await ctx.host.fs.readFile(p.from), { mustBeNew: true });
    return { ok: true, words: `Saved a copy as ${p.to.path}.` };
  },
};

/** What move_to_recycle_bin would move: never the top folder or the person's own top folders (Documents...). */
async function binPlan(args: Args, ctx: ToolContext) {
  const { path, entry } = await reach(ctx.host.fs, args.path);
  if (!entry || isTopFolder(path)) throw new ToolRefused('The AI does not move your top folders (Desktop, Documents, Pictures, Videos, Music) to the Recycle Bin.');
  return { path, entry };
}

const moveToRecycleBin: ToolDef = {
  name: 'move_to_recycle_bin', group: 'Files', kind: 'change',
  description: 'Moves a file or folder to the Recycle Bin, where the person can put it back.',
  parameters: { type: 'object', properties: { path: PATH }, required: ['path'] },
  async describe(args, ctx) {
    const { path, entry } = await binPlan(args, ctx);
    return { what: entry.kind === 'folder' ? `Move the folder “${entry.name}” and everything in it to the Recycle Bin (it can be put back from there)` : `Move “${entry.name}” to the Recycle Bin (it can be put back from there)`, where: folderOf(path) };
  },
  async run(args, ctx) {
    const { path } = await binPlan(args, ctx);
    const failed = await ctx.host.recycle([path]);
    if (failed.length) return { ok: false, words: `Could not move it: ${failed[0]}` };
    return { ok: true, words: `Moved ${path} to the Recycle Bin.` };
  },
};

const makeFolder: ToolDef = {
  name: 'make_folder', group: 'Files', kind: 'change',
  description: 'Makes a new folder inside one of the person\'s folders.',
  parameters: { type: 'object', properties: { path: { type: 'string', description: 'Like /Documents/Letters', maxLength: 1024 } }, required: ['path'] },
  async describe(args, ctx) {
    const at = await reachNew(ctx.host.fs, args.path);
    return { what: `Make a new folder “${at.name}”`, where: at.folder };
  },
  async run(args, ctx) {
    const at = await reachNew(ctx.host.fs, args.path);
    await ctx.host.fs.mkdir(at.path);
    return { ok: true, words: `Made the folder ${at.path}.` };
  },
};

export const filesGroup: ToolGroup = { name: 'Files', tools: [listFiles, findFiles, fileInfo, readFile, createFile, saveCopy, moveToRecycleBin, makeFolder] };
