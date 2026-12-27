// The path rules every file tool goes through: the AI reaches the signed-in person's own files (their store, which the
// server keeps apart from everyone else's) and nothing of the desktop's own. The System folder (settings, the Recycle
// Bin, recovery copies) and every hidden item are out of reach, whatever way the path is written: upper or lower case,
// the other Unicode spelling, backslashes, "..", a "~" in front. The path is walked here one folder at a time, matched
// as the file system matches names (nameKey), and handed on in its own spelling, so what is checked is what is used.
// A hidden item is answered as "nothing there", so a refusal does not tell the model what the desktop keeps.
import type { Entry, FileSystem } from '../../fs/fs.ts';
import { STANDARD_FOLDERS, SYSTEM_FOLDER } from '../../fs/fs.ts';
import { joinPath, nameKey, nameProblem } from '../../fs/names.ts';
import { ToolRefused } from './types.ts';

export const SYSTEM_WORDS = 'That is the desktop\'s own System folder (its settings and the Recycle Bin), which the AI cannot reach. Your files are in /Desktop, /Documents, /Pictures, /Videos and /Music.';
const MAX_PATH = 1024;
const MAX_DEPTH = 32;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;

/** "nothing there" for a path not found and for one the AI may not see alike. */
const nothing = (shown: string) => new ToolRefused(`There is no file or folder at ${shown} that the AI can reach. Use list_files to see what is there.`);

/**
 * The parts of a path as typed by a model: "/Documents/a.txt", "Documents\\a.txt", "~/Documents/a.txt". Refused: not
 * text, too long, invisible control letters, ".." or "." parts, and anything in the System folder.
 */
export function pathParts(raw: unknown): string[] {
  if (typeof raw !== 'string') throw new ToolRefused('A path must be text, like /Documents/notes.txt.');
  if (raw.length > MAX_PATH) throw new ToolRefused('That path is too long.');
  if (CONTROL.test(raw)) throw new ToolRefused('A path cannot contain invisible control letters.');
  let text = raw.trim().replace(/\\/g, '/');
  if (text === '~' || text.startsWith('~/')) text = text.slice(1);
  const parts = text.split('/').filter(p => p !== '');
  if (parts.some(p => p.trim() === '.' || p.trim() === '..')) throw new ToolRefused('A path cannot use "." or ".." to go up or across: write it from the top, like /Documents/notes.txt.');
  if (parts.length > MAX_DEPTH) throw new ToolRefused('That path has too many folders in it.');
  if (parts.length && nameKey(parts[0]) === nameKey(SYSTEM_FOLDER)) throw new ToolRefused(SYSTEM_WORDS);
  return parts;
}

/** How a path is shown back: in the person's own spelling once found, else as asked. */
const shownPath = (parts: string[]) => joinPath(...parts);

/**
 * An existing item the AI may reach: its path in the file system's own spelling, and its entry (null for the top
 * folder). `want`: the kind it must be.
 */
export async function reach(fs: FileSystem, raw: unknown, want: 'file' | 'folder' | 'any' = 'any'): Promise<{ path: string; entry: Entry | null }> {
  const parts = pathParts(raw);
  let path = '/';
  let entry: Entry | null = null;
  for (let i = 0; i < parts.length; i++) {
    if (entry && entry.kind !== 'folder') throw nothing(shownPath(parts));
    let entries: Entry[];
    try {
      entries = await fs.list(path, true);
    } catch {
      throw nothing(shownPath(parts));
    }
    const key = nameKey(parts[i]);
    const found = entries.find(e => nameKey(e.name) === key);
    if (!found || found.hidden || (path === '/' && nameKey(found.name) === nameKey(SYSTEM_FOLDER))) throw nothing(shownPath(parts));
    entry = found;
    path = joinPath(path, found.name);
  }
  const kind = entry ? entry.kind : 'folder';
  if (want === 'file' && kind !== 'file') throw new ToolRefused(`${path} is a folder, not a file.`);
  if (want === 'folder' && kind !== 'folder') throw new ToolRefused(`${path} is a file, not a folder.`);
  return { path, entry };
}

/** Names the shell opens as something other than a file (an app shortcut starts an app): the AI does not make them. */
const SHELL_ENDINGS = /\.desktop$/i;

/**
 * Where a new item would go: its folder (which must exist, be reachable, and not be the top folder) and a free,
 * allowed name. Nothing is made here.
 */
export async function reachNew(fs: FileSystem, raw: unknown): Promise<{ folder: string; name: string; path: string }> {
  const parts = pathParts(raw);
  if (!parts.length) throw new ToolRefused('Give the new item a name, like /Documents/notes.txt.');
  const name = parts[parts.length - 1].trim();
  const problem = nameProblem(name);
  if (problem) throw new ToolRefused(problem);
  if (SHELL_ENDINGS.test(name)) throw new ToolRefused('The AI does not make app shortcuts (.desktop files).');
  if (parts.length === 1) throw new ToolRefused('Put it inside one of your folders, like /Documents/' + name + '.');
  const { path: folder } = await reach(fs, '/' + parts.slice(0, -1).join('/'), 'folder');
  const taken = (await fs.list(folder, true)).find(e => nameKey(e.name) === nameKey(name));
  if (taken) throw new ToolRefused(taken.hidden ? 'That name is kept for the desktop itself. Choose another name.' : `${joinPath(folder, taken.name)} is already there. Choose another name.`);
  return { folder, name, path: joinPath(folder, name) };
}

/** The person's top folders (Desktop, Documents...) and the top itself, which the AI never moves to the Recycle Bin. */
export function isTopFolder(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  return parts.length === 0 || (parts.length === 1 && STANDARD_FOLDERS.some(f => nameKey(f) === nameKey(parts[0])));
}

/** The folder part of a path, for card lines ("in /Documents"). */
export function folderOf(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return joinPath(...parts.slice(0, -1));
}
