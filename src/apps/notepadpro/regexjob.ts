// The pattern work Light Code hands to a worker (regexworker.ts), so a pattern that backtracks for ever, like (a+)+$
// on "aaaa...!", cannot freeze the page: the worker is stopped after a time limit instead (regexguard.ts).
import { makePattern, searchText, type FindOptions, type Hit } from './findfiles.ts';

export type RegexJob =
  /** Find in files: one file's hits. */
  | { kind: 'search'; text: string; query: string; options: FindOptions; limit: number }
  /** Replace in open files: every match in each text, or "empty" when the pattern can match nothing at all. */
  | { kind: 'matches'; texts: string[]; query: string; options: FindOptions }
  /** The Find panel's pattern run over the text once, as CodeMirror would: line by line, or over the whole text. */
  | { kind: 'probe'; text: string; source: string; flags: string; lines: boolean };

/** One match, as plain data a worker can send back. */
export interface FoundMatch {
  index: number;
  parts: (string | undefined)[];
  groups?: Record<string, string | undefined>;
}

export type JobAnswer = { ok: true; value: unknown } | { ok: false; error: string };

/** Steps past an empty match by a whole letter (with the "u" flag a step into an emoji is put back, for ever). */
const after = (text: string, at: number) => at + ((text.codePointAt(at) ?? 0) > 0xffff ? 2 : 1);

export function runJob(job: RegexJob): Hit[] | FoundMatch[][] | 'empty' | true {
  if (job.kind === 'search') return searchText(job.text, job.query, job.options, job.limit);
  if (job.kind === 'matches') {
    const re = makePattern(job.query, job.options);
    if (re.test('')) return 'empty';
    return job.texts.map(text => {
      re.lastIndex = 0;
      // Empty matches are passed over, as Find in files passes over them, so Replace changes only what Find showed.
      return [...text.matchAll(re)].filter(m => m[0] !== '').map(m => ({ index: m.index ?? 0, parts: [...m], groups: m.groups ? { ...m.groups } : undefined }));
    });
  }
  const re = new RegExp(job.source, job.flags);
  for (const part of job.lines ? job.text.split('\n') : [job.text]) {
    re.lastIndex = 0;
    for (let m = re.exec(part); m; m = re.exec(part)) if (m[0] === '') re.lastIndex = after(part, m.index);
  }
  return true;
}

/** The job's answer, or what went wrong (a pattern that is not valid), as the worker sends it. */
export function answer(job: RegexJob): JobAnswer {
  try {
    return { ok: true, value: runJob(job) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
