// The Documents group's jobs on a plain-text document (Light Notes, Light Code): the whole text before, the whole text
// after. The app puts the change in through its own code as one Undo step (Light Notes the way its Replace all does,
// Light Code as one editor change). Finding and replacing are Light Notes' own (notepad/text.ts: the same search its
// Find next and Replace all make). Plain text has no bold or headings of its own, so format_text and insert_table write
// Markdown marks (**bold**, # heading, - list, a | table |), and refuse in a code file, where marks would break it.
import { findNext, replaceAll } from '../../apps/notepad/text.ts';
import { spanOf, type Span } from '../../apps/notepad/history.ts';
import type { JobResult, OutlineEntry, TextJob, TextSurface, Where } from './surfaces.ts';

export type TextPlan = { ok: true; after: string; places: number; note?: string } | { ok: false; why: string };

/** The most rows and columns insert_table makes. */
export const TABLE_MOST = { rows: 50, cols: 20 };

/**
 * A table written by the model as text: a row a line, cells split by | (Markdown's own form, its --- line passed over)
 * or by tabs. A string with words for the model when it is not one.
 */
export function tableRows(raw: string): string[][] | string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  const rows: string[][] = [];
  for (const line of lines) {
    if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line)) continue;
    const cells = line.includes('\t') ? line.split('\t') : line.replace(/^\|/, '').replace(/\|$/, '').split('|');
    rows.push(cells.map(c => c.trim()));
  }
  if (!rows.length) return 'The table has no rows: give a row a line, its cells split by |.';
  if (rows.length > TABLE_MOST.rows) return `A table here has at most ${TABLE_MOST.rows} rows.`;
  const cols = Math.max(...rows.map(r => r.length));
  if (cols > TABLE_MOST.cols) return `A table here has at most ${TABLE_MOST.cols} columns.`;
  return rows.map(r => [...r, ...Array<string>(cols - r.length).fill('')]);
}

/** A table as Markdown: the first row its headings. */
export function markdownTable(rows: string[][]): string {
  const cell = (c: string) => c.replace(/\|/g, '\\|');
  const line = (r: string[]) => `| ${r.map(cell).join(' | ')} |`;
  return [line(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
}

/** The Markdown headings of a text (# to ######), with their line numbers. */
export function textOutline(text: string): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  let fence = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (m && m[2]) out.push({ level: m[1].length, text: m[2], line: i + 1 });
  });
  return out;
}

/** The lines holding the words (Light Notes' own Find: case and accents ignored unless matchCase). */
export function textFind(text: string, words: string, matchCase: boolean, most = 50): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  if (!words) return out;
  let from = 0;
  let lastLine = -1;
  const starts = lineStarts(text);
  while (out.length < most) {
    const hit = findNext(text, words, from, { matchCase, backwards: false });
    if (!hit || hit.wrapped || (out.length && hit.start < from)) break;
    const line = lineOf(starts, hit.start);
    if (line !== lastLine) {
      out.push({ line: line + 1, text: text.slice(starts[line], line + 1 < starts.length ? starts[line + 1] - 1 : text.length) });
      lastLine = line;
    }
    from = hit.end;
  }
  return out;
}

const lineStarts = (text: string) => {
  const s = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) s.push(i + 1);
  return s;
};
const lineOf = (starts: number[], at: number) => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

/** Every place (or the first) the words are, as Light Notes' Find next steps through them. */
function places(text: string, words: string, matchCase: boolean, all: boolean): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (true) {
    const hit = findNext(text, words, from, { matchCase, backwards: false });
    if (!hit || hit.wrapped || (out.length && hit.start < from)) break;
    out.push({ start: hit.start, end: hit.end });
    if (!all) break;
    from = hit.end;
  }
  return out;
}

const notThere = (words: string) => `“${words.length > 60 ? `${words.slice(0, 60)}...` : words}” is not in the document. Read it (read_document) or find it (find_in_document) first.`;

