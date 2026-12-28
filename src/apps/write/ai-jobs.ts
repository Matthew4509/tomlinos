// Write's document for the AI's tools (ai/tools/surfaces.ts): read as Write's own Markdown, its headings, its own Find,
// and each job as one transaction on the editor, so one Ctrl+Z (Write's own Undo) takes the whole job back. Every
// change goes through Write's own code: its Find and Replace all (find.ts), its paragraph style, list and table
// commands (commands.ts), its Markdown reader for new paragraphs (markdown.ts). Nothing is saved: the window shows the
// document as changed, and the person saves it.
import { findAll, MOST_HITS, replaceAll } from './find.ts';
import { inlineMd, readMarkdown, writeMarkdown } from './markdown.ts';
import { listAround, paraCmd, tableNode, toggleListCmd } from './commands.ts';
import type { PM } from './schema.ts';
import type { MarkJSON } from './model.ts';
import type { Command, EditorState, Fragment, PMNode, Schema, Transaction } from './prosemirror-types.ts';
import type { JobResult, OutlineEntry, TextJob, TextSurface } from '../../ai/tools/surfaces.ts';

/** What the surface needs from a Write window: its editor's state and dispatch, its file, and the page's width. */
export interface WriteParts {
  pm: PM;
  schema: Schema;
  state(): EditorState;
  dispatch(tr: Transaction): void;
  name(): string;
  path(): string | null;
  /** How wide each column of a new table is, for this many columns (Insert › Table's own rule: the writing's width shared). */
  colWidth(cols: number): number;
}

type Done = { tr: Transaction; places: number; note?: string } | { why: string };

