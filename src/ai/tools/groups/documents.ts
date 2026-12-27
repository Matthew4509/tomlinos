// The Documents group: a document open in Write, Light Notes or Light Code (Notepad is the shared notepad folder those
// two are built on). Look: read_document, find_in_document, document_outline. Change (a card first): insert_text,
// replace_text, format_text (bold, italic, heading, title, lists), insert_table. Every job goes through the app's own
// code by its surface (ai/tools/surfaces.ts; Write's write/ai-jobs.ts, the plain-text apps' ai/tools/textjobs.ts) and is
// one step on that app's Undo. They work on documents open in their windows; a file that is not open is refused with
// words to open it first. Nothing is saved: the person saves.
import { plural } from '../../../core/format.ts';
import { documentFor, documentForCard, doneWords, openOf, whereOf, named, plainWords } from '../opendoc.ts';
import { FORMAT_STYLES, WHERE, type FormatStyle, type TextJob, type TextSurface, type Where } from '../surfaces.ts';
import { tableRows } from '../textjobs.ts';
import { linesFrom } from './files.ts';
import { ToolRefused, type Args, type ToolDef, type ToolGroup } from '../types.ts';

/** The most letters one insert_text puts in, and one replace_text's new words. */
export const INSERT_MOST = 20_000;

const PATH = { type: 'string', description: 'The open document\'s file, like /Documents/report.docx (the one in front when not given)', maxLength: 1024 } as const;
const WHERE_ARG = { type: 'string', enum: WHERE, description: 'end (the default), start, or after or before the anchor words' } as const;
const ANCHOR = { type: 'string', description: 'The words to put it after or before', maxLength: 500 } as const;

const short = (s: string, most = 60) => (s.length > most ? `${s.slice(0, most)}...` : s);
const quoted = (s: string) => `“${short(s.replace(/\s+/g, ' ').trim())}”`;

const where = (args: Args): Where => (args.where === undefined ? 'end' : (String(args.where) as Where));
const STYLE_WORDS: Record<FormatStyle, (level: number) => string> = {
  bold: () => 'bold', italic: () => 'italic', heading: l => `a heading (level ${l})`, title: () => 'the title',
  bullet_list: () => 'a bulleted list', numbered_list: () => 'a numbered list', normal: () => 'normal text',
};

/** The job a change call asks for, checked as the schema cannot (a table's rows). */
function jobOf(name: string, args: Args): TextJob {
  switch (name) {
    case 'insert_text':
      return { op: 'insert', text: String(args.text ?? ''), where: where(args), anchor: String(args.anchor ?? '') };
    case 'replace_text':
      return { op: 'replace', find: String(args.find ?? ''), with: String(args.with ?? ''), all: args.all !== false, matchCase: args.match_case !== false };
    case 'format_text': {
      const style = String(args.style) as FormatStyle;
      return { op: 'format', text: String(args.text ?? ''), style, level: Number(args.level ?? 1), all: args.all === true };
    }
    default: {
      const rows = tableRows(String(args.rows ?? ''));
      if (typeof rows === 'string') throw new ToolRefused(rows);
      return { op: 'table', rows, where: where(args), anchor: String(args.anchor ?? '') };
    }
  }
}

/** A change's card line: the job checked against the document as it is now (a missing word is refused before any card). */
function cardWhat(job: TextJob, places: number, doc: TextSurface): string {
  const at = job.op === 'insert' || job.op === 'table' ? (job.where === 'end' ? 'at the end' : job.where === 'start' ? 'at the start' : `${job.where} ${quoted(job.anchor)}`) : '';
  const marks = doc.rich ? '' : ' (as Markdown marks)';
  switch (job.op) {
    case 'insert':
      return `Put in ${plural(job.text.length, 'letter')} of text ${at}: ${quoted(job.text)}`;
    case 'replace':
      return `Replace ${quoted(job.find)} with ${quoted(job.with)} (${plural(places, 'place')})`;
    case 'format':
      return `Make ${quoted(job.text)} ${STYLE_WORDS[job.style](job.level)}${job.all ? ' everywhere it is' : ''}${marks}`;
    case 'table':
      return `Put in a table of ${plural(job.rows.length, 'row')} and ${plural(job.rows[0].length, 'column')} ${at}${marks}`;
  }
}

/** A change tool: its card checks the job on the document (changing nothing); its run does it as one Undo step. */
function changeTool(def: Omit<ToolDef, 'group' | 'kind' | 'describe' | 'run'>): ToolDef {
  return {
    ...def, group: 'Documents', kind: 'change',
    async describe(args, ctx) {
      const doc = await documentForCard(args, ctx, 'text');
      const job = jobOf(def.name, args);
      const plan = doc.plan(job);
      if (!plan.ok) throw new ToolRefused(plainWords(plan.why));
      if (!plan.places && plan.note) throw new ToolRefused(plainWords(plan.note));
      return { what: cardWhat(job, plan.places, doc), where: whereOf(doc, ctx) };
    },
    async run(args, ctx) {
      const doc = await documentFor(args, ctx, 'text');
      const done = doc.apply(jobOf(def.name, args));
      if (!done.ok) return { ok: false, words: `Not done: ${plainWords(done.why)}` };
      if (!done.places) return { ok: true, words: done.note ?? 'Nothing needed changing.' };
      const what = def.name === 'replace_text' ? `Replaced ${plural(done.places, 'place')}` : def.name === 'format_text' ? `Formatted ${plural(done.places, 'place')}` : def.name === 'insert_table' ? 'Put in the table' : 'Put in the text';
      return { ok: true, words: doneWords(doc, ctx, what) + (done.note ? ` ${plainWords(done.note)}` : '') };
    },
  };
}