/** A line's own Markdown mark at its start (heading, list), taken off before another is put on. */
const LINE_MARK = /^(\s*)(#{1,6}\s+|[-*+]\s+|\d{1,3}[.)]\s+)?/;

/** How many asterisks run up to `at` (from the left), and on from `at` (to the right). */
const starsBefore = (text: string, at: number) => {
  let i = at;
  while (i > 0 && text[i - 1] === '*') i--;
  return at - i;
};
const starsAfter = (text: string, at: number) => {
  let i = at;
  while (i < text.length && text[i] === '*') i++;
  return i - at;
};

/** What a job does to a plain text: the whole text after it, and how many places changed. */
export function planText(text: string, job: TextJob, markdown: boolean): TextPlan {
  switch (job.op) {
    case 'insert': {
      if (!job.text) return { ok: false, why: 'There is no text to put in.' };
      return putAt(text, job.text, job.where, job.anchor, false);
    }
    case 'replace': {
      if (!job.find) return { ok: false, why: 'Say what to find.' };
      if (job.find === job.with) return { ok: false, why: 'The new words are the same as the old ones.' };
      if (job.all) {
        const r = replaceAll(text, job.find, job.with, job.matchCase);
        return r.count ? { ok: true, after: r.text, places: r.count } : { ok: false, why: notThere(job.find) };
      }
      const at = places(text, job.find, job.matchCase, false)[0];
      if (!at) return { ok: false, why: notThere(job.find) };
      return { ok: true, after: text.slice(0, at.start) + job.with + text.slice(at.end), places: 1 };
    }
    case 'format': {
      if (!markdown) return { ok: false, why: 'This is a code file: bold, headings and lists would change the code. Open a Markdown or text file, or use Write.' };
      const targets = job.text.split('\n').map(t => t.trim()).filter(Boolean);
      if (!targets.length) return { ok: false, why: 'Say which words to format.' };
      const found: Array<{ start: number; end: number }> = [];
      for (const t of targets) {
        const at = places(text, t, false, job.all);
        if (!at.length) return { ok: false, why: notThere(t) };
        found.push(...at);
      }
      found.sort((a, b) => a.start - b.start);
      if (job.style === 'bold' || job.style === 'italic') {
        const mark = job.style === 'bold' ? '**' : '*';
        let after = text;
        let n = 0;
        for (const f of [...found].reverse()) {
          // The asterisks hard against the words each side: 2 or more is bold, an odd run (1 or 3) italic.
          const [left, right] = [starsBefore(after, f.start), starsAfter(after, f.end)];
          const already = job.style === 'bold' ? left >= 2 && right >= 2 : left % 2 === 1 && right % 2 === 1;
          if (already) continue;
          after = after.slice(0, f.start) + mark + after.slice(f.start, f.end) + mark + after.slice(f.end);
          n++;
        }
        return { ok: true, after, places: n, ...(n ? {} : { note: 'It was already like that, so nothing changed.' }) };
      }
      // Normal: the bold and italic marks round the words come off too (up to three asterisks each side).
      let marked = text;
      let spans = found;
      if (job.style === 'normal') {
        let shift = 0;
        spans = [];
        for (const f of found) {
          const [s, e] = [f.start - shift, f.end - shift];
          if (s < 0 || e > marked.length || s > e) continue;
          const k = Math.min(3, starsBefore(marked, s), starsAfter(marked, e));
          if (k) marked = marked.slice(0, s - k) + marked.slice(s, e) + marked.slice(e + k);
          shift += 2 * k;
          spans.push({ start: s - k, end: e - k });
        }
      }
      // A line-wide style: each line holding the words, once.
      const starts = lineStarts(marked);
      const lines = [...new Set(spans.map(f => lineOf(starts, f.start)))].sort((a, b) => a - b);
      const all = marked.split('\n');
      const was = text.split('\n');
      let n = 0;
      lines.forEach((li, i) => {
        const line = all[li];
        const [lead, indent] = [LINE_MARK.exec(line)![0], LINE_MARK.exec(line)![1]];
        const body = line.slice(lead.length);
        const mark = job.style === 'heading' ? `${'#'.repeat(job.level)} ` : job.style === 'title' ? '# ' : job.style === 'bullet_list' ? '- ' : job.style === 'numbered_list' ? `${i + 1}. ` : '';
        const next = (job.style === 'bullet_list' || job.style === 'numbered_list' ? indent : '') + mark + body;
        if (next !== was[li]) n++;
        all[li] = next;
      });
      return { ok: true, after: all.join('\n'), places: n, ...(n ? {} : { note: 'It was already like that, so nothing changed.' }) };
    }
    case 'table': {
      if (!markdown) return { ok: false, why: 'This is a code file: a table would change the code. Open a Markdown or text file, or use Write.' };
      return putAt(text, markdownTable(job.rows), job.where, job.anchor, true);
    }
  }
}

/** Puts `ins` in: at the start or end, or before or after the anchor's words (`block`: on lines of its own). */
function putAt(text: string, ins: string, where: Where, anchor: string, block: boolean): TextPlan {
  const lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
  if (where === 'end') {
    if (!text) return { ok: true, after: ins, places: 1 };
    const gap = block ? (text.endsWith('\n\n') ? '' : text.endsWith('\n') ? lineBreak : lineBreak + lineBreak) : text.endsWith('\n') ? '' : lineBreak;
    return { ok: true, after: text + gap + ins, places: 1 };
  }
  if (where === 'start') {
    if (!text) return { ok: true, after: ins, places: 1 };
    return { ok: true, after: ins + (block ? lineBreak + lineBreak : ins.endsWith('\n') ? '' : lineBreak) + text, places: 1 };
  }
  if (!anchor) return { ok: false, why: `Say which words to put it ${where} (anchor).` };
  const at = places(text, anchor, false, false)[0];
  if (!at) return { ok: false, why: notThere(anchor) };
  if (!block) return { ok: true, after: where === 'after' ? text.slice(0, at.end) + ins + text.slice(at.end) : text.slice(0, at.start) + ins + text.slice(at.start), places: 1 };
  // A table goes on lines of its ins, after (or before) the line holding the anchor.
  const starts = lineStarts(text);
  const li = lineOf(starts, at.start);
  if (where === 'before') {
    const s = starts[li];
    return { ok: true, after: text.slice(0, s) + ins + lineBreak + lineBreak + text.slice(s), places: 1 };
  }
  const e = li + 1 < starts.length ? starts[li + 1] : text.length;
  const before = text.slice(0, e);
  return { ok: true, after: before + (before.endsWith('\n') ? lineBreak : lineBreak + lineBreak) + ins + (e < text.length ? lineBreak + lineBreak : '') + text.slice(e), places: 1 };
}

/** A plan as the surface's answer (the text after it left out). */
export const asResult = (p: TextPlan): JobResult => (p.ok ? { ok: true, places: p.places, ...(p.note ? { note: p.note } : {}) } : { ok: false, why: p.why });

/** Whether a plain-text file takes Markdown marks: a text or Markdown file, or one never saved (not code, data or settings). */
export function takesMarks(path: string | null): boolean {
  if (!path) return true;
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 || /^(txt|text|md|markdown|mdown|mkd)$/i.test(name.slice(dot + 1));
}

/** What a plain-text app gives its surface: its text, and its own way to put a whole new text in as one Undo step. */
export interface PlainParts {
  app: string;
  name(): string;
  path(): string | null;
  text(): string;
  /** `span`: the part that changed (what is the same at both ends left out). */
  put(before: string, after: string, span: Span): void;
  /** False while the window has no text to change (its file could not be opened). */
  usable(): boolean;
  holds?(key: string): boolean;
  choose?(key: string): void;
}

/** The surface a Light Notes or Light Code window offers. */
export function plainSurface(parts: PlainParts): TextSurface {
  const run = (job: TextJob, apply: boolean): JobResult => {
    if (!parts.usable()) return { ok: false, why: 'This window has no text to change: its file was not opened.' };
    const before = parts.text();
    const plan = planText(before, job, takesMarks(parts.path()));
    if (apply && plan.ok && plan.after !== before) parts.put(before, plan.after, spanOf(before, plan.after));
    return asResult(plan);
  };
  return {
    kind: 'text', app: parts.app, rich: false,
    name: parts.name, path: parts.path,
    ...(parts.holds ? { holds: parts.holds } : {}),
    ...(parts.choose ? { choose: parts.choose } : {}),
    markdown: () => takesMarks(parts.path()),
    read: parts.text,
    outline: () => (takesMarks(parts.path()) ? textOutline(parts.text()) : []),
    find: (words, matchCase) => textFind(parts.text(), words, matchCase),
    plan: job => run(job, false),
    apply: job => run(job, true),
  };
}