const HEADING = /^(title|h[1-6])$/;
const short = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}...` : s);
const notThere = (words: string) => `“${short(words)}” is not in the document. Read it (read_document) or find it (find_in_document) first.`;

/** The Markdown lines, and where in them a paragraph's words first are (from line `from`), as a line number from 1. */
function lineOf(lines: string[], text: string, from = 0): number {
  const probe = text.trim().slice(0, 40);
  if (!probe) return 0;
  for (let i = from; i < lines.length; i++) if (lines[i].includes(probe)) return i + 1;
  return 0;
}

/** New paragraphs from text the model wrote, read as Write reads a Markdown file (# heading, - list, **bold**...). */
function blocksOf(schema: Schema, text: string): Fragment {
  return schema.nodeFromJSON(readMarkdown(text.replace(/\r\n?/g, '\n'))).content;
}

/** The document is one empty paragraph (a new document): put in place of it rather than beside it. */
const isEmptyDoc = (doc: PMNode) => doc.childCount === 1 && doc.firstChild!.isTextblock && doc.firstChild!.content.size === 0;

export function writeJob(parts: WriteParts, state: EditorState, job: TextJob): Done {
  const { pm, schema } = parts;
  const nodes = schema.nodes;
  const doc = state.doc;
  const tr = state.tr;
  /** Runs one of Write's own commands over from..to of the document as the job has it so far, adding its steps to `tr`. */
  const runOver = (from: number, to: number, cmd: Command): boolean => {
    const now = state.apply(tr);
    const chosen = now.apply(now.tr.setSelection(pm.TextSelection.create(now.doc, from, to)));
    let ran = false;
    cmd(chosen, sub => {
      for (const step of sub.steps) tr.step(step);
      ran = true;
    });
    return ran;
  };
  const anchorHit = (anchor: string) => (anchor ? findAll(doc, anchor, { matchCase: false, wholeWord: false }, 1)[0] : undefined);
  switch (job.op) {
    case 'insert': {
      if (!job.text) return { why: 'There is no text to put in.' };
      const many = /\n/.test(job.text.trim());
      if (job.where === 'start' || job.where === 'end') {
        const blocks = blocksOf(schema, job.text);
        if (!blocks.childCount) return { why: 'There is no text to put in.' };
        if (isEmptyDoc(doc)) tr.replaceWith(0, doc.content.size, blocks);
        else tr.insert(job.where === 'start' ? 0 : doc.content.size, blocks);
        return { tr, places: 1 };
      }
      const hit = anchorHit(job.anchor);
      if (!job.anchor) return { why: `Say which words to put it ${job.where} (anchor).` };
      if (!hit) return { why: notThere(job.anchor) };
      if (many) {
        // Lines of their own: new paragraphs after (or before) the paragraph holding the words.
        const $at = doc.resolve(hit.from);
        tr.insert(job.where === 'after' ? $at.after(1) : $at.before(1), blocksOf(schema, job.text));
        return { tr, places: 1 };
      }
      // A few words: into the line, just after (or before) the words, keeping the formatting there.
      const at = job.where === 'after' ? hit.to : hit.from;
      const marks: MarkJSON[] = doc.resolve(at).marks().map(m => ({ type: m.type.name, attrs: { ...m.attrs } }));
      tr.insert(at, inlineMd(job.text.replace(/\s*\n\s*/g, ' '), marks).map(n => schema.nodeFromJSON(n)));
      return { tr, places: 1 };
    }
    case 'replace': {
      if (!job.find) return { why: 'Say what to find.' };
      if (job.find === job.with) return { why: 'The new words are the same as the old ones.' };
      // Every place, as the Find bar's Replace all does (MOST_HITS is only where marking stops).
      const hits = findAll(doc, job.find, { matchCase: job.matchCase, wholeWord: false }, job.all ? Number.MAX_SAFE_INTEGER : 1);
      if (!hits.length) return { why: notThere(job.find) };
      return { tr: replaceAll(state, hits, job.with), places: hits.length };
    }
    case 'format': {
      const targets = job.text.split('\n').map(t => t.trim()).filter(Boolean);
      if (!targets.length) return { why: 'Say which words to format.' };
      const hits: Array<{ from: number; to: number }> = [];
      let cut = false;
      for (const t of targets) {
        const found = findAll(doc, t, { matchCase: false, wholeWord: false }, job.all ? MOST_HITS : 1);
        if (!found.length) return { why: notThere(t) };
        if (job.all && found.length >= MOST_HITS) cut = true;
        hits.push(...found);
      }
      hits.sort((a, b) => a.from - b.from);
      let places = 0;
      if (job.style === 'bold' || job.style === 'italic') {
        const type = job.style === 'bold' ? schema.marks.strong : schema.marks.em;
        for (const hit of hits) {
          if (doc.rangeHasMark(hit.from, hit.to, type)) continue;
          tr.addMark(hit.from, hit.to, type.create());
          places++;
        }
      } else if (job.style === 'bullet_list' || job.style === 'numbered_list') {
        const type = job.style === 'bullet_list' ? nodes.bullet_list : nodes.ordered_list;
        const first = hits[0];
        const last = hits[hits.length - 1];
        const chosen = state.apply(state.tr.setSelection(pm.TextSelection.create(doc, first.from, last.to)));
        if (listAround(schema, chosen)?.node.type === type) return { tr, places: 0, note: 'It was already a list of that kind, so nothing changed.' };
        if (!runOver(first.from, last.to, toggleListCmd(pm, schema, type))) return { why: 'Those lines could not be made a list (they may be in a table, or in different parts of the document).' };
        places = new Set(hits.map(hh => doc.resolve(hh.from).before(doc.resolve(hh.from).depth))).size;
      } else {
        // A paragraph style (Write's Styles, as the ribbon sets them): each paragraph holding the words, once.
        const style = job.style === 'heading' ? `h${job.level}` : job.style;
        const seen = new Set<number>();
        for (const hit of hits) {
          const $f = doc.resolve(hit.from);
          const pos = $f.before($f.depth);
          if (seen.has(pos)) continue;
          seen.add(pos);
          if ($f.parent.type !== nodes.paragraph || $f.parent.attrs.style === style) continue;
          if (runOver(hit.from, hit.to, paraCmd(schema, { style, word: null }))) places++;
        }
      }
      const cutNote = `Only the first ${MOST_HITS.toLocaleString('en-GB')} places of the words were formatted.`;
      if (cut) return { tr, places, note: places ? cutNote : `${cutNote} They were already like that, so nothing changed.` };
      return places ? { tr, places } : { tr, places: 0, note: 'It was already like that, so nothing changed.' };
    }
    case 'table': {
      const cols = job.rows[0]?.length ?? 0;
      if (!cols) return { why: 'The table has no rows.' };
      const table = tableNode(schema, job.rows, parts.colWidth(cols));
      if (job.where === 'start' || job.where === 'end') {
        // A paragraph after the table lets typing carry on below it (as Insert › Table leaves one).
        const content = [table, nodes.paragraph.create()];
        if (isEmptyDoc(doc)) tr.replaceWith(0, doc.content.size, content);
        else if (job.where === 'end') tr.insert(doc.content.size, content);
        else tr.insert(0, table);
        return { tr, places: 1 };
      }
      if (!job.anchor) return { why: `Say which words to put it ${job.where} (anchor).` };
      const hit = anchorHit(job.anchor);
      if (!hit) return { why: notThere(job.anchor) };
      const $at = doc.resolve(hit.from);
      tr.insert(job.where === 'after' ? $at.after(1) : $at.before(1), table);
      return { tr, places: 1 };
    }
  }
}

/** The surface a Write window offers. */
export function writeSurface(parts: WriteParts): TextSurface {
  const run = (job: TextJob, apply: boolean): JobResult => {
    const done = writeJob(parts, parts.state(), job);
    if ('why' in done) return { ok: false, why: done.why };
    if (apply && done.tr.docChanged) {
      // Its own Undo, even straight after typing (the history plugin joins steps less than half a second apart): the
      // flag Write's Replace all sets (find.ts).
      done.tr.setMeta('closeHistory$', true);
      parts.dispatch(done.tr.scrollIntoView());
    }
    return { ok: true, places: done.places, ...(done.note ? { note: done.note } : {}) };
  };
  const read = () => writeMarkdown(parts.state().doc.toJSON());
  return {
    kind: 'text', app: 'write', rich: true,
    name: parts.name, path: parts.path,
    markdown: () => true,
    read,
    outline(): OutlineEntry[] {
      const lines = read().split('\n');
      const out: OutlineEntry[] = [];
      let from = 0;
      parts.state().doc.descendants(node => {
        if (node.type.name !== 'paragraph') return true;
        const style = String(node.attrs.style ?? 'normal');
        if (HEADING.test(style) && node.textContent.trim()) {
          const line = lineOf(lines, node.textContent, from);
          if (line) from = line;
          out.push({ level: style === 'title' ? 1 : Number(style.slice(1)), text: node.textContent, line });
        }
        return false;
      });
      return out;
    },
    find(words, matchCase) {
      const doc = parts.state().doc;
      const lines = read().split('\n');
      const seen = new Set<number>();
      const out: Array<{ line: number; text: string }> = [];
      for (const hit of findAll(doc, words, { matchCase, wholeWord: false })) {
        const $f = doc.resolve(hit.from);
        const start = $f.start($f.depth);
        if (seen.has(start)) continue;
        seen.add(start);
        out.push({ line: lineOf(lines, $f.parent.textContent), text: $f.parent.textContent });
        if (out.length >= 50) break;
      }
      return out;
    },
    plan: job => run(job, false),
    apply: job => run(job, true),
  };
}
