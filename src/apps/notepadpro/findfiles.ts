// Find in files for Light Code: searches every text file under a folder (and its folders), plain or as a pattern
// (regular expression). Caps keep a huge folder from freezing the page: files over 2 MB, more than 2,000 files or
// 1,000 matches stop the search and say so.
import type { FileSystem } from '../../fs/fs.ts';
import { joinPath } from '../../fs/names.ts';
import { extensionOf } from '../../shell/filetypes.ts';
import { LANGS } from './languages.ts';
import { readCodeFile } from './filetext.ts';

export interface FindOptions {
  matchCase: boolean;
  regex: boolean;
}

export interface Hit {
  /** 1-based. */
  line: number;
  col: number;
  /** Offsets in the whole text. */
  start: number;
  end: number;
  /** The line the match is on (cut to 200 letters). */
  text: string;
}

export interface FileHits {
  path: string;
  hits: Hit[];
}

export const MAX_FILE = 2 * 1024 * 1024;

/** Over this many matches in one tab, Replace in open files puts them in as one change (see replaceChanges). */
export const ONE_CHANGE_MATCHES = 5000;

/**
 * The changes a Replace in open files makes in one tab: one per match, so bookmarks, folds and the caret on the lines
 * between stay where they were; but over ONE_CHANGE_MATCHES, one change from the first match to the last, as a
 * million changes froze the page for seconds (and their Undo for longer). `hits` are in order and do not overlap.
 */
export function replaceChanges(text: string, hits: Array<{ from: number; to: number; insert: string }>): Array<{ from: number; to: number; insert: string }> {
  if (hits.length <= ONE_CHANGE_MATCHES) return hits;
  const parts: string[] = [];
  let at = hits[0].from;
  for (const hit of hits) {
    parts.push(text.slice(at, hit.from), hit.insert);
    at = hit.to;
  }
  return [{ from: hits[0].from, to: at, insert: parts.join('') }];
}
export const MAX_FILES = 2000;
export const MAX_HITS = 1000;

export function makePattern(query: string, options: FindOptions): RegExp {
  const flags = options.matchCase ? 'gm' : 'gim';
  if (!options.regex) return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  try {
    return new RegExp(query, flags + 'u');
  } catch (error) {
    throw new Error(`The search pattern is not valid: ${(error as Error).message.replace(/^Invalid regular expression: /, '')}`);
  }
}

export function searchText(text: string, query: string, options: FindOptions, limit = MAX_HITS): Hit[] {
  if (!query) return [];
  const re = makePattern(query, options);
  const hits: Hit[] = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && hits.length < limit) {
    if (m[0] === '') {
      // An empty match (a pattern like "a*") is skipped, and the search moves on, so it cannot loop forever. It moves
      // on a whole letter: with the "u" flag, a step into the middle of an emoji is put back to its start, for ever.
      re.lastIndex = m.index + ((text.codePointAt(m.index) ?? 0) > 0xffff ? 2 : 1);
      continue;
    }
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= m.index) lo = mid;
      else hi = mid - 1;
    }
    const lineEnd = text.indexOf('\n', m.index);
    hits.push({ line: lo + 1, col: m.index - lineStarts[lo] + 1, start: m.index, end: m.index + m[0].length, text: text.slice(lineStarts[lo], lineEnd < 0 ? undefined : lineEnd).replace(/\r$/, '').slice(0, 200) });
  }
  return hits;
}

/**
 * Where a hit found in a file's saved text is in the text open now (a tab with changes not yet saved, `now` being the
 * same search of that text): the match whose line reads the same, nearest the line it was on; else the match nearest
 * that line; null when the text holds none.
 */
export function relocateHit(was: Hit, now: readonly Hit[]): Hit | null {
  const nearest = (list: readonly Hit[]) =>
    list.reduce<Hit | null>((best, h) => {
      if (!best) return h;
      const d = Math.abs(h.line - was.line) - Math.abs(best.line - was.line);
      return d < 0 || (d === 0 && Math.abs(h.col - was.col) < Math.abs(best.col - was.col)) ? h : best;
    }, null);
  return nearest(now.filter(h => h.text === was.text)) ?? nearest(now);
}

/** Files whose names say they are text (the same list the text apps open). */
const TEXT_EXT = /\.(txt|md|markdown|log|ini|cfg|conf|json|xml|html?|js|mjs|cjs|ts|tsx|jsx|css|scss|php|py|rb|go|rs|java|c|h|cpp|hpp|cs|sh|bash|ps1|bat|sql|ya?ml|toml|csv|tsv|s|asm|ics|vcf|url|svg)$/i;

/** And every ending Light Code opens and colours (.vue, .kt, .lua and the rest). */
let langExts: Set<string> | null = null;

export function isTextName(name: string): boolean {
  if (TEXT_EXT.test(name)) return true;
  langExts ??= new Set(LANGS.flatMap(l => l.exts.map(e => e.toLowerCase())));
  const ext = extensionOf(name);
  return ext !== '' && langExts.has(ext);
}

export interface FolderSearch {
  results: FileHits[];
  files: number;
  skipped: number;
  /** Why the search stopped early, if it did. */
  stopped: string | null;
}

/** Searches one file's text: searchText itself, or (Light Code) searchText run in a worker with a time limit. */
export type SearchFn = (text: string, query: string, options: FindOptions, limit: number) => Hit[] | Promise<Hit[]>;

/**
 * Searches `folder` and every folder inside it. `onFile` sees each file with matches as it is found. `search` runs the
 * pattern on each file; an error from it (a pattern that takes too long) stops the search with that error.
 */
export async function findInFolder(fs: FileSystem, folder: string, query: string, options: FindOptions, signal: AbortSignal, onFile?: (f: FileHits) => void, search: SearchFn = searchText): Promise<FolderSearch> {
  makePattern(query, options); // a bad pattern is reported before any reading
  const out: FolderSearch = { results: [], files: 0, skipped: 0, stopped: null };
  let total = 0;
  const walk = async (path: string): Promise<boolean> => {
    for (const e of await fs.list(path)) {
      if (signal.aborted) return false;
      const child = joinPath(path, e.name);
      if (e.kind === 'folder') {
        if (!(await walk(child))) return false;
        continue;
      }
      if (!isTextName(e.name)) continue;
      if (e.size > MAX_FILE) {
        out.skipped++;
        continue;
      }
      if (out.files >= MAX_FILES) {
        out.stopped = `Stopped after ${MAX_FILES} files. Search a smaller folder to see the rest.`;
        return false;
      }
      // Read as Light Code opens it (UTF-8, UTF-16 with or without its mark, or Windows-1252 from an older program),
      // with line endings as the editor holds them (\n only), so a hit's offsets select the same text there. A file
      // that is not text is skipped, and counted as searched only once it was read.
      let file: ReturnType<typeof readCodeFile>;
      try {
        file = readCodeFile(await fs.readFile(child));
      } catch {
        // A file that could not be read just now is passed over, as before, not the end of the search.
        file = null;
      }
      if (!file || file.odd === 'binary') {
        out.skipped++;
        continue;
      }
      out.files++;
      const text = file.text;
      const hits = await search(text, query, options, MAX_HITS - total);
      if (signal.aborted) return false;
      if (hits.length) {
        const found = { path: child, hits };
        out.results.push(found);
        onFile?.(found);
        total += hits.length;
        if (total >= MAX_HITS) {
          out.stopped = `Stopped at ${MAX_HITS} matches. Make the search narrower to see the rest.`;
          return false;
        }
      }
    }
    return true;
  };
  await walk(folder);
  return out;
}
