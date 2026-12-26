// The Terminal's command engine: a Debian-style shell (bash look, GNU command names) over a FileSystem. On the
// desktop it works on the person's REAL files, with the same rules as File Explorer: rm moves to the Recycle Bin,
// the standard folders cannot be removed, nothing reaches the server or the computer. `ssh training` steps into a
// pretend Debian machine that lives in this page's memory, for learning; it is labelled as pretend everywhere.
// Pure of the page: output comes back as lines, so the unit tests can drive a whole session.
import type { FileSystem, Entry } from '../../fs/fs.ts';
import { FileChanged, FolderDamaged, FsError, RecordMissing } from '../../fs/errors.ts';
import { baseName, joinPath, nameKey, nameProblem, parentPath, splitPath } from '../../fs/names.ts';
import { formatSize } from '../../core/format.ts';
import { copyReason, destinationReason } from '../../shell/actions.ts';
import { extensionOf, fileTypeOf } from '../../shell/filetypes.ts';
import { APPS } from '../catalog.ts';

export interface Line {
  text: string;
  /** 'clear': not a line to show but a control line, where the window clears its screen (the clear command). */
  kind?: 'err' | 'dim' | 'dir' | 'ok' | 'clear';
}

/** Where the shell is standing: the person's desktop, or the pretend training machine. */
export interface Machine {
  fs: FileSystem;
  user: string;
  host: string;
  /** The folder `~` means, and where a new shell starts. */
  home: string;
  /** rm: the desktop moves to the Recycle Bin (and says so); the training machine deletes. */
  trash(paths: string[]): Promise<string>;
  /** Why this path may not be removed, moved or renamed, or null. */
  protectedReason(path: string): string | null;
  /** Files that are not in the store but a Debian machine shows (/etc/os-release...). */
  virtual?: Record<string, string>;
  /** Opens a file in its desktop app; absent on the training machine. */
  open?(path: string): Promise<void>;
  /** Opens a file in Light Notes, the text editor (nano, vi); absent on the training machine. */
  edit?(path: string): Promise<void>;
  pretend: boolean;
}

const MAX_READ = 512 * 1024;
/** Commands that read a file but show none of it (`>>` adds to it, wc counts it) read files up to this size. */
const MAX_QUIET = 5 * 1024 * 1024;
/** What a quiet reader of a file over MAX_QUIET says: what it would have done, and the limit. */
const QUIET_WORDS = { add: ['add to', 'adds to', ', so nothing was added'], count: ['count', 'counts', ''] } as const;
const MAX_WALK = 5000;
/** grep stops after this many lines in one run, and says so. */
const MAX_MATCHES = 2000;
/** Long work gives the page a turn this often (ms), so typing and drawing never wait seconds. */
const YIELD_EVERY = 25;
interface CommandSpec {
  /**
   * The option letters it knows; any other is refused, as Debian's commands do, rather than quietly ignored. Left out
   * where the command reads its own options (head, tail, find) or looks at none.
   */
  options?: string;
  /** Offered by Tab on the first word (unless false: sudo and apt answer, but are not offered). */
  offered?: boolean;
}

/**
 * Every command this shell runs, in one place. `command()` has a case for each name here and for no other (the
 * compiler checks), Tab offers them from here, and their options are checked from here. The help (COMMANDS, below) is
 * written by hand, grouped for reading; test/p3-g3-g-terminal.test.ts checks it names only commands from here.
 */
const COMMAND_TABLE = {
  apt: { offered: false },
  'apt-get': { offered: false },
  cat: { options: '' },
  cd: { options: '' },
  clear: {},
  cp: { options: 'rR' },
  date: {},
  dir: { options: 'lah' },
  dpkg: { offered: false },
  du: { options: 'hs' },
  echo: {},
  exit: {},
  find: {},
  grep: { options: 'vclnirR' },
  head: {},
  help: {},
  history: {},
  hostname: {},
  logout: {},
  ls: { options: 'lah' },
  mkdir: { options: 'p' },
  mv: { options: '' },
  nano: { options: '' },
  open: { options: '' },
  pwd: { options: '' },
  rm: { options: 'rRf' },
  rmdir: { options: '' },
  scp: { options: '' },
  ssh: { options: '' },
  sudo: { offered: false },
  tail: {},
  touch: { options: '' },
  tree: { options: '' },
  uname: { options: 'a' },
  vi: { options: '' },
  vim: { options: '' },
  wc: { options: 'lwc' },
  whoami: {},
} satisfies Record<string, CommandSpec>;
export type CommandName = keyof typeof COMMAND_TABLE;

export function isCommand(word: string): word is CommandName {
  return Object.hasOwn(COMMAND_TABLE, word);
}
/** A command's description (null for a word that is no command). */
export function commandSpec(word: string): CommandSpec | null {
  return isCommand(word) ? COMMAND_TABLE[word] : null;
}
const utf8 = new TextDecoder('utf-8', { fatal: true });

export const COMMANDS: Array<[string, string]> = [
  ['ls [-l] [-a] [path]', 'list a folder'],
  ['cd [path]', 'change folder (cd alone goes home, cd - goes back)'],
  ['pwd', 'where you are'],
  ['cat / head / tail [-n N] file', 'show a text file (or its start / end)'],
  ['wc [-l] [-w] [-c] file', 'count lines, words and bytes'],
  ['grep [-i] [-r] [-n] [-v] [-c] [-l] text path…', 'find lines holding text'],
  ['find [path] [-name "*.txt"] [-type f|d]', 'find files and folders'],
  ['du [-h] [-s] [path]', 'how much space a folder uses'],
  ['tree [path]', 'draw the folders inside'],
  ['mkdir [-p] folder', 'make a folder'],
  ['touch file', 'make an empty file'],
  ['cp [-r] from… to', 'copy'],
  ['mv from… to', 'move or rename'],
  ['rm [-r] [-f] path…', 'move to the Recycle Bin (on the desktop)'],
  ['echo text [> file | >> file]', 'print, or write/append to a file (after any command too)'],
  ['ls | grep text', 'pass what one command prints on to the next'],
  ['cd folder ; ls', 'run one command, then the next'],
  ['mkdir folder && cd folder', 'run the next only if the one before went well'],
  ['cd folder || mkdir folder', 'run the next only if the one before went wrong'],
  ['open file', 'open it in its desktop app'],
  ['ssh training', 'log in to the pretend Debian training machine'],
  ['scp training:file .', 'copy a file from the training machine to here'],
  ['history, clear, date, whoami, hostname, uname -a, exit', ''],
];

/** The command words Tab offers on the first word: the commands this shell runs, and nothing else. */
export const TYPED_COMMANDS: string[] = (Object.keys(COMMAND_TABLE) as CommandName[]).filter(n => commandSpec(n)?.offered !== false).sort();

/**
 * "*.txt", "report?.pdf" -> a whole-name pattern. Case-insensitive by default (find -name); the shell's own wildcards
 * pass ignoreCase false, so rm R* touches only names that start with a capital R, as in bash.
 */
