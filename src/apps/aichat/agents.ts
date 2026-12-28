// Chat's Agents: conversations with an AI (the built-in models on this device, or Claude with the person's own
// key), kept as threads with basic controls (connect, new thread, recent threads, save, delete), kept visibly in the
// person's own files.
//
// Each thread is one Markdown file in Documents/AI chats, saved as each message is sent and answered, so closing or
// reloading the page loses nothing. The file reads as a plain conversation in Light Notes; each message starts with a line
// "### You · <time>" or "### AI (<name>) · <time>". A line of the message itself that starts with "###" is written
// with a backslash in front ("\###"), and one backslash is taken off such lines when read, so any text survives.
import { cleanName, joinPath, uniqueName } from '../../fs/names.ts';
import { FsError, type FileSystem } from '../../fs/fs.ts';
import { lostRace } from '../../shell/jsonfile.ts';

export const AGENT_FOLDER = '/Documents/AI chats';
const MARK = '<!-- TOMLIN OS AI chat. Each message starts with a "### " line; keep those lines as they are. -->';

export interface AgentTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Milliseconds since 1970. */
  at: number;
  /** Which AI wrote an answer ("Gemma 2 2B", "Claude Sonnet 5"). */
  by?: string;
  /** Changes made for this answer with no card ("Auto-approve"), one line each: what, and where. */
  done?: string[];
}

export interface AgentThread {
  title: string;
  turns: AgentTurn[];
  /** Text the person wrote in the file above the first message (in Light Notes): kept, and written back as it was. */
  preamble?: string;
}

const HEAD = /^### (?:You|AI \((.+)\)) · (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)$/;

/** A change made without a card, as its file keeps it: a "###" line that no message text can be (stuff). */
const DONE = '### Done without asking: ';