const readDocument: ToolDef = {
  name: 'read_document', group: 'Documents', kind: 'look',
  description: 'Reads the document open in Write, Light Notes or Light Code (Write\'s as Markdown), from first_line on, up to a limit.',
  parameters: { type: 'object', properties: { path: PATH, first_line: { type: 'integer', description: 'The line to start at (1 when not given)', minimum: 1, maximum: 10_000_000 } } },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'text');
    const part = linesFrom(doc.read(), Number(args.first_line ?? 1), ctx.readLimit);
    const rest = part.last < part.total ? ` There is more: ask again with first_line ${part.last + 1}.` : ' That is the end.';
    const how = doc.rich ? ' Write gives it as Markdown: # starts a heading, **two stars** are bold, - a list, | a table.' : '';
    return { ok: true, words: `${named(doc)}, lines ${part.first} to ${part.last} of ${part.total}.${rest}${how}`, data: { from: `read_document ${doc.path() ?? doc.name()}`, text: part.text } };
  },
};

const findInDocument: ToolDef = {
  name: 'find_in_document', group: 'Documents', kind: 'look',
  description: 'Finds the lines of the open document that hold the words (case not minded unless match_case).',
  parameters: { type: 'object', properties: { words: { type: 'string', description: 'Words to find', maxLength: 500 }, path: PATH, match_case: { type: 'boolean', description: 'Capitals must match' } }, required: ['words'] },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'text');
    const found = doc.find(String(args.words), args.match_case === true);
    if (!found.length) return { ok: true, words: `${quoted(String(args.words))} is not in ${named(doc)}.` };
    return { ok: true, words: `${plural(found.length, 'line')} of ${named(doc)} hold it${found.length >= 50 ? ' (the first 50)' : ''}:`, data: { from: `find_in_document ${doc.path() ?? doc.name()}`, text: found.map(f => `line ${f.line}: ${short(f.text, 200)}`).join('\n') } };
  },
};

const documentOutline: ToolDef = {
  name: 'document_outline', group: 'Documents', kind: 'look',
  description: 'Lists the headings of the open document, with their lines.',
  parameters: { type: 'object', properties: { path: PATH } },
  async run(args, ctx) {
    const doc = await documentFor(args, ctx, 'text');
    if (!doc.rich && !doc.markdown()) return { ok: true, words: `${named(doc)} is a code file: it has no headings.` };
    const heads = doc.outline();
    if (!heads.length) return { ok: true, words: `${named(doc)} has no headings${doc.rich ? '' : ' (no lines starting with #)'}.` };
    return { ok: true, words: `${plural(heads.length, 'heading')} in ${named(doc)}:`, data: { from: `document_outline ${doc.path() ?? doc.name()}`, text: heads.map(hd => `${'  '.repeat(hd.level - 1)}${hd.line ? `line ${hd.line}: ` : ''}${hd.text}`).join('\n') } };
  },
};

const insertText = changeTool({
  name: 'insert_text',
  description: 'Puts text into the open document: at the end (the default), at the start, or after or before some words. In Write, new lines may use Markdown (# heading, - list, **bold**).',
  parameters: { type: 'object', properties: { text: { type: 'string', description: 'The text to put in', maxLength: INSERT_MOST }, where: WHERE_ARG, anchor: ANCHOR, path: PATH }, required: ['text'] },
});

const replaceText = changeTool({
  name: 'replace_text',
  description: 'Replaces words in the open document with others: every place by default (all false: the first only); capitals must match unless match_case is false.',
  parameters: {
    type: 'object',
    properties: { find: { type: 'string', description: 'The words now there', maxLength: 500 }, with: { type: 'string', description: 'The words to put instead', maxLength: INSERT_MOST }, all: { type: 'boolean', description: 'Every place (true when not given)' }, match_case: { type: 'boolean', description: 'Capitals must match (true when not given)' }, path: PATH },
    required: ['find', 'with'],
  },
});

const formatText = changeTool({
  name: 'format_text',
  description: 'Formats words of the open document: bold or italic, or the line holding them as a heading, the title, a list or normal text. Several lines: one a line.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The words to format (for a list, each item on its own line)', maxLength: 2000 },
      style: { type: 'string', enum: FORMAT_STYLES, description: 'bold, italic, heading, title, bullet_list, numbered_list or normal' },
      level: { type: 'integer', description: 'A heading\'s level, 1 to 3 (1 when not given)', minimum: 1, maximum: 3 },
      all: { type: 'boolean', description: 'Every place the words are (only the first when not given)' },
      path: PATH,
    },
    required: ['text', 'style'],
  },
});

const insertTable = changeTool({
  name: 'insert_table',
  description: 'Puts a table into the open document: a row a line, cells split by | (the first row the headings).',
  parameters: { type: 'object', properties: { rows: { type: 'string', description: 'Like "Name | Total\\nApples | 3"', maxLength: 10_000 }, where: WHERE_ARG, anchor: ANCHOR, path: PATH }, required: ['rows'] },
});

export const documentsGroup: ToolGroup = {
  name: 'Documents',
  tools: [readDocument, findInDocument, documentOutline, insertText, replaceText, formatText, insertTable],
  offered: host => openOf(host, 'text').length > 0,
};