export function globToRegex(glob: string, ignoreCase = true): RegExp {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${body}$`, ignoreCase ? 'i' : '');
}
const hasGlob = (s: string) => /[*?]/.test(s);

/**
 * ls -l's date, as ls gives it: the day and time for the last six months, and the day and year (no time) for anything
 * older, or more than an hour ahead of this device's clock, so last year's file never reads as this year's.
 */
export function lsDate(modified: number, now = Date.now()): string {
  if (!modified) return '';
  const recent = modified > now - 182.5 * 86400000 && modified <= now + 3600000;
  const shown: Intl.DateTimeFormatOptions = recent ? { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false } : { month: 'short', day: '2-digit', year: 'numeric' };
  return new Date(modified).toLocaleString(undefined, shown);
}

/** A word of a command line, and whether any of its * or ? was quoted or escaped (then it is a name, not a pattern). */
export interface Word {
  text: string;
  literal: boolean;
}

/** A character of a command line as the shell reads it (shellChars). */
export interface ShellChar {
  /** Where it is in the line. */
  i: number;
  c: string;
  /**
   * 'bare': outside quotes and not escaped, so it can be a space between words, an operator (| ; & >) or a wildcard.
   * 'quoted': inside quotes or after a backslash: always part of a word as it is. 'mark': a quote mark or an escaping
   * backslash, which is read, not kept.
   */
  kind: 'bare' | 'quoted' | 'mark';
}

/**
 * The one reading of quotes and escapes every part of the shell uses (words, the redirect, ; && || and |):
 * "double" and 'single' quotes; a backslash escapes the next character outside quotes and inside double quotes, and is
 * kept as it is inside single quotes and at the very end of the line.
 */
export function shellChars(line: string): ShellChar[] {
  return readShell(line).chars;
}

/** The quote mark (" or ') left open at the end of the line, or null when every quote is closed. */
export function openQuote(line: string): string | null {
  return readShell(line).open;
}

/** shellChars, and the quote still open at the end of the line (Tab completes inside it; Enter refuses the line). */
function readShell(line: string): { chars: ShellChar[]; open: string | null } {
  const out: ShellChar[] = [];
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const escapes = c === '\\' && i + 1 < line.length && quote !== "'";
    if (escapes) {
      out.push({ i, c, kind: 'mark' }, { i: i + 1, c: line[i + 1], kind: 'quoted' });
      i++;
    } else if (quote) {
      const closes = c === quote;
      if (closes) quote = null;
      out.push({ i, c, kind: closes ? 'mark' : 'quoted' });
    } else if (c === '"' || c === "'") {
      quote = c;
      out.push({ i, c, kind: 'mark' });
    } else out.push({ i, c, kind: 'bare' });
  }
  return { chars: out, open: quote };
}

/**
 * Splits a command line into words (shellChars reads the quotes and escapes). Each word remembers whether a wildcard
 * in it was quoted: rm "Documents/*.txt" names one file, as in every shell, and used to bin every .txt.
 */
export function splitWordsQuoted(line: string): Word[] {
  const out: Word[] = [];
  let cur = '';
  let literal = false;
  let started = false;
  for (const { c, kind } of shellChars(line)) {
    if (kind === 'mark') started = true;
    else if (kind === 'bare' && /\s/.test(c)) {
      if (started) out.push({ text: cur, literal });
      cur = '';
      literal = false;
      started = false;
    } else {
      cur += c;
      if (kind === 'quoted' && (c === '*' || c === '?')) literal = true;
      started = true;
    }
  }
  if (started) out.push({ text: cur, literal });
  return out;
}

/** Where a command's output goes: > file (written over) or >> file (added to its end). */
export interface Redirect {
  path: string;
  append: boolean;
}

/**
 * Takes the output redirects out of one command, as bash reads them: anywhere in it, with or without spaces
 * (echo a>b.txt, > b.txt echo a), found outside quotes and backslash escapes; the file name is one word and may be
 * quoted (echo hi > "my notes.txt"). With several, each file is made and the last gets the output, as in bash. What
 * this shell does not do is refused in words rather than printed as text: a > with no file name, the error output
 * (2>, &>, >&) and reading a file in (<).
 */
export function readRedirects(line: string): { before: string; targets: Redirect[] } {
  // shellChars gives one entry per character of the line, so chars[k] is line[k].
  const chars = shellChars(line);
  const bare = (k: number, test: RegExp) => k >= 0 && k < chars.length && chars[k].kind === 'bare' && test.test(chars[k].c);
  const targets: Redirect[] = [];
  let before = '';
  let kept = 0;
  for (let k = 0; k < chars.length; k++) {
    if (bare(k, /</)) throw new Fail('bash: < (reading a file in) is not supported here: name the file instead (cat notes.txt, grep text notes.txt).');
    if (!bare(k, />/)) continue;
    // A number written just before > (2> errors.txt) picks which output goes; only 1, the ordinary output, is done here.
    let start = k;
    while (bare(start - 1, /\d/)) start--;
    if (start < k && start > 0 && !bare(start - 1, /\s/)) start = k;
    const fd = start < k ? line.slice(start, k) : '';
    if (bare(start - 1, /&/)) start--;
    let end = k + 1;
    const append = bare(end, />/);
    if (append) end++;
    // >| writes over a file, as > does.
    else if (bare(end, /\|/)) end++;
    const op = line.slice(start, end);
    if ((fd && fd !== '1') || line[start] === '&' || bare(end, /&/)) {
      const shown = bare(end, /&/) ? op + (/^&\d*/.exec(line.slice(end))?.[0] ?? '') : op;
      throw new Fail(`bash: ${shown} is not supported here: only > and >> are, for what a command prints (its error messages always show on screen).`);
    }
    while (bare(end, /\s/)) end++;
    let path = '';
    let named = false;
    for (; end < chars.length && !bare(end, /[\s<>|;&]/); end++) {
      named = true;
      if (chars[end].kind !== 'mark') path += chars[end].c;
    }
    if (!path) throw new Fail(named ? `bash: ${op} "": No such file or directory` : `bash: ${op} needs a file name after it (echo hi ${op} notes.txt).`);
    targets.push({ path, append });
    before += line.slice(kept, start) + ' ';
    kept = end;
    k = end - 1;
  }
  return { before: before + line.slice(kept), targets };
}

/** One pipeline of a command line (commands joined by |), and how it follows the one before (; && or ||). */
export interface Pipeline {
  after: ';' | '&&' | '||';
  stages: string[];
}

/**
 * Splits a command line at ; && || and |, outside quotes and backslash escapes, as bash does. A lone & (run in the
 * background) is refused: this shell runs one thing at a time. Null when a command is missing (a | at the end, say).
 */
export function splitPipelines(line: string): Pipeline[] | null {
  const out: Pipeline[] = [];
  let stages: string[] = [];
  let after: Pipeline['after'] = ';';
  let start = 0;
  const cut = (i: number) => {
    stages.push(line.slice(start, i).trim());
  };
  const end = (next: Pipeline['after']) => {
    out.push({ after, stages });
    stages = [];
    after = next;
  };
  const chars = shellChars(line);
  for (let k = 0; k < chars.length; k++) {
    const { i, c, kind } = chars[k];
    if (kind !== 'bare' || (c !== ';' && c !== '|' && c !== '&')) continue;
    // The & of &> and >&, and the | of >|, are part of a redirect, which readRedirects reads (and says what it makes of).
    const nextTo = (at: number) => chars[at]?.kind === 'bare' && chars[at].c === '>';
    if (c !== ';' && (nextTo(k - 1) || (c === '&' && nextTo(k + 1)))) continue;
    const two = line[i + 1] === c && c !== ';';
    if (c === '&' && !two) throw new Fail('bash: & (run in the background) is not supported here: this terminal runs one thing at a time.');
    cut(i);
    if (c === '|' && !two) {
      start = i + 1;
      continue;
    }
    end(c === ';' ? ';' : c === '&' ? '&&' : '||');
    // The second | or & is the next character, and bare too.
    if (two) k++;
    start = i + (two ? 2 : 1);
  }
  cut(line.length);
  // A ; at the very end is allowed, as in bash; any other empty command is not.
  if (stages.length === 1 && stages[0] === '' && after === ';' && out.length) return out.some(p => p.stages.some(x => !x)) ? null : out;
  out.push({ after, stages });
  return out.some(p => p.stages.some(x => !x)) ? null : out;
}

/** The words alone. */
export function splitWords(line: string): string[] {
  return splitWordsQuoted(line).map(w => w.text);
}

class Fail extends Error {}
/**
 * A command stopped part-way by Ctrl+C or by closing the window (stop()). It carries what the command had printed so
 * far, which is still shown. Not a Fail: a bad name is passed over, a stop never is.
 */
class Stopped extends Error {
  readonly lines: Line[];
  constructor(lines: Line[] = []) {
    super('^C');
    this.lines = lines;
  }
}
/** A file that is not text (a picture, say): grep passes it over without a word, as grep -I does. */
class NotText extends Fail {}

const invalidOption = (cmd: string, letter: string) => new Fail(`${cmd}: invalid option -- '${letter}'\nType help for the options this shell knows.`);

/** A store or file-system error met by the write of a redirect, said as bash says it: "bash: file: ...". */
class Prefixed extends Error {
  readonly prefix: string;
  readonly inner: unknown;
  constructor(prefix: string, inner: unknown) {
    super(inner instanceof Error ? inner.message : String(inner));
    this.prefix = prefix;
    this.inner = inner;
  }
}

/** What each command does, for a store error said in its own words ("this may not have been moved"). */
const DONE: Partial<Record<string, string>> = { bash: 'saved', echo: 'saved', mv: 'moved', cp: 'copied', scp: 'copied', mkdir: 'made', nano: 'made', vi: 'made', vim: 'made' };

/**
 * A store error's words, made right for the command that met it: the store speaks of a save ("may not have been
 * saved ... save again"), which fits an app's Save, not mv, cp or mkdir typed here.
 */
function inWordsOf(message: string, cmd: string): string {
  const done = DONE[cmd] ?? 'done';
  return message
    .replace(/\b(may not have been|was not|nothing was) saved\b/g, `$1 ${done}`)
    .replace(/\bSave again\b/g, 'Run it again')
    .replace(/\bsave again\b/g, 'run it again');
}

export class TerminalShell {
  cwd: string;
  private previous: string;
  readonly history: string[] = [];
  /** The machines below the current one (ssh stacks, exit pops). */
  private stack: Array<{ machine: Machine; cwd: string }> = [];
  private knownHosts = new Set<string>();
  /** A question the next line answers (ssh's "continue connecting?" and password). */
  private pending: ((answer: string) => Promise<Line[]>) | null = null;
  /** The input box should hide what is typed (a password). */
  secret = false;
  machine: Machine;
  private makeTraining: () => Promise<Machine>;

  constructor(machine: Machine, makeTraining: () => Promise<Machine>) {
    this.machine = machine;
    this.cwd = machine.home;
    this.previous = machine.home;
    this.makeTraining = makeTraining;
  }

  /** "alex@tomlinos:~/Documents$ " split into its coloured parts. */
  prompt(): { userHost: string; path: string; tail: string } {
    if (this.pending) return { userHost: '', path: '', tail: this.secret ? '' : '' };
    const home = this.machine.home;
    const shown = this.cwd === home ? '~' : this.cwd.startsWith(home === '/' ? '/' : home + '/') ? '~' + this.cwd.slice(home === '/' ? 0 : home.length) : this.cwd;
    return { userHost: `${this.machine.user}@${this.machine.host}`, path: shown, tail: '$ ' };
  }

  private lastYield = Date.now();

  /** Set by stop() (Ctrl+C, or the window closing) while a line runs; every looping command looks at it. */
  private stopping = false;

  /**
   * Stops the line running now, as Ctrl+C does in bash: the command stops before its next item (an item being written
   * is finished, or not begun), "^C" is printed, and nothing more of the line runs. Does nothing when no line runs.
   */
  stop(): void {
    if (this.running) this.stopping = true;
  }

  /** A line is running (stop() has something to stop). */
  private running = false;

  /** Throws Stopped, with what the command printed so far, when stop() was called. Looked at between items. */
  private check(out?: Line[]): void {
    if (this.stopping) throw new Stopped(out);
  }

  /** Gives the page a turn when this command has held it for a while (and a Ctrl+C its chance to be heard). */
  private async breathe(out?: Line[]): Promise<void> {
    this.check(out);
    if (Date.now() - this.lastYield < YIELD_EVERY) return;
    await new Promise(resolve => setTimeout(resolve, 0));
    this.lastYield = Date.now();
    this.check(out);
  }

  /**
   * Runs `fn` for each name, as bash's commands do: a bad name (not there, a folder where a file was wanted, refused)
   * is said and passed over, and the good ones are still done. Any bad name makes the command fail for && and ||.
   * A stop is never passed over.
   */
  private async eachName(cmd: string, names: string[], out: Line[], fn: (name: string) => Promise<void>): Promise<void> {
    for (const name of names) {
      this.check(out);
      try {
        await fn(name);
      } catch (error) {
        if (error instanceof Stopped || !(error instanceof Fail || error instanceof FsError)) throw error;
        for (const l of error instanceof Fail ? this.said(error) : await this.saidOf(error, `${cmd} ${name}`)) out.push(l);
        this.failed = true;
      }
      await this.breathe(out);
    }
  }

  /** Refuses to put anything into the desktop's own System folder (nothing put there could be removed again). */
  private refuseInto(folder: string, said: string): void {
    const why = this.machine.pretend ? null : destinationReason(folder);
    if (why) throw new Fail(`${said}: ${why}`);
    if (this.inMadeUp(folder)) throw new Fail(`${said}: ${this.readOnly(folder)}`);
  }

  /** A folder that holds the made-up files a Debian machine shows (/etc), so ls and cd find it there. */
  private madeUpFolder(path: string): boolean {
    return splitPath(path).length > 0 && Object.keys(this.machine.virtual ?? {}).some(v => v.startsWith(path + '/'));
  }

  /** A made-up folder or any folder under one (/etc/x): nothing can be put there. */
  private inMadeUp(path: string): boolean {
    return this.madeUpFolder(path) || Object.keys(this.machine.virtual ?? {}).some(v => path.startsWith(parentPath(v) + '/'));
  }

  /** Something stat gave that is made up (a /etc file, or /etc itself): it has no record, so no id. */
  private madeUp(path: string, e: object): boolean {
    return !('id' in e) && splitPath(path).length > 0;
  }

  /** The one line every change to the made-up files is refused with, in the terminal (no dialog). */
  private readOnly(path: string): string {
    return `Read-only file system (/${splitPath(path)[0]} is made up by this terminal to look like Debian; nothing in it can be changed)`;
  }

  /**
   * The folder a new item goes into must be there. One that never was is said not to exist, here, rather than the file
   * system's "is not there any more", which fits only a folder deleted while the command ran.
   */
  private async mustBeFolder(folder: string, said: string): Promise<void> {
    const e = await this.stat(folder);
    if (!e) throw new Fail(`${said}: No such file or directory`);
    if (e.kind !== 'folder') throw new Fail(`${said}: Not a directory`);
  }

  /**
   * A folder's entries, with the made-up files a Debian machine shows, so ls, find, tree, du and grep -r all see /etc
   * as cat does. A made-up folder has no record: it holds its made-up files alone. /etc itself is not added to the
   * folder above it: that is the person's home, and is listed as File Explorer shows it.
   */
  private async list(path: string, hidden = false): Promise<Entry[]> {
    const made: Entry[] = [];
    for (const [v, text] of Object.entries(this.machine.virtual ?? {})) {
      if (parentPath(v) === joinPath(path)) made.push({ name: baseName(v), id: '', kind: 'file', size: text.length, modified: 0 });
    }
    let entries: Entry[];
    try {
      entries = await this.machine.fs.list(path, hidden);
    } catch (error) {
      if (!made.length || !(error instanceof FsError) || error instanceof FolderDamaged || splitPath(path).length === 0) throw error;
      entries = [];
    }
    for (const m of made) if (!entries.some(x => nameKey(x.name) === nameKey(m.name))) entries.push(m);
    return entries;
  }

  /** Refuses to read or copy the desktop's own System files (a remembered mailbox password is in one), as File
   *  Explorer refuses to copy them, in the same words. The top folder itself is left to each command. */
  private refuseOutOf(path: string, said: string): void {
    const why = this.machine.pretend || splitPath(path).length === 0 ? null : copyReason(path);
    if (why) throw new Fail(`${said}: ${why}`);
  }

  get waiting(): boolean {
    return this.pending !== null;
  }

  resolve(arg: string): string {
    let p = arg;
    if (p === '~' || p.startsWith('~/')) p = this.machine.home + p.slice(1);
    const parts = p.startsWith('/') ? [] : splitPath(this.cwd);
    for (const part of p.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    return joinPath(...parts);
  }

  private async stat(path: string): Promise<Entry | { kind: 'folder' | 'file'; name: string; size: number; modified: number } | null> {
    if (splitPath(path).length === 0) return { kind: 'folder', name: '/', size: 0, modified: 0 };
    if (this.machine.virtual?.[path] !== undefined) return { kind: 'file', name: baseName(path), size: this.machine.virtual[path].length, modified: 0 };
    const e = await this.machine.fs.stat(path);
    return e ?? (this.madeUpFolder(path) ? { kind: 'folder', name: baseName(path), size: 0, modified: 0 } : null);
  }

  private async mustStat(path: string, arg: string) {
    const e = await this.stat(path);
    if (!e) throw new Fail(`${arg}: No such file or directory`);
    return e;
  }

  /**
   * A file's bytes. One saved in another window between the look and the read (its old record gone) is read once more,
   * as it is now, rather than said to be "deleted": it never was.
   */
  private async readBytes(path: string, arg: string): Promise<Uint8Array> {
    try {
      return await this.machine.fs.readFile(path);
    } catch (error) {
      if (!(error instanceof RecordMissing)) throw error;
    }
    try {
      return await this.machine.fs.readFile(path);
    } catch (error) {
      if (error instanceof RecordMissing) throw new Fail(`${arg}: changed in another window while this read it. Run it again.`);
      throw error;
    }
  }

  /**
   * A text file's contents. head and tail of a file over MAX_READ get only its first or last MAX_READ bytes, cut at
   * whole lines, so the start or end of a big log can still be seen. When those bytes hold no whole line (one line
   * longer than MAX_READ), the part read is given and `cutLine` is called, for the command to say so. A command that
   * shows nothing of the file (`quiet`: `>>` adds to it, wc counts it) reads one up to MAX_QUIET instead.
   */
  private async readText(path: string, arg: string, end?: 'head' | 'tail', cutLine?: () => void, quiet?: keyof typeof QUIET_WORDS): Promise<string> {
    if (this.machine.virtual?.[path] !== undefined) return this.machine.virtual[path];
    this.refuseOutOf(path, arg);
    const e = await this.mustStat(path, arg);
    if (e.kind === 'folder') throw new Fail(`${arg}: Is a directory`);
    if (e.size > MAX_READ && end) {
      const bytes = await this.readBytes(path, arg);
      try {
        if (end === 'head') {
          const t = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, MAX_READ), { stream: true });
          const nl = t.lastIndexOf('\n');
          if (nl < 0) cutLine?.();
          return nl < 0 ? t : t.slice(0, nl + 1);
        }
        let from = bytes.length - MAX_READ;
        while (from < bytes.length && (bytes[from] & 0xc0) === 0x80) from++;
        const t = utf8.decode(bytes.subarray(from));
        // The file's own last line end is not where a line starts.
        const nl = t.slice(0, -1).indexOf('\n');
        if (nl < 0) cutLine?.();
        return t.slice(nl + 1);
      } catch (error) {
        if (error instanceof TypeError) throw new NotText(`${arg}: not a text file (try: open ${arg})`);
        throw error;
      }
    }
    if (quiet && e.size > MAX_QUIET) {
      const [doing, does, after] = QUIET_WORDS[quiet];
      throw new Fail(`${arg}: too big to ${doing} here (${formatSize(e.size)}; the terminal ${does} files of up to 5 MB)${after}.`);
    }
    if (e.size > MAX_READ && !quiet) throw new Fail(`${arg}: too big to show here (${formatSize(e.size)}; the terminal shows up to 512 KB). Try head or open.`);
    try {
      return utf8.decode(await this.readBytes(path, arg));
    } catch (error) {
      if (error instanceof TypeError) throw new NotText(`${arg}: not a text file (try: open ${arg})`);
      throw error;
    }
  }

  /**
   * grep -r: a file the walk has just listed is read by its entry, in one store read, rather than looked up in its
   * folder twice more first (3000 files took 150 s). One saved meanwhile (its old record gone) is read by its path.
   */
  private async readListed(path: string, arg: string, entry: Entry): Promise<string> {
    if (!entry.id) return this.readText(path, arg);
    this.refuseOutOf(path, arg);
    let bytes: Uint8Array;
    try {
      bytes = await this.machine.fs.readRecord(entry.id, entry.name);
    } catch (error) {
      if (!(error instanceof RecordMissing)) throw error;
      return this.readText(path, arg);
    }
    try {
      return utf8.decode(bytes);
    } catch (error) {
      if (error instanceof TypeError) throw new NotText(`${arg}: not a text file (try: open ${arg})`);
      throw error;
    }
  }

  /**
   * Expands wildcard words (*.txt, and a wildcard in a folder part too, as in Doc* followed by /x.txt) against the
   * folders they point into, one part of the path at a time. A pattern matching nothing stays as typed, and so does
   * one that was quoted or escaped (a Word marked literal), and an option (-r), unless `names` says every word is a
   * name (the words after --).
   */
  private async expand(words: Array<string | Word>, names = false): Promise<string[]> {
    const out: string[] = [];
    for (const word of words) {
      const w = typeof word === 'string' ? word : word.text;
      if ((typeof word !== 'string' && word.literal) || !hasGlob(w) || (!names && w.startsWith('-'))) {
        out.push(w);
        continue;
      }
      const found = (await this.globPath(w)).sort((a, b) => a.localeCompare(b));
      if (!found.length) out.push(w);
      else out.push(...found);
    }
    return out;
  }

  /** The paths, as typed (relative stays relative), that a word with wildcards in any of its parts matches. */
  private async globPath(w: string): Promise<string[]> {
    const parts = w.split('/');
    // Each partial path as it will be shown, starting from "" (relative) or "/" (absolute).
    let shown: string[] = [w.startsWith('/') ? '/' : ''];
    for (const [i, part] of parts.entries()) {
      if (i === 0 && part === '' && w.startsWith('/')) continue;
      const last = i === parts.length - 1;
      if (!hasGlob(part)) {
        shown = shown.map(p => (p === '' ? part : p.endsWith('/') ? p + part : `${p}/${part}`));
        continue;
      }
      const re = globToRegex(part, false);
      // As in bash, a wildcard does not match a name that starts with a dot (.env) unless the pattern does too.
      const dots = part.startsWith('.');
      const next: string[] = [];
      for (const p of shown) {
        let entries: Entry[] = [];
        try {
          entries = await this.machine.fs.list(this.resolve(p === '' ? '.' : p));
        } catch {
          continue; // No such folder: nothing here matches.
        }
        for (const e of entries) {
          if (!re.test(e.name) || (!dots && e.name.startsWith('.'))) continue;
          if (!last && e.kind !== 'folder') continue;
          next.push(p === '' ? e.name : p.endsWith('/') ? p + e.name : `${p}/${e.name}`);
        }
      }
      shown = next;
      if (!shown.length) return [];
    }
    // Parts after the last wildcard were added as typed: only the paths that are there count (bash does the same).
    if (hasGlob(parts[parts.length - 1])) return shown;
    const there: string[] = [];
    for (const p of shown) if (await this.stat(this.resolve(p))) there.push(p);
    return there;
  }

  /** Runs one typed line. */
  async run(input: string): Promise<Line[]> {
    if (this.pending) {
      const answer = this.pending;
      this.pending = null;
      this.secret = false;
      return answer(input);
    }
    const line = input.trim();
    if (!line) return [];
    this.history.push(line);
    if (this.history.length > 500) this.history.shift();
    this.lastYield = Date.now();
    // bash would wait for the rest of the line; here a quote left open is said, and nothing runs.
    const open = openQuote(line);
    if (open) return [{ text: `bash: the ${open} quote is never closed, so nothing was run. Add the closing ${open} and run the line again.`, kind: 'err' }];
    let list: Pipeline[] | null;
    try {
      list = splitPipelines(line);
      // A redirect with no file name (or one not done here) refuses the whole line before any of it runs, as bash does.
      for (const stage of list?.flatMap(p => p.stages) ?? []) readRedirects(stage);
    } catch (error) {
      return this.said(error);
    }
    if (!list) return [{ text: 'bash: syntax error: a command is missing next to ; && || or |', kind: 'err' }];
    this.stopping = false;
    this.running = true;
    try {
      return await this.runList(list);
    } finally {
      this.running = false;
      this.stopping = false;
      this.stdin = null;
    }
  }

  /**
   * Runs the pipelines of one line. ; runs the next pipeline anyway, && only when the last one went well, || only when
   * it did not. Inside a pipeline, what each command prints is the text the next one reads when it is given no file
   * (cat, head, tail, wc, grep). A stop (Ctrl+C) ends the whole line where it is, with "^C".
   */
  private async runList(list: Pipeline[]): Promise<Line[]> {
    const out: Line[] = [];
    let ok = true;
    for (const p of list) {
      if (this.stopping) {
        out.push({ text: '^C' });
        return out;
      }
      if ((p.after === '&&' && !ok) || (p.after === '||' && ok)) continue;
      ok = true;
      this.stdin = null;
      for (const [i, stage] of p.stages.entries()) {
        let said: Line[];
        if (this.stopping) {
          out.push({ text: '^C' });
          return out;
        }
        try {
          // Only what the last command prints reaches the screen; the rest is the next command's input.
          this.toScreen = i === p.stages.length - 1;
          this.failed = false;
          said = await this.dispatch(stage);
          ok = !this.failed && !said.some(l => l.kind === 'err');
        } catch (error) {
          // Stopped: what the last command printed before the stop is shown, then ^C, and nothing more runs. (A store
          // error met because of the stop, such as a copy that was called off, is a stop too.)
          if (error instanceof Stopped || this.stopping) {
            if (i === p.stages.length - 1 && error instanceof Stopped) for (const l of error.lines) out.push(l);
            out.push({ text: '^C' });
            return out;
          }
          said = await this.saidOf(error, stage);
          ok = false;
        }
        // One push per line: a spread of a quarter of a million lines overflows the call stack.
        if (i === p.stages.length - 1) for (const l of said) out.push(l);
        else {
          for (const l of said) if (l.kind === 'err') out.push(l);
          this.stdin = said.filter(l => l.kind !== 'err').map(l => l.text + '\n').join('');
        }
        // A question asked (a password for ssh, say) takes the next typed line: nothing after it runs now.
        if (this.pending) break;
      }
      this.stdin = null;
      if (this.pending) break;
    }
    return out;
  }

  /** What a command that failed says. */
  private said(error: unknown): Line[] {
    if (error instanceof Fail) return error.message.split('\n').map((text, i): Line => ({ text, kind: i ? 'dim' : 'err' }));
    return [{ text: error instanceof Error ? error.message : String(error), kind: 'err' }];
  }

  /**
   * What a command that failed on a store or file-system error says: named by the command, as Debian's are ("mv: ..."),
   * in words right for it (never "save again" for mv), and a damaged folder by its path, never by its store key.
   */
  private async saidOf(error: unknown, stage: string): Promise<Line[]> {
    if (error instanceof Fail || !(error instanceof Error)) return this.said(error);
    let prefix = splitWords(stage)[0] ?? '';
    let cmd = prefix;
    if (error instanceof Prefixed) {
      prefix = error.prefix;
      cmd = 'bash';
      error = error.inner;
      if (error instanceof Fail || !(error instanceof Error)) return this.said(error);
    }
    const inner = error as Error;
    if (inner instanceof FolderDamaged) {
      const at = await this.damagedPath(inner.key, stage);
      return [{ text: `${prefix}: ${at ? `'${at}': this folder's record is damaged` : "a folder's record on the way is damaged"}, so it could not be read. Its files may still be safe; the store needs repairing.`, kind: 'err' }];
    }
    return [{ text: `${prefix}: ${inWordsOf(inner.message, cmd)}`, kind: 'err' }];
  }

  /** Where the folder a FolderDamaged names is, looked for along the paths the command named and the one it stands in. */
  private async damagedPath(key: string, stage: string): Promise<string | null> {
    if (key === '/') return '/';
    const paths: string[] = [];
    try {
      paths.push(...splitWords(stage).slice(1).filter(w => !w.startsWith('-')).map(w => this.resolve(w)), this.cwd);
    } catch {
      paths.push(this.cwd);
    }
    for (const p of paths) {
      const parts = splitPath(p);
      for (let i = 1; i <= parts.length; i++) {
        const at = joinPath(...parts.slice(0, i));
        try {
          if ((await this.machine.fs.stat(at))?.id === key) return at;
        } catch {
          break; // The damaged folder is above this one; another path may pass it.
        }
      }
    }
    return null;
  }

  /** The text piped in from the command before (cmd | grep x), or null when there is none. */
  private stdin: string | null = null;

  /**
   * Whether what the command running now prints is shown on screen, where grep caps it (the screen keeps only its last
   * rows anyway). Piped into another command or written to a file, every line is passed on.
   */
  private toScreen = true;

  /** Set by a command that printed no error yet did not go well (a grep that matched nothing), for && and ||. */
  private failed = false;

  /** Piped text as lines, the way a file's are read. */
  private stdinLines(): string[] {
    // Nothing piped in is no lines, not one empty line (ls emptydir | cat prints nothing).
    return this.stdin ? this.stdin.replace(/\n$/, '').split('\n') : [];
  }

  private async dispatch(line: string): Promise<Line[]> {
    // The redirects (echo text > file, >> file): with several, the last one gets the output and the others are made.
    const { before: rest, targets } = readRedirects(line);
    const redirect = targets.at(-1) ?? null;
    line = rest;
    const [first, ...raw] = splitWordsQuoted(line);
    // Only a redirect (> notes.txt) makes the file, empty, as in bash.
    const cmd = first?.text ?? '';
    // "--" ends the options, as in every Debian command: rm -- -odd removes a file called -odd.
    const dashes = cmd === 'echo' ? -1 : raw.findIndex(w => w.text === '--' && !w.literal);
    const named = dashes >= 0 ? raw.slice(dashes + 1) : [];
    const words = dashes >= 0 ? raw.slice(0, dashes) : raw;
    const args = cmd === 'find' || cmd === 'grep' || cmd === 'echo' ? words.map(w => w.text) : await this.expand(words);
    const flags = new Set(args.filter(a => /^-[a-zA-Z]+$/.test(a)).flatMap(a => [...a.slice(1)]));
    const after = cmd === 'find' || cmd === 'grep' ? named.map(w => w.text) : await this.expand(named, true);
    const plain = [...args.filter(a => !/^-[a-zA-Z]+$/.test(a)), ...after];
    args.push(...after);
    if (cmd === 'rm' && flags.has('i')) throw new Fail('rm: option -i is not supported here: this terminal cannot ask before each item. Leave out -i.');
    const known = commandSpec(cmd)?.options;
    if (known !== undefined) for (const f of flags) if (!known.includes(f)) throw invalidOption(cmd, f);
    const path = redirect ? this.resolve(redirect.path) : '';
    for (const t of targets) this.refuseInto(parentPath(this.resolve(t.path)), `bash: ${t.path}`);
    if (redirect) this.toScreen = false;
    let out: Line[];
    try {
      out = first ? await this.command(cmd, args, flags, plain) : [];
    } catch (error) {
      // What a command stopped part-way printed for a file is neither written there nor shown: only its error lines are.
      if (redirect && error instanceof Stopped) throw new Stopped(error.lines.filter(l => l.kind === 'err'));
      throw error;
    }
    if (!redirect) return out;
    // The files before the last are made, as in bash: > leaves one empty, >> makes one that is not there.
    for (const t of targets.slice(0, -1)) {
      const at = this.resolve(t.path);
      const was = await this.stat(at);
      if (was?.kind === 'folder') throw new Fail(`${t.path}: Is a directory`);
      if (!t.append || !was) await this.machine.fs.writeText(at, '', t.append ? { mustBeNew: true } : {});
    }
    // echo -n leaves off the line end, in a file as on screen; a command that printed nothing writes nothing.
    const printed = out.filter(l => l.kind !== 'err');
    const text = printed.length ? printed.map(l => l.text).join('\n') + (cmd === 'echo' && args[0] === '-n' ? '' : '\n') : '';
    const e = await this.stat(path);
    if (e?.kind === 'folder') throw new Fail(`${redirect.path}: Is a directory`);
    if (!e) await this.mustBeFolder(parentPath(path), `bash: ${redirect.path}`);
    const before = redirect.append && e ? await this.readText(path, redirect.path, undefined, undefined, 'add') : '';
    // >> writes the file it read plus the new lines: only over that same copy, so a save made in between is not lost.
    try {
      await this.machine.fs.writeText(path, before + text, redirect.append ? (e ? { replacing: 'id' in e ? e.id : '' } : { mustBeNew: true }) : {});
    } catch (error) {
      if (error instanceof FileChanged) throw new Fail(`bash: ${redirect.path}: changed in another window while this ran, so nothing was added. Run it again to add to it as it is now.`);
      throw new Prefixed(`bash: ${redirect.path}`, error);
    }
    return out.filter(l => l.kind === 'err');
  }

  private async command(word: string, args: string[], flags: Set<string>, plain: string[]): Promise<Line[]> {
    if (!isCommand(word)) return [{ text: `${word}: command not found. Type help for the list.`, kind: 'err' }];
    const cmd: CommandName = word;
    const fs = this.machine.fs;
    switch (cmd) {
      case 'help':
        return [
          { text: `A Debian-style shell over ${this.machine.pretend ? 'the pretend training machine (it lives in this page and is thrown away on exit)' : 'your TOMLIN OS files. rm moves things to the Recycle Bin.'}`, kind: 'dim' },
          ...COMMANDS.map(([c, what]) => ({ text: what ? `  ${c.padEnd(42)} ${what}` : `  ${c}` })),
        ];
      case 'pwd':
        return [{ text: this.cwd }];
      case 'cd': {
        // bash refuses a second name rather than going to the first and passing over the rest.
        if (plain.length > 1) throw new Fail('bash: cd: too many arguments');
        const target = plain[0] === '-' ? this.previous : plain[0] ? this.resolve(plain[0]) : this.machine.home;
        const e = await this.mustStat(target, plain[0] ?? '~');
        if (e.kind !== 'folder') throw new Fail(`cd: ${plain[0]}: Not a directory`);
        this.previous = this.cwd;
        this.cwd = target;
        return plain[0] === '-' ? [{ text: target }] : [];
      }
      case 'ls':
      case 'dir':
        return this.ls(plain.length ? plain : ['.'], flags);
      case 'cat': {
        if (!plain.length && this.stdin !== null) return this.stdinLines().map(text => ({ text }));
        if (!plain.length) throw new Fail('cat: which file? (cat notes.txt)');
        const out: Line[] = [];
        // One push per line: spreading a file of 250,000 short lines overflowed the call stack. A name that is not
        // there (or a folder) is said and passed over, and the other files are still shown, as bash's cat does.
        await this.eachName(cmd, plain, out, async a => {
          const t = await this.readText(this.resolve(a), a);
          // An empty file prints nothing, not one blank line.
          if (t) for (const text of t.replace(/\n$/, '').split('\n')) out.push({ text });
        });
        return out;
      }
      case 'head':
      case 'tail': {
        // -n N, -nN and -N all set the count; any other option is refused. tail -n +N, as in bash, is from line N on.
        let n = 10;
        let from = 0;
        const files: string[] = [];
        const count = (v: string | undefined) => {
          const plus = cmd === 'tail' && v !== undefined && /^\+\d+$/.test(v);
          const k = Number(plus ? v.slice(1) : v);
          if (v === undefined || v === '' || !Number.isInteger(k) || k < 0) throw new Fail(`${cmd}: invalid number of lines: '${v ?? ''}'`);
          // +0 and +1 are both the whole file.
          from = plus ? Math.max(1, k) : 0;
          return plus ? n : k;
        };
        // slice(-0) is the whole file, so "tail -n 0" is spelt out: nothing.
        const pick = (lines: string[]) => (cmd === 'head' ? lines.slice(0, n) : from ? lines.slice(from - 1) : n === 0 ? [] : lines.slice(-n));
        for (let i = 0; i < args.length; i++) {
          const a = args[i];
          if (a === '-n') n = count(args[++i]);
          else if (a.startsWith('-n')) n = count(a.slice(2));
          else if (/^-\d+$/.test(a)) n = count(a.slice(1));
          else if (a.length > 1 && a.startsWith('-')) throw invalidOption(cmd, a[1]);
          else files.push(a);
        }
        if (!files.length && this.stdin !== null) return pick(this.stdinLines()).map(text => ({ text }));
        if (!files.length) throw new Fail(`${cmd}: which file?`);
        const out: Line[] = [];
        let shown = 0;
        await this.eachName(cmd, files, out, async f => {
          // From line N on needs the whole file: one over 512 KB is refused rather than shown from part way.
          let longLine = false;
          const t = await this.readText(this.resolve(f), f, from ? undefined : cmd, () => (longLine = true));
          // The heading comes once the file is read: a name that is not there gets its error line alone, as in bash.
          if (files.length > 1) out.push({ text: `${shown++ ? '\n' : ''}==> ${f} <==`, kind: 'dim' });
          const lines = t ? t.replace(/\n$/, '').split('\n') : [];
          for (const text of pick(lines)) out.push({ text });
          // An error line, so it is never passed on as part of the file.
          if (longLine) out.push({ text: `${cmd}: ${f}: its ${cmd === 'head' ? 'first' : 'last'} line is longer than 512 KB, so only the ${cmd === 'head' ? 'first' : 'last'} 512 KB of it are shown`, kind: 'err' });
        });
        return out;
      }
      case 'wc': {
        const piped = !plain.length && this.stdin !== null;
        if (!plain.length && !piped) throw new Fail('wc: which file?');
        // -l, -w and -c pick the columns (lines, words, bytes); none means all three.
        const chosen = ['l', 'w', 'c'].filter(c => flags.has(c));
        const pick = (chosen.length ? chosen : ['l', 'w', 'c']) as Array<'l' | 'w' | 'c'>;
        const totals = { l: 0, w: 0, c: 0 };
        const row = (n: typeof totals, label: string): Line => ({ text: `${pick.map(c => String(n[c]).padStart(7)).join(' ')} ${label}`.trimEnd() });
        const out: Line[] = [];
        // A name that is not there is said and left out of the total; the others are still counted, as bash's wc does.
        await this.eachName(cmd, piped ? [''] : plain, out, async a => {
          const t = piped ? (this.stdin ?? '') : await this.readText(this.resolve(a), a, undefined, undefined, 'count');
          // Lines are counted by their line ends, as every wc does: "one\ntwo" is 1, and an empty file is 0.
          const n = { l: t.split('\n').length - 1, w: t.split(/\s+/).filter(Boolean).length, c: new TextEncoder().encode(t).length };
          for (const c of pick) totals[c] += n[c];
          out.push(row(n, a));
        });
        if (plain.length > 1) out.push(row(totals, 'total'));
        return out;
      }
      case 'grep':
        return this.grep(args);
      case 'find':
        return this.find(args);
      case 'du':
      case 'tree': {
        // Each name given, one after another, as du and tree do (they used to look at the first only).
        const out: Line[] = [];
        for (const a of plain.length ? plain : ['.']) for (const l of cmd === 'du' ? await this.du(a, flags.has('h')) : await this.tree(a)) out.push(l);
        return out;
      }
      case 'mkdir': {
        if (!plain.length) throw new Fail('mkdir: missing operand');
        // Each name in turn: one that is there already, or refused, is said, and the rest are still made (as bash).
        const out: Line[] = [];
        await this.eachName(cmd, plain, out, async a => {
          const path = this.resolve(a);
          this.refuseInto(parentPath(path), `mkdir: cannot create directory '${a}'`);
          if (flags.has('p')) await fs.ensureFolder(path);
          else {
            if (await this.stat(path)) throw new Fail(`mkdir: cannot create directory '${a}': File exists`);
            if ((await this.stat(parentPath(path)))?.kind !== 'folder') throw new Fail(`mkdir: cannot create directory '${a}': No such file or directory (use mkdir -p)`);
            await fs.mkdir(path);
          }
        });
        return out;
      }
      case 'touch': {
        if (!plain.length) throw new Fail('touch: missing file operand');
        const out: Line[] = [];
        await this.eachName(cmd, plain, out, async a => {
          const path = this.resolve(a);
          this.refuseInto(parentPath(path), `touch: cannot touch '${a}'`);
          const e = await this.stat(path);
          if (!e) {
            await this.mustBeFolder(parentPath(path), `touch: cannot touch '${a}'`);
            await fs.writeFile(path, new Uint8Array(0), { mustBeNew: true });
          } else if (e.kind === 'file') {
            // A new "modified" time and nothing else: only its folder's record is written, the file's bytes are neither
            // read nor sent again, and only over the same copy that was read, so a save made in between is not undone.
            try {
              await fs.setModified(path, Date.now(), { replacing: 'id' in e ? e.id : '' });
            } catch (error) {
              if (error instanceof FileChanged) throw new Fail(`touch: '${a}' was changed in another window while this ran, so it was left as that change made it.`);
              throw error;
            }
          }
        });
        return out;
      }
      case 'cp':
      case 'mv':
        return this.copyMove(cmd, flags, plain);
      case 'rm':
      case 'rmdir': {
        if (!plain.length) throw new Fail(`${cmd}: missing operand`);
        const paths: string[] = [];
        // Each name is looked at in turn: one that cannot be removed (a folder without -r, a standard folder, not there)
        // is said, and every other is still moved to the Recycle Bin, as bash's rm does (rm * with one folder among the
        // files used to bin nothing).
        const out: Line[] = [];
        await this.eachName(cmd, plain, out, async a => {
          const path = this.resolve(a);
          // rm -f passes over a name that is not there, as on Debian.
          if (cmd === 'rm' && flags.has('f') && !(await this.stat(path))) return;
          const e = await this.mustStat(path, a);
          if (this.madeUp(path, e)) throw new Fail(`${cmd}: cannot remove '${a}': ${this.readOnly(path)}`);
          if (e.kind === 'folder' && cmd === 'rm' && !flags.has('r') && !flags.has('R')) throw new Fail(`rm: cannot remove '${a}': Is a directory (use rm -r)`);
          if (cmd === 'rmdir' && (e.kind !== 'folder' || (await fs.list(path, true)).length)) throw new Fail(`rmdir: failed to remove '${a}': ${e.kind !== 'folder' ? 'Not a directory' : 'Directory not empty'}`);
          const why = this.machine.protectedReason(path);
          if (why) throw new Fail(`rm: cannot remove '${a}': ${why}`);
          // Compared the way the file system compares names (letter case and Unicode spelling aside), so /documents/work
          // is the same folder as /Documents/Work.
          if (nameKey(this.cwd) === nameKey(path) || nameKey(this.cwd).startsWith(nameKey(path) + '/')) throw new Fail(`rm: cannot remove '${a}': you are standing in it (cd out first)`);
          // The same file named twice (rm a.txt *.txt) is binned once.
          if (!paths.some(p => nameKey(p) === nameKey(path))) paths.push(path);
        });
        if (!paths.length) return out;
        const said = await this.machine.trash(paths);
        if (said) out.push({ text: said, kind: 'dim' });
        return out;
      }
      case 'echo':
        // -n (no line end) is understood rather than printed.
        return [{ text: (args[0] === '-n' ? args.slice(1) : args).join(' ') }];
      case 'open': {
        if (!this.machine.open) throw new Fail('open: there are no desktop apps on the training machine (exit first)');
        if (!plain.length) throw new Fail('open: which file?');
        for (const a of plain) {
          const path = this.resolve(a);
          this.refuseOutOf(path, `open: ${a}`);
          if (this.madeUp(path, await this.mustStat(path, a))) throw new Fail(`open: ${a}: made up by this terminal to look like Debian, not one of your files, so no app can open it (cat shows what it says)`);
          await this.machine.open(path);
        }
        return [];
      }
      case 'history':
        return this.history.map((h, i) => ({ text: `${String(i + 1).padStart(5)}  ${h}` }));
      case 'date':
        return [{ text: new Date().toString() }];
      case 'whoami':
        return [{ text: this.machine.user }];
      case 'clear':
        return [{ text: '', kind: 'clear' }];
      case 'hostname':
        return [{ text: this.machine.host }];
      case 'uname':
        return [{ text: flags.has('a') ? `Linux ${this.machine.host} 6.12.0-tomlinos #1 SMP PREEMPT_DYNAMIC Debian-style (in your browser) x86_64 GNU/Linux` : 'Linux' }];
      case 'ssh':
        return this.ssh(plain[0]);
      case 'scp':
        return this.scp(plain);
      case 'exit':
      case 'logout':
        return this.exit();
      case 'sudo':
        return [{ text: `${this.machine.user} is not in the sudoers file.`, kind: 'err' }, { text: '(There is nothing to be root over: this shell only reaches your own files.)', kind: 'dim' }];
      case 'apt':
      case 'apt-get':
      case 'dpkg':
        return [{ text: `${cmd}: programs cannot be installed here. This is a Debian-style shell over your files, not a whole Debian system;`, kind: 'err' }, { text: 'the real Debian comes with the TOMLIN OS boot stick.', kind: 'dim' }];
      case 'nano':
      case 'vi':
      case 'vim':
        // Light Notes where the desktop can name it; else the file's own app (a machine with only `open`).
        const editor = this.machine.edit ?? this.machine.open;
        if (editor && plain[0]) {
          const a = plain[0];
          const path = this.resolve(a);
          this.refuseInto(parentPath(path), `${cmd}: cannot open '${a}'`);
          const there = await this.stat(path);
          if (there && this.madeUp(path, there)) throw new Fail(`${cmd}: cannot open '${a}': ${this.readOnly(path)}`);
          if (there?.kind === 'folder') throw new Fail(`${cmd}: ${a}: Is a directory`);
          // Light Notes edits text. A picture, a video, a PDF and the like are said to be what they are, with the app
          // that opens them; a file of no known kind is opened as text, as nano would. (An .svg picture is text inside.)
          const type = fileTypeOf(baseName(path));
          const opener = type.apps[0];
          if (opener && !type.apps.includes('editor') && extensionOf(path) !== 'svg') {
            const title = APPS[opener]?.title ?? opener;
            if (!there) throw new Fail(`${cmd}: ${a}: not a text file name, so Light Notes does not make it (a .${extensionOf(path)} file opens in ${title})`);
            throw new Fail(`${cmd}: ${a}: not a text file: it opens in ${title} (try: open ${a})`);
          }
          if (!there) {
            await this.mustBeFolder(parentPath(path), `${cmd}: cannot open '${a}'`);
            await fs.writeFile(path, new Uint8Array(0), { mustBeNew: true });
          }
          await editor(path);
          return [{ text: `Opened ${a} in Light Notes.`, kind: 'dim' }];
        }
        throw new Fail(`${cmd}: not on this machine. On the desktop, "${cmd} file" opens Light Notes.`);
      default: {
        // Every name in COMMAND_TABLE has its case above: a new one without a case does not compile.
        const missing: never = cmd;
        return missing;
      }
    }
  }

  private async ls(targets: string[], flags: Set<string>): Promise<Line[]> {
    const out: Line[] = [];
    // A name that is not there is said, and every other is still listed, as bash's ls does.
    await this.eachName('ls', targets, out, async t => {
      const path = this.resolve(t);
      const e = await this.mustStat(path, `ls: cannot access '${t}'`);
      let entries: Array<{ name: string; kind: 'file' | 'folder'; size: number; modified: number }>;
      if (e.kind === 'file') entries = [{ ...e, name: t }];
      else entries = await this.list(path, flags.has('a'));
      entries.sort((a, b) => a.name.localeCompare(b.name));
      if (targets.length > 1) out.push({ text: `${t}:` });
      if (flags.has('l')) {
        // What the files listed take, in KB as ls counts it (or as -h shows sizes); a file named alone has no total.
        const bytes = entries.reduce((n, x) => n + x.size, 0);
        if (e.kind === 'folder') out.push({ text: `total ${flags.has('h') ? formatSize(bytes) : Math.ceil(bytes / 1024)}`, kind: 'dim' });
        for (const x of entries) {
          const when = lsDate(x.modified);
          const size = flags.has('h') ? formatSize(x.size) : String(x.size);
          out.push({ text: `${x.kind === 'folder' ? 'drwxr-xr-x' : '-rw-r--r--'} ${this.machine.user} ${size.padStart(9)} ${when.padEnd(13)} ${x.name}`, kind: x.kind === 'folder' ? 'dir' : undefined });
        }
      } else {
        // The / after a folder's name is for the screen: into a pipe or a file the names go as they are, as ls gives them.
        for (const x of entries) out.push({ text: x.name + (x.kind === 'folder' && this.toScreen ? '/' : ''), kind: x.kind === 'folder' ? 'dir' : undefined });
      }
    });
    return out;
  }

  /**
   * Every item under `root` (breadth first, paths absolute), up to MAX_WALK. `cut` says there was more: whatever
   * counts or searches the items must then say its answer is incomplete, never pass it off as the whole. `damaged`
   * holds the folders whose record could not be read: the walk goes on past them, and they must be named.
   */
  private async walk(root: string): Promise<{ items: Array<{ path: string; entry: Entry }>; cut: boolean; damaged: string[] }> {
    const items: Array<{ path: string; entry: Entry }> = [];
    const damaged: string[] = [];
    const queue = [root];
    for (let q = 0; q < queue.length; q++) {
      const folder = queue[q];
      let entries: Entry[];
      try {
        // Hidden files are included, as find, du and grep -r include dot files on Debian.
        entries = await this.list(folder, true);
      } catch (error) {
        if (!(error instanceof FolderDamaged)) throw error;
        damaged.push(folder);
        continue;
      }
      for (const entry of entries) {
        if (items.length >= MAX_WALK) return { items, cut: true, damaged };
        const path = joinPath(folder, entry.name);
        items.push({ path, entry });
        if (entry.kind === 'folder') queue.push(path);
      }
      await this.breathe();
    }
    return { items, cut: false, damaged };
  }

  private stoppedNote(cmd: string): Line {
    return { text: `${cmd}: stopped after ${MAX_WALK} items; results are incomplete`, kind: 'err' };
  }

  /** What find, du, tree and grep -r say of a folder whose record cannot be read: its name, not its store key. */
  private damagedNote(cmd: string, shown: string, what: string): Line {
    return { text: `${cmd}: '${shown}': this folder's record is damaged, so what is in it was ${what}. Its files may still be safe; the store needs repairing.`, kind: 'err' };
  }

  private shown(path: string, arg: string, root: string): string {
    if (path === root) return arg;
    const rel = path.slice(root === '/' ? 1 : root.length + 1);
    return arg === '.' ? `./${rel}` : `${arg.replace(/\/$/, '')}/${rel}`;
  }

  private async find(args: string[]): Promise<Line[]> {
    const start = args[0] && !args[0].startsWith('-') ? args[0] : '.';
    // The tests this find knows (-name and -iname, both blind to case, and -type f or d), all of which must hold. Any
    // other is refused, as Debian's find refuses it: -maxdepth or -mtime passed over would print everything as if it had
    // been applied, and -delete would seem to have run.
    const names: RegExp[] = [];
    const types: string[] = [];
    for (let i = start === args[0] ? 1 : 0; i < args.length; i += 2) {
      const a = args[i];
      if (!a.startsWith('-')) throw new Fail(i === 1 && start === args[0] ? `find: one starting folder at a time here: leave out '${a}'` : `find: paths must precede expression: '${a}'`);
      if (a !== '-name' && a !== '-iname' && a !== '-type') throw new Fail(`find: unknown predicate '${a}'\nThis find knows -name, -iname and -type f or d.`);
      const value = args[i + 1];
      if (value === undefined) throw new Fail(`find: missing argument to '${a}'`);
      if (a !== '-type') names.push(globToRegex(value));
      else if (value === 'f' || value === 'd') types.push(value);
      else throw new Fail(`find: unknown argument to -type: ${value}\nThis find knows -type f (files) and -type d (folders).`);
    }
    const root = this.resolve(start);
    await this.mustStat(root, `find: '${start}'`);
    const { items, cut, damaged } = await this.walk(root);
    const out: Line[] = [];
    for (const { path, entry } of items) {
      if (names.every(re => re.test(entry.name)) && types.every(t => (t === 'd') === (entry.kind === 'folder'))) out.push({ text: this.shown(path, start, root), kind: entry.kind === 'folder' ? 'dir' : undefined });
    }
    for (const d of damaged) out.push(this.damagedNote('find', this.shown(d, start, root), 'not listed'));
    if (cut) out.push(this.stoppedNote('find'));
    return out;
  }

  private async grep(args: string[]): Promise<Line[]> {
    const flags = new Set(args.filter(a => /^-[a-zA-Z]+$/.test(a)).flatMap(a => [...a.slice(1)]));
    const [pattern, ...targets] = args.filter(a => !/^-[a-zA-Z]+$/.test(a));
    // Given no file after a |, grep reads what the command before printed.
    const piped = pattern !== undefined && !targets.length && this.stdin !== null;
    if (pattern === undefined || (!targets.length && !piped)) throw new Fail('grep: usage: grep [-i] [-r] [-n] [-v] [-c] [-l] text file-or-folder…');
    const fold = flags.has('i');
    const invert = flags.has('v');
    const needle = fold ? pattern.toLowerCase() : pattern;
    const recursive = flags.has('r') || flags.has('R');
    const out: Line[] = [];
    const files: Array<{ path: string; label: string; entry?: Entry }> = piped ? [{ path: '', label: '(standard input)' }] : [];
    let cut = false;
    // The files grep -r passes over for their size: named at the end, so a search that missed them never reads as "no match".
    const tooBig: string[] = [];
    // A name that is not there is said, and the other files are still searched, as bash's grep does.
    const named = await this.expand(targets);
    await this.eachName('grep', named, out, async t => {
      const path = this.resolve(t);
      const e = await this.mustStat(path, `grep: ${t}`);
      if (e.kind === 'file') files.push({ path, label: t });
      else if (recursive) {
        const walked = await this.walk(path);
        cut ||= walked.cut;
        for (const d of walked.damaged) out.push(this.damagedNote('grep', this.shown(d, t, path), 'not searched'));
        for (const w of walked.items) {
          if (w.entry.kind !== 'file') continue;
          if (w.entry.size <= MAX_READ) files.push({ path: w.path, label: this.shown(w.path, t, path), entry: w.entry });
          else tooBig.push(this.shown(w.path, t, path));
        }
      } else out.push({ text: `grep: ${t}: Is a directory`, kind: 'err' });
    });
    // Each line is labelled with its file when more than one name was given, as in bash, even if only one could be read.
    const many = files.length > 1 || named.length > 1 || recursive;
    let printed = 0;
    let full = false;
    let matched = false;
    for (const f of files) {
      let text: string;
      try {
        text = piped ? (this.stdin ?? '') : f.entry ? await this.readListed(f.path, f.label, f.entry) : await this.readText(f.path, f.label);
      } catch (error) {
        // Pictures and other non-text files are skipped, as grep -I does. Any other refusal (too big, a System file, a
        // read that failed) is said: passed over in silence, it would look exactly like "no match".
        if (error instanceof NotText) continue;
        for (const l of this.said(error)) out.push(l.kind === 'err' ? { ...l, text: `grep: ${l.text}` } : l);
        continue;
      }
      const lines = text.split('\n');
      // An empty file, or nothing piped in, has no lines (not one empty one).
      if (text.endsWith('\n') || !text) lines.pop();
      let hits = 0;
      for (let i = 0; i < lines.length; i++) {
        if (i % 5000 === 0) await this.breathe(out);
        const l = lines[i];
        if ((fold ? l.toLowerCase() : l).includes(needle) === invert) continue;
        hits++;
        if (flags.has('l')) break;
        if (flags.has('c')) continue;
        // The cap is counted within a file too: one big log could print a quarter of a million lines.
        if (this.toScreen && printed >= MAX_MATCHES) {
          full = true;
          break;
        }
        out.push({ text: `${many ? f.label + ':' : ''}${flags.has('n') ? i + 1 + ':' : ''}${l}` });
        printed++;
      }
      if (flags.has('l')) {
        if (hits) out.push({ text: f.label });
      } else if (flags.has('c')) out.push({ text: `${many ? f.label + ':' : ''}${hits}` });
      matched ||= hits > 0;
      if (full) break;
      await this.breathe(out);
    }
    // An error line, so that even where it shows it is never taken as a matching line.
    if (full) out.push({ text: `grep: stopped after ${MAX_MATCHES} matching lines on screen; there may be more (pipe it on, or write it to a file, to get them all)`, kind: 'err' });
    if (tooBig.length) {
      const named = tooBig.slice(0, 5).join(', ') + (tooBig.length > 5 ? ` and ${tooBig.length - 5} more` : '');
      out.push({ text: `grep: ${tooBig.length === 1 ? '1 file' : `${tooBig.length} files`} over 512 KB not searched (the terminal reads up to 512 KB): ${named}`, kind: 'err' });
    }
    if (cut) out.push(this.stoppedNote('grep'));
    // No match is a failure for && and ||, as in bash; grep -c has printed its count (0 too), so it went well.
    if (!matched && !flags.has('c')) this.failed = true;
    return out;
  }

  private async du(arg: string, human: boolean): Promise<Line[]> {
    const root = this.resolve(arg);
    const e = await this.mustStat(root, `du: cannot access '${arg}'`);
    const walked = e.kind === 'file' ? null : await this.walk(root);
    const total = walked ? walked.items.reduce((n, w) => n + w.entry.size, 0) : e.size;
    const size = human ? formatSize(total) : String(Math.ceil(total / 1024));
    // A partial sum is never shown as the total: it is said to be a lower bound (stopped, or a damaged folder not counted).
    const notes = walked ? walked.damaged.map(d => this.damagedNote('du', this.shown(d, arg, root), 'not counted')) : [];
    if (walked?.cut) notes.push(this.stoppedNote('du'));
    if (notes.length) return [...notes, { text: `at least ${size}${human ? '' : ' KB'} in ${arg} (not the total)`, kind: 'dim' }];
    return [{ text: `${size}\t${arg}` }];
  }

  private async tree(arg: string): Promise<Line[]> {
    const root = this.resolve(arg);
    const out: Line[] = [{ text: arg, kind: 'dir' }];
    let dirs = 0;
    let files = 0;
    let cut = false;
    let damaged = 0;
    const draw = async (path: string, indent: string) => {
      await this.breathe(out);
      let entries: Entry[];
      try {
        entries = (await this.list(path)).sort((a, b) => a.name.localeCompare(b.name));
      } catch (error) {
        // A damaged folder is marked where it stands, and the rest of the tree is still drawn.
        if (!(error instanceof FolderDamaged)) throw error;
        damaged++;
        out.push({ text: `${indent}(this folder's record is damaged, so what is in it is not shown)`, kind: 'err' });
        return;
      }
      for (const [i, e] of entries.entries()) {
        if (cut) return;
        if (dirs + files >= MAX_WALK) {
          cut = true;
          return;
        }
        const last = i === entries.length - 1;
        out.push({ text: `${indent}${last ? '└── ' : '├── '}${e.name}`, kind: e.kind === 'folder' ? 'dir' : undefined });
        if (e.kind === 'folder') {
          dirs++;
          await draw(joinPath(path, e.name), indent + (last ? '    ' : '│   '));
        } else files++;
      }
    };
    if ((await this.mustStat(root, arg)).kind !== 'folder') throw new Fail(`tree: ${arg}: Not a directory`);
    await draw(root, '');
    if (cut) out.push(this.stoppedNote('tree'));
    if (damaged) out.push({ text: `tree: ${damaged === 1 ? 'a folder' : `${damaged} folders`} could not be read (damaged); ${damaged === 1 ? 'its' : 'their'} files may still be safe, but the store needs repairing.`, kind: 'err' });
    out.push({ text: `\n${dirs} director${dirs === 1 ? 'y' : 'ies'}, ${files} file${files === 1 ? '' : 's'}${cut || damaged ? ' shown' : ''}`, kind: 'dim' });
    return out;
  }

  private async copyMove(cmd: 'cp' | 'mv', flags: Set<string>, plain: string[]): Promise<Line[]> {
    const fs = this.machine.fs;
    if (plain.length < 2) throw new Fail(`${cmd}: missing destination (${cmd} from to)`);
    const destArg = plain[plain.length - 1];
    const dest = this.resolve(destArg);
    const sources = plain.slice(0, -1).map(a => ({ a, path: this.resolve(a) }));
    for (const s of sources) {
      // cp: what File Explorer will not copy (the top folder, the desktop's System files) is not copied here either.
      // mv: the rule Explorer uses for cut (protectedReason, below) already keeps every System file where it is.
      if (cmd === 'cp' && !this.machine.pretend) {
        const why = copyReason(s.path);
        if (why) throw new Fail(`cp: cannot copy '${s.a}': ${why}`);
      }
      const e = await this.mustStat(s.path, `${cmd}: cannot stat '${s.a}'`);
      if (cmd === 'cp' && e.kind === 'folder' && !flags.has('r') && !flags.has('R')) throw new Fail(`cp: -r not specified; omitting directory '${s.a}'`);
      // A made-up /etc file is copied out as the text cat shows; nothing is ever moved out of /etc, nor /etc copied whole.
      if (this.madeUp(s.path, e) && (cmd === 'mv' || e.kind === 'folder')) throw new Fail(`${cmd}: cannot ${cmd === 'cp' ? 'copy' : 'move'} '${s.a}': ${cmd === 'mv' ? this.readOnly(s.path) : 'it is made up by this terminal to look like Debian; copy the files in it one at a time'}`);
      if (cmd === 'mv') {
        const why = this.machine.protectedReason(s.path);
        if (why) throw new Fail(`mv: cannot move '${s.a}': ${why}`);
        // As rm: the folder the shell stands in (or one it is inside) stays put, or the prompt would name a folder
        // that is no longer there.
        if (nameKey(this.cwd) === nameKey(s.path) || nameKey(this.cwd).startsWith(nameKey(s.path) + '/')) throw new Fail(`mv: cannot move '${s.a}': you are standing in it (cd out first)`);
      }
    }
    const d = await this.stat(dest);
    this.refuseInto(d?.kind === 'folder' ? dest : parentPath(dest), `${cmd}: cannot ${cmd === 'cp' ? 'copy' : 'move'} '${sources[0].a}' to '${destArg}'`);
    // The same name in another letter case is the same item here: mv renames it (notes.txt to NOTES.txt), cp says so.
    if (sources.length === 1 && nameKey(sources[0].path) === nameKey(dest)) {
      if (cmd === 'cp' || baseName(sources[0].path) === baseName(dest)) throw new Fail(`${cmd}: '${sources[0].a}' and '${destArg}' are the same file`);
      await fs.rename(sources[0].path, baseName(dest));
      return [];
    }
    if (d?.kind === 'folder') {
      // Nothing is overwritten, and nothing is quietly renamed to "name (2)": a name already there is said.
      for (const s of sources) {
        const name = baseName(s.path);
        if (nameKey(parentPath(s.path)) === nameKey(dest)) throw new Fail(`${cmd}: '${s.a}' and '${joinPath(destArg, name)}' are the same file`);
        if (await this.stat(joinPath(dest, name))) throw new Fail(`${cmd}: '${destArg}' already has something called '${name}' (nothing is overwritten here; remove it first)`);
      }
      const made = (p: string) => this.machine.virtual?.[p] !== undefined;
      const paths = sources.map(s => s.path).filter(p => !made(p));
      if (cmd === 'cp') {
        for (const s of sources) if (made(s.path)) await fs.writeText(joinPath(dest, baseName(s.path)), this.machine.virtual![s.path], { mustBeNew: true });
        if (paths.length) await fs.copy(paths, dest, { stopped: () => this.stopping });
      } else await fs.move(paths, dest);
      return [];
    }
    // A name ending in / means a folder: when there is none, nothing is renamed to that name (as bash).
    if (/\/$/.test(destArg)) throw new Fail(`${cmd}: cannot ${cmd === 'cp' ? 'copy' : 'move'} '${sources[0].a}' to '${destArg}': ${d ? 'Not a directory' : 'No such directory'}`);
    if (sources.length > 1) throw new Fail(`${cmd}: target '${destArg}' is not a directory`);
    const src = sources[0].path;
    if (d) throw new Fail(`${cmd}: '${destArg}' already exists (nothing is overwritten here; remove it first)`);
    // A name the desktop refuses is said before anything moves (mv used to move the file, then fail the rename).
    const bad = nameProblem(baseName(dest));
    if (bad) throw new Fail(`${cmd}: cannot ${cmd === 'cp' ? 'copy' : 'move'} '${sources[0].a}' to '${destArg}': ${bad}`);
    if ((await this.stat(parentPath(dest)))?.kind !== 'folder') throw new Fail(`${cmd}: cannot create '${destArg}': No such directory`);
    if (cmd === 'mv' && nameKey(parentPath(src)) === nameKey(parentPath(dest))) {
      await fs.rename(src, baseName(dest));
      return [];
    }
    if (cmd === 'mv') {
      // Move, then rename in its new folder (two steps: the file system moves under the same name).
      if (await this.stat(joinPath(parentPath(dest), baseName(src)))) throw new Fail(`mv: '${parentPath(dest)}' already has something called '${baseName(src)}'`);
      await fs.move([src], parentPath(dest));
      if (baseName(src) !== baseName(dest)) await fs.rename(joinPath(parentPath(dest), baseName(src)), baseName(dest));
      return [];
    }
    const e = await this.mustStat(src, src);
    if (e.kind === 'file') {
      const madeUp = this.machine.virtual?.[src];
      await fs.writeFile(dest, madeUp !== undefined ? new TextEncoder().encode(madeUp) : await this.readBytes(src, sources[0].a), { mustBeNew: true });
      return [];
    }
    const [copied] = await fs.copy([src], parentPath(dest), { stopped: () => this.stopping });
    await fs.rename(joinPath(parentPath(dest), copied.name), baseName(dest));
    return [];
  }

  // ---- Training ssh ----------------------------------------------------------------------------------------------

  private async ssh(target: string | undefined): Promise<Line[]> {
    if (!target) throw new Fail('usage: ssh [user@]host   (try: ssh training)');
    const host = target.includes('@') ? target.slice(target.indexOf('@') + 1) : target;
    const user = target.includes('@') ? target.slice(0, target.indexOf('@')) : 'learner';
    if (!/^(training|training\.lan|10\.0\.0\.20)$/i.test(host)) {
      return [
        { text: `ssh: connect to host ${host} port 22: Network is unreachable`, kind: 'err' },
        { text: 'A web page cannot open ssh connections, so only the pretend machine "training" answers here.', kind: 'dim' },
      ];
    }
    if (this.machine.pretend) throw new Fail('You are already on the training machine. Type exit to go back.');
    const connect = async (): Promise<Line[]> => {
      this.secret = true;
      this.pending = async password => {
        if (user !== 'learner' || password !== 'learner') {
          return [{ text: 'Permission denied, please try again. (The training login is learner / learner.)', kind: 'err' }];
        }
        const machine = await this.makeTraining();
        this.stack.push({ machine: this.machine, cwd: this.cwd });
        this.machine = machine;
        this.cwd = machine.home;
        this.previous = machine.home;
        return [
          { text: 'Linux training 6.12.0-amd64 #1 SMP PREEMPT_DYNAMIC Debian 6.12 (pretend) x86_64' },
          { text: '' },
          { text: 'PRETEND MACHINE for learning. It lives in this page; nothing you do here leaves it,', kind: 'ok' },
          { text: 'and it is reset when you exit. Start with: cat README.txt', kind: 'ok' },
          { text: `Last login: ${new Date(Date.now() - 86400000).toDateString()} from 10.0.0.2`, kind: 'dim' },
        ];
      };
      return [{ text: `${user}@${host}'s password:`, kind: 'dim' }];
    };
    const key = 'training';
    if (this.knownHosts.has(key)) return connect();
    this.pending = async answer => {
      if (!/^yes$/i.test(answer.trim())) return [{ text: 'Host key verification failed.', kind: 'err' }];
      this.knownHosts.add(key);
      return [{ text: `Warning: Permanently added '${host}' (ED25519) to the list of known hosts.`, kind: 'dim' }, ...(await connect())];
    };
    return [
      { text: `The authenticity of host '${host} (10.0.0.20)' can't be established.` },
      { text: 'ED25519 key fingerprint is SHA256:Tr41n1ngMach1neOnlyN0tAReal/Key+TomlinOS0Qx.' },
      { text: 'This key is not known by any other names.' },
      { text: 'Are you sure you want to continue connecting (yes/no/[fingerprint])?', kind: 'dim' },
    ];
  }

  private async exit(): Promise<Line[]> {
    const below = this.stack.pop();
    if (!below) return [{ text: 'logout', kind: 'dim' }, { text: '(Close the window to end the terminal.)', kind: 'dim' }];
    this.machine = below.machine;
    this.cwd = below.cwd;
    this.previous = below.cwd;
    return [{ text: 'logout' }, { text: 'Connection to training closed. The training machine was reset.', kind: 'dim' }];
  }

  private async scp(plain: string[]): Promise<Line[]> {
    const [from, to] = plain;
    const remote = /^(?:learner@)?training(?:\.lan)?:(.+)$/i.exec(from ?? '');
    if (!remote || !to) throw new Fail('usage: scp training:path/on/training local-folder   (e.g. scp training:notes/tips.txt .)');
    if (this.machine.pretend) throw new Fail('Run scp from your desktop (exit first); it copies FROM the training machine TO your files.');
    const training = await this.makeTraining();
    // Read as the training machine reads a path: from its home unless it starts with /, and . and .. taken as there.
    const rparts = remote[1].startsWith('/') ? [] : splitPath(training.home);
    for (const part of remote[1].split('/')) {
      if (part === '..') rparts.pop();
      else if (part && part !== '.') rparts.push(part);
    }
    const rpath = joinPath(...rparts);
    const e = await training.fs.stat(rpath);
    if (!e || e.kind !== 'file') throw new Fail(`scp: ${remote[1]}: No such file`);
    const bytes = await training.fs.readFile(rpath);
    const dest = this.resolve(to);
    const d = await this.stat(dest);
    const target = d?.kind === 'folder' ? joinPath(dest, e.name) : dest;
    this.refuseInto(parentPath(target), `scp: cannot write '${to}'`);
    if (await this.stat(target)) throw new Fail(`scp: '${baseName(target)}' already exists here (nothing is overwritten)`);
    await this.mustBeFolder(parentPath(target), `scp: cannot write '${to}'`);
    await this.machine.fs.writeFile(target, bytes, { mustBeNew: true });
    return [{ text: `${e.name.padEnd(30)} 100% ${formatSize(bytes.length).padStart(9)}   pretend link   00:00`, kind: 'dim' }];
  }

  /** Tab: completes the last word against the folder it points into; returns the new line, or the choices. */
  async complete(line: string): Promise<{ line: string; choices: string[] }> {
    // The word starts after the last space or operator (| ; && > <) outside quotes and escapes, read by shellChars as
    // Enter reads the line: "My\ F" is one word, My F, and so is "My F while its quote is still open. A lone & is
    // taken as part of a name (Tom\ &\ J), as before: this shell runs nothing in the background.
    const { chars, open } = readShell(line);
    const bareAmp = (k: number) => chars[k]?.kind === 'bare' && chars[k].c === '&';
    let at = 0;
    for (const ch of chars) if (ch.kind === 'bare' && (/[\s|;<>]/.test(ch.c) || (bareAmp(ch.i) && (bareAmp(ch.i - 1) || bareAmp(ch.i + 1))))) at = ch.i + 1;
    const word = chars.slice(at).filter(ch => ch.kind !== 'mark').map(ch => ch.c).join('');
    // A command is what comes first on the line, and after | ; && or || (a path with a / is a file, even there).
    const before = chars.slice(0, at).filter(ch => !(ch.kind === 'bare' && /\s/.test(ch.c))).at(-1);
    if ((!before || (before.kind === 'bare' && /[|;&]/.test(before.c))) && !word.includes('/')) {
      const hits = TYPED_COMMANDS.filter(n => n.startsWith(word));
      return hits.length === 1 ? { line: line.slice(0, at) + hits[0] + ' ', choices: [] } : { line, choices: hits };
    }
    const slash = word.lastIndexOf('/');
    const dirArg = slash >= 0 ? word.slice(0, slash) || '/' : '.';
    const stem = word.slice(slash + 1).toLowerCase();
    let entries: Entry[] = [];
    try {
      entries = (await this.machine.fs.list(this.resolve(dirArg))).filter(e => e.name.toLowerCase().startsWith(stem));
    } catch {
      return { line, choices: [] };
    }
    // Every character the shell reads as more than a letter of a name is escaped: spaces, quote marks, backslashes, and
    // the & ; ( ) a name may hold (| < > * ? it may not), so the line Tab gives names that one item.
    // Inside a quote still open the name is given inside it: there only " and \ need a backslash, and a ' inside '...' is
    // closed, escaped and opened again ('it'\''s.txt'). A file's name then gets its closing quote; a folder's waits for more.
    const quote =
      open === '"' ? (s: string) => s.replace(/(["\\])/g, '\\$1')
      : open === "'" ? (s: string) => s.replace(/'/g, "'\\''")
      : (s: string) => s.replace(/([\s'"\\&;()])/g, '\\$1');
    const start = line.slice(0, at) + (open ?? '') + (slash >= 0 ? quote(word.slice(0, slash + 1)) : '');
    if (entries.length === 1) {
      const e = entries[0];
      return { line: start + quote(e.name) + (e.kind === 'folder' ? '/' : (open ?? '') + ' '), choices: [] };
    }
    // Several: fill in what they all share, and list them.
    let common = entries[0]?.name ?? '';
    for (const e of entries) while (!e.name.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
    const filled = common.length > stem.length ? start + quote(common) : line;
    return { line: filled, choices: entries.map(e => e.name + (e.kind === 'folder' ? '/' : '')).sort() };
  }
}