const stuff = (text: string): string => text.replace(/^(\\*###)/gm, '\\$1');
const unstuff = (text: string): string => text.replace(/^\\(\\*###)/gm, '$1');

/** The thread as its file's text. */
export function threadToText(thread: AgentThread): string {
  const parts = [`# ${thread.title.replace(/\s+/g, ' ').trim()}`, '', MARK, ''];
  const preamble = thread.preamble?.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  if (preamble?.trim()) parts.push(preamble, '');
  for (const t of thread.turns) {
    const who = t.role === 'user' ? 'You' : `AI (${(t.by ?? 'AI').replace(/[()\n]/g, ' ').trim()})`;
    parts.push(`### ${who} · ${new Date(t.at).toISOString()}`, '', stuff(t.text.replace(/\r\n?/g, '\n').trimEnd()), '');
    if (t.done?.length) parts.push(...t.done.map(line => DONE + line.replace(/\s+/g, ' ').trim()), '');
  }
  return parts.join('\n');
}

/**
 * A thread read back from its file. Text before the first message line is not a message: the title and the note are
 * written afresh at each save, and anything else there (the person's own lines) is kept as the thread's preamble.
 */
export function threadFromText(text: string, fallbackTitle = 'AI chat'): AgentThread {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const hasTitle = !!lines[0]?.startsWith('# ');
  const title = hasTitle ? lines[0].slice(2).trim() || fallbackTitle : fallbackTitle;
  const turns: AgentTurn[] = [];
  const above: string[] = [];
  let body: string[] | null = null;
  const close = () => {
    if (!body) return;
    turns[turns.length - 1].text = unstuff(body.join('\n').replace(/^\n+/, '').replace(/\n+$/, ''));
  };
  for (const line of lines) {
    const m = HEAD.exec(line);
    if (m) {
      close();
      // A heading edited by hand into a date that does not exist (month 13) reads as time 0, not as no time at all.
      const t = Date.parse(m[2]);
      const when = Number.isFinite(t) ? t : 0;
      turns.push(m[1] ? { role: 'assistant', by: m[1], at: when, text: '' } : { role: 'user', at: when, text: '' });
      body = [];
    } else if (body && line.startsWith(DONE) && turns[turns.length - 1].role === 'assistant') (turns[turns.length - 1].done ??= []).push(line.slice(DONE.length));
    else if (body) body.push(line);
    else above.push(line);
  }
  close();
  const preamble = above.slice(hasTitle ? 1 : 0).filter(l => l.trim() !== MARK).join('\n').replace(/^\n+|\n+$/g, '');
  return preamble.trim() ? { title, turns, preamble } : { title, turns };
}

/** A thread's title from its first question: its first words, at most about 50 letters. */
export function titleFrom(question: string): string {
  const flat = question.replace(/\s+/g, ' ').trim();
  if (flat.length <= 50) return flat || 'AI chat';
  const cut = flat.slice(0, 50);
  const at = cut.lastIndexOf(' ');
  return `${(at > 20 ? cut.slice(0, at) : cut).replace(/[\s,.;:!?-]+$/, '')}...`;
}

export interface ThreadFile {
  name: string;
  modified: number;
  /** The copy listed (every save makes a new one). */
  id: string;
}

/** Every kept thread, newest first. */
export async function listThreads(fs: FileSystem): Promise<ThreadFile[]> {
  try {
    const entries = await fs.list(AGENT_FOLDER);
    return entries.filter(e => e.kind === 'file' && /\.md$/i.test(e.name)).map(e => ({ name: e.name, modified: e.modified, id: e.id })).sort((a, b) => b.modified - a.modified);
  } catch {
    return [];
  }
}

export const threadLabel = (fileName: string): string => fileName.replace(/\.md$/i, '');

/** The file was written by the AI chat: its note line is near the top (a file the person put in the folder has none). */
export const isChatFile = (text: string): boolean => text.replace(/\r\n?/g, '\n').split('\n', 8).some(l => l.trim() === MARK);

/**
 * Deletes for good (not to the Recycle Bin) the kept threads not changed in the last `days` days, as the person chose in
 * Settings; 0 keeps them all. Only the AI chat's own files go (they carry its note line); other files put in the folder
 * stay. Returns how many went.
 */
export async function clearOldThreads(fs: FileSystem, days: number, now = Date.now()): Promise<number> {
  if (!days) return 0;
  const old: ThreadFile[] = [];
  for (const t of (await listThreads(fs)).filter(f => f.modified < now - days * 86400000)) {
    try {
      if (isChatFile(await fs.readText(joinPath(AGENT_FOLDER, t.name)))) old.push(t);
    } catch {
      // Not readable just now: kept.
    }
  }
  if (!old.length) return 0;
  // Only the copies listed as old: a chat added to in another tab since the list was taken is kept.
  return fs.remove(old.map(t => joinPath(AGENT_FOLDER, t.name)), { ids: old.map(t => t.id) });
}

/**
 * The copy of its file each thread in memory was read from or last written as: the copy's id, and its messages (as
 * keys). A save replaces only that copy; another tab or window that saved in between is caught, and merged with.
 */
const copies = new WeakMap<AgentThread, { id: string; keys: Set<string> }>();

/** A message as its file keeps it, so the same message read back, or from another tab, gives the same key. */
const turnKey = (t: AgentTurn): string => [
  t.role,
  t.at,
  t.role === 'user' ? '' : (t.by ?? 'AI').replace(/[()\n]/g, ' ').trim(),
  t.text.replace(/\r\n?/g, '\n').trimEnd().replace(/^\n+/, ''),
].join('\u0000');

const keysOf = (turns: AgentTurn[]): Set<string> => new Set(turns.map(turnKey));

export const CHANGED_ELSEWHERE = 'This thread was changed in another tab or window, and the two could not be put together, so it was not saved over. Your messages are still here; Save as... keeps a copy.';

/**
 * Puts into `thread` the messages another tab or window kept (`theirs`) since the copy this one read (`base`): every
 * message from both, in time order. A message one side took out (Edit) stays out.
 */
function mergeTurns(thread: AgentThread, base: Set<string>, theirs: AgentTurn[]): void {
  const mineKeys = keysOf(thread.turns);
  const theirKeys = keysOf(theirs);
  const kept = [
    ...thread.turns.filter(t => !base.has(turnKey(t)) || theirKeys.has(turnKey(t))),
    ...theirs.filter(t => !base.has(turnKey(t)) && !mineKeys.has(turnKey(t))),
  ];
  const seen = new Set<string>();
  const merged = kept.filter(t => {
    const k = turnKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => a.at - b.at);
  thread.turns.splice(0, thread.turns.length, ...merged);
}

/**
 * Saves a thread. `was` is its file (null the first time): the first save picks a file name from the title, with
 * " (2)" when another thread has it; later saves write the same file, over the copy this thread was read from or last
 * saved as. When another tab or window saved the file in between, it is read again and its messages merged into
 * `thread` (so `thread.turns` may grow), then saved. Returns the file name.
 */
export async function saveThread(fs: FileSystem, thread: AgentThread, was: string | null): Promise<string> {
  await fs.ensureFolder(AGENT_FOLDER);
  let name = was;
  // A kept thread whose copy is not known (opened some other way) is read first, so nothing on disk is lost.
  let reread = !!was && !copies.has(thread);
  for (let attempt = 1; ; attempt++) {
    if (!name) {
      name = `${cleanName(thread.title.replace(/\.\.\.$/, '').slice(0, 60))}.md`;
      const taken = (await listThreads(fs)).map(t => t.name);
      if (taken.some(n => n.toLowerCase() === name!.toLowerCase())) name = uniqueName(name, taken);
    }
    const path = joinPath(AGENT_FOLDER, name);
    let copy = was ? copies.get(thread) : undefined;
    if (reread) {
      const entry = await fs.stat(path);
      if (!entry) copy = undefined;
      else {
        const text = await fs.readText(path);
        const theirs = threadFromText(text, threadLabel(name));
        if (text.trim() && !theirs.turns.length) throw new FsError(CHANGED_ELSEWHERE);
        mergeTurns(thread, copy?.keys ?? new Set(), theirs.turns);
        // The lines above the first message are only ever written outside the app (Light Notes): the file's stand.
        if (theirs.preamble) thread.preamble = theirs.preamble;
        else delete thread.preamble;
        copy = { id: entry.id, keys: keysOf(theirs.turns) };
        copies.set(thread, copy);
      }
    }
    try {
      const entry = await fs.writeText(path, threadToText(thread), copy ? { replacing: copy.id } : { mustBeNew: true });
      copies.set(thread, { id: entry.id, keys: keysOf(thread.turns) });
      return name;
    } catch (error) {
      if (!(await lostRace(fs, path, copy?.id ?? '', error))) throw error;
      if (attempt >= 5) throw new FsError(CHANGED_ELSEWHERE);
      // A new thread whose name another tab took in between gets another name; a kept one is read again and merged.
      if (!was) name = null;
      else reread = true;
    }
  }
}

export async function openThread(fs: FileSystem, name: string): Promise<AgentThread> {
  const path = joinPath(AGENT_FOLDER, name);
  const entry = await fs.stat(path);
  const thread = threadFromText(await fs.readText(path), threadLabel(name));
  if (entry?.kind === 'file') copies.set(thread, { id: entry.id, keys: keysOf(thread.turns) });
  return thread;
}
