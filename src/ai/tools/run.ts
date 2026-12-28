// The tool loop: one answer, in as many turns as the model needs. Each turn the model may answer in words (the run ends)
// or ask for tools. Look tools run at once. Change tools are put on one card per job (all the changes asked for in
// that turn), and run only once the person presses Allow once; Not now refuses them, and every later change in the same
// answer, without another card. The AI never presses the card itself (the pane takes only a real click; see
// aichat/toolcard.ts).
//
// The rules that keep a run safe and short:
//   - a call that cannot be read (bad JSON, a tool not offered, arguments not as its schema says) runs nothing and gets
//     one retry, with the reason; a second in a row ends the run;
//   - at most LIMITS.calls calls and LIMITS.rounds turns an answer; a call asked for again with the same arguments is
//     not run again; a turn of nothing but repeats, or LIMITS.failing turns in a row where every call failed, means the
//     work has stopped moving: the model is then asked once more, with no tools, to answer from what it has;
//   - Stop (the signal) ends the run wherever it is: the model's turn, a card waiting, between two calls;
//   - what came from files goes back fenced as data (fence.ts), and no more than LIMITS.resultLetters in one answer;
//     a picture (view_image) goes labelled as data (forms.ts pictureLabel), at most LIMITS.pictures in one answer.
import { defuse, fenced, FENCE_RULE, newMark } from './fence.ts';
import type { Call, ReadTurn, Step } from './forms.ts';
import { sameCallKey } from './schema.ts';
import { chosenDoc, named, workedOn } from './opendoc.ts';
import { pathParts } from './paths.ts';
import { NOT_SAVED_YET, saveDocument } from './save.ts';
import type { DocSurface } from './surfaces.ts';
import { ToolRefused, type CardLine, type ToolContext, type ToolDef, type ToolOutput } from './types.ts';

export interface Limits {
  /** Tool calls run in one answer. */
  calls: number;
  /** Model turns in one answer (the last, with no tools, included). */
  rounds: number;
  /** Turns in a row in which every call failed, before the run stops asking for tools. */
  failing: number;
  /** Letters of file data sent back in one answer. */
  resultLetters: number;
  /** Pictures sent in one answer (view_image), one a call; the server takes no more in one turn (AI_PICTURES_PER_TURN). */
  pictures: number;
}
export const LIMITS: Limits = { calls: 12, rounds: 8, failing: 3, resultLetters: 60_000, pictures: 2 };

/** One model, in its own form (drivers.ts). `tools` null: words only, for the last turn. Stop is the signal. */
export interface ToolModel {
  turn(system: string, steps: Step[], tools: ToolDef[] | null, onText: (shown: string) => void, signal: AbortSignal): Promise<{ read: ReadTurn; error: string | null }>;
}

/** A step of the run, for the lines under the answer. */
export interface RunNote {
  kind: 'look' | 'change' | 'refused' | 'failed' | 'repeat' | 'broken' | 'limit';
  tool: string;
  words: string;
  /** A change that was run: the line its card said (what, and where), for the record kept when no card is shown. */
  line?: CardLine;
}

/** Why the run ended. */
export type RunEnd = 'answered' | 'stopped' | 'limit' | 'circling' | 'failing' | 'broken' | 'error';

export interface RunResult {
  text: string;
  ended: RunEnd;
  /** Words for the person when it did not end with an answer (null when it did, or was stopped). */
  error: string | null;
  /** The tools run, in order (each once per call). */
  used: string[];
  notes: RunNote[];
}

export interface RunOptions {
  model: ToolModel;
  tools: ToolDef[];
  /**
   * The tools offered, asked again before each turn after the first: a call that opened a document brings that
   * document's tools into the same answer ("open the report and make its title a heading"). Left out: `tools` throughout.
   */
  offer?: () => ToolDef[];
  ctx: ToolContext;
  /** The card: true for Allow once, false for Not now. Throws (AbortError) when Stop ends the wait. */
  approve(lines: CardLine[], signal: AbortSignal): Promise<boolean>;
  /** The system prompt; the harness's rules are added to it. */
  system: string;
  /** The conversation before this question (user and assistant turns). */
  history: Step[];
  question: string;
  limits?: Partial<Limits>;
  onText?(shown: string): void;
  onNote?(note: RunNote): void;
  /** The fence mark (one is made when not given). */
  mark?: string;
}

/** The harness's rules, said to every model before its own form's instructions. */
export const TOOL_RULES = [
  'You can use tools to look at and change the person\'s files and apps in TOMLIN OS. Use a tool only when the question needs one; otherwise just answer.',
  'Tools that change something ask the person first, on a card they press themselves. If a result says they chose Not now, do not try again in this answer: say what you would have done.',
  'Paths start at the top, like /Documents/notes.txt. The person\'s folders are /Desktop, /Documents, /Pictures, /Videos and /Music.',
  FENCE_RULE,
  'Tools for documents, spreadsheets, PDFs, pictures, drawings and saving come while such a file is open; if you need one you do not have, call use_tools.',
  'To work on a file that is not open, open it first with open_file_in, then change it. A change stays unsaved unless its result says it was saved or you use save_file.',
  'The person\'s question ends with a line saying which files are open now, the one in front first: work on those, without asking which file, unless the question names another.',
  'When you have what you need, answer in plain words.',
].join(' ');

/** At most this many open files are named on the Open now line. */
const OPEN_NAMED = 6;

/**
 * How an open file is named on the line: its whole path when the path rules let the AI reach it (so a tool's path is
 * right first time: a model given only "part.tcad" guessed /Documents/part.tcad for a file on the Desktop), else its
 * window name (a file never saved, or one in the System folder, whose path is not said).
 */
function shownAs(d: DocSurface): string {
  const path = d.path();
  if (path) {
    try {
      pathParts(path);
      return path;
    } catch {
      // Not one the AI may name: the window name is said instead.
    }
  }
  return d.name();
}

/**
 * The line that ends the question: the files open now in their apps, the one in front first (ToolHost.documents),
 * so a model works on what the person is looking at rather than asking which file. Names are the person's own words,
 * so they are defused like any file text. '' when the host cannot say.
 */
export function openNowLine(docs: readonly DocSurface[] | undefined, title: (app: string) => string): string {
  if (!docs) return '';
  if (!docs.length) return '(Open now: no file is open in an app.)';
  const named = docs.slice(0, OPEN_NAMED).map((d, i) => `${defuse(shownAs(d)).slice(0, 200)} in ${title(d.app)}${i === 0 ? ' (in front)' : ''}`);
  const more = docs.length > OPEN_NAMED ? `, and ${docs.length - OPEN_NAMED} more` : '';
  return `(Open now: ${named.join('; ')}${more}.)`;
}

const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';

/** A tool's output as the model is given it: the harness's words, then any file data in a fence. */
function resultText(out: ToolOutput, mark: string, room: number): { text: string; letters: number } {
  if (!out.data) return { text: out.words, letters: 0 };
  let data = out.data.text;
  let note = '';
  if (data.length > room) {
    data = data.slice(0, Math.max(0, room));
    note = room > 0 ? ' (cut short: this answer has read as much as it may)' : '';
    if (room <= 0) return { text: `${out.words} Not sent: this answer has already read as much file text as it may. Answer from what you have.`, letters: 0 };
  }
  return { text: `${out.words}${note}\n${fenced(out.data.from, data, mark)}`, letters: data.length };
}

/** Runs one tool call; any fault comes back as words, never as a thrown error (the run carries on). */
async function runOne(tool: ToolDef, call: Call, ctx: ToolContext): Promise<ToolOutput> {
  try {
    return await tool.run(call.args, ctx);
  } catch (error) {
    if (isAbort(error)) throw error;
    const words = error instanceof Error ? error.message : String(error);
    return { ok: false, words: error instanceof ToolRefused ? `Refused: ${words}` : `Could not do it: ${words}` };
  }
}

export async function runTools(o: RunOptions): Promise<RunResult> {
  const limits = { ...LIMITS, ...o.limits };
  const { signal } = o.ctx;
  const mark = o.mark ?? newMark();
  const system = `${o.system}\n\n${TOOL_RULES}`;
  // Said in the question, not the rules, so the start of every request stays the same (a runner reads it from cache).
  const titleOf = (app: string) => o.ctx.host.apps().find(a => a.id === app)?.title ?? app;
  const open = openNowLine(o.ctx.host.documents?.(), titleOf);
  const steps: Step[] = [...o.history, { kind: 'user', text: open ? `${o.question}\n\n${open}` : o.question }];
  const notes: RunNote[] = [];
  const used: string[] = [];
  const done = new Set<string>();
  /** The look calls in `done`: a change that runs makes what they gave old, so they may be asked again after it. */
  const looked = new Set<string>();
  const note = (n: RunNote) => {
    notes.push(n);
    o.onNote?.(n);
  };
  let callsRun = 0;
  let rounds = 0;
  let failingRounds = 0;
  let brokenInRow = 0;
  let lettersSent = 0;
  let picturesSent = 0;
  let saidNotNow = false;
  let offered = o.tools;
  /** Set when the work stopped moving or a limit was met: the next turn is the last, with no tools. */
  let lastTurn: RunEnd | null = null;
  let askedToAnswer = false;
  let shown = '';
  const onText = (t: string) => {
    shown = t;
    o.onText?.(t);
  };
  const stopped = (): RunResult => ({ text: shown, ended: 'stopped', error: null, used, notes });

  while (true) {
    if (signal.aborted) return stopped();
    if (!lastTurn && rounds >= limits.rounds - 1) {
      lastTurn = 'limit';
      note({ kind: 'limit', tool: '', words: `One answer may take at most ${limits.rounds} steps, so the AI is asked to answer now.` });
    }
    if (lastTurn && !askedToAnswer) {
      askedToAnswer = true;
      steps.push({ kind: 'note', text: 'No more tools in this answer. Answer the person now, in plain words, from what you have.' });
    }
    if (rounds > 0 && o.offer) offered = o.offer();
    const tools = lastTurn ? null : offered;
    rounds++;
    shown = '';
    let turn: { read: ReadTurn; error: string | null };
    try {
      turn = await o.model.turn(system, steps, tools, onText, signal);
    } catch (error) {
      if (isAbort(error) || signal.aborted) return stopped();
      throw error;
    }
    if (signal.aborted) return stopped();
    const { read } = turn;
    if (turn.error) return { text: read.text || shown, ended: 'error', error: turn.error, used, notes };
    if (!tools || (!read.calls.length && !read.broken)) {
      const ended: RunEnd = lastTurn ?? 'answered';
      return { text: read.text, ended, error: null, used, notes };
    }

    if (read.broken) {
      brokenInRow++;
      note({ kind: 'broken', tool: '', words: `A tool call could not be read: ${read.broken}.` });
      if (brokenInRow > 1) {
        return { text: read.text, ended: 'broken', error: 'The AI asked for a tool twice in a form that could not be read, so the tool run stopped. Try asking again in other words, or use a larger model.', used, notes };
      }
      steps.push({ kind: 'assistant', text: read.text, raw: rawOf(read), calls: [] });
      steps.push({ kind: 'note', text: `Your tool call could not be used: ${read.broken}. Write it again exactly in the form shown, or answer in words.` });
      continue;
    }
    brokenInRow = 0;

    // The turn's calls: repeats and calls past the limit are answered without running; the changes go on one card.
    type Plan = { call: Call; tool: ToolDef; skip: string | null; line: CardLine | null };
    const plans: Plan[] = [];
    const keysThisTurn = new Set<string>();
    for (const call of read.calls) {
      const tool = offered.find(t => t.name === call.name)!;
      const key = sameCallKey(call.name, call.args);
      let skip: string | null = null;
      if (done.has(key) || keysThisTurn.has(key)) skip = 'Already done above with the same arguments: use that result instead of asking again.';
      else if (callsRun + plans.filter(p => !p.skip).length >= limits.calls) skip = `Not run: one answer may use at most ${limits.calls} tool calls.`;
      else if (tool.kind === 'change' && saidNotNow) skip = 'Not done: the person chose Not now for changes in this answer. Do not ask again; say what you would have done.';
      keysThisTurn.add(key);
      plans.push({ call, tool, skip, line: null });
    }
    const fresh = plans.filter(p => !p.skip);
    if (!fresh.length) {
      // Nothing new to run: past the limit, only changes the person already said Not now to, or only repeats.
      lastTurn = plans.some(p => /at most/.test(p.skip ?? '')) ? 'limit' : plans.every(p => /Not now/.test(p.skip ?? '')) ? 'answered' : 'circling';
      if (lastTurn === 'circling') note({ kind: 'repeat', tool: '', words: 'The AI asked again for what it already had, so it is asked to answer now.' });
    }

    // The card: every change in this turn that passes its own rules, shown once.
    const changes = fresh.filter(p => p.tool.kind === 'change');
    for (const p of changes) {
      try {
        p.line = await p.tool.describe!(p.call.args, o.ctx);
        const asked = chosenDoc(p.call.args);
        if (asked?.saving) workedOn.set(o.ctx, asked);
      } catch (error) {
        if (isAbort(error)) return stopped();
        p.skip = `Refused: ${error instanceof Error ? error.message : String(error)}`;
        note({ kind: 'refused', tool: p.tool.name, words: p.skip });
      }
    }
    const asking = changes.filter(p => p.line);
    let allowed = false;
    /** The documents this card's changes are saved in afterwards ("Allow auto-save"). */
    let toSave: DocSurface[] = [];
    if (asking.length) {
      if (signal.aborted) return stopped();
      // "Allow auto-save": the card says each document it changes is then saved.
      const autoSave = (await o.ctx.host.saving?.())?.auto === true;
      const saves = new Map<DocSurface, CardLine>();
      for (const p of asking) {
        const doc = p.tool.name === 'save_file' ? undefined : chosenDoc(p.call.args);
        const path = doc?.saving ? doc.path() : null;
        if (autoSave && doc && path !== null) saves.set(doc, { what: `Then save ${named(doc)} (Allow auto-save is on), with everything in its window`, where: path });
      }
      toSave = [...saves.keys()];
      try {
        allowed = await o.approve([...asking.map(p => p.line!), ...saves.values()], signal);
      } catch (error) {
        if (isAbort(error) || signal.aborted) return stopped();
        throw error;
      }
      if (signal.aborted) return stopped();
      if (!allowed) {
        saidNotNow = true;
        for (const p of asking) p.skip = 'Not done: the person chose Not now. Do not ask again in this answer; say what you would have done.';
        note({ kind: 'refused', tool: asking.map(p => p.tool.name).join(', '), words: 'You chose Not now.' });
      }
    }

    const results: Array<{ id: string; name: string; content: string; isError: boolean; picture?: ToolOutput['picture'] }> = [];
    let failures = 0;
    let ran = 0;
    for (const p of plans) {
      if (signal.aborted) return stopped();
      if (p.skip) {
        results.push({ id: p.call.id, name: p.call.name, content: p.skip, isError: !/^Already done/.test(p.skip) });
        // A change refused before its card is a failed call: a turn of nothing else is a failing turn.
        if (/^Refused:/.test(p.skip)) {
          ran++;
          failures++;
        }
        if (/^Already done/.test(p.skip)) note({ kind: 'repeat', tool: p.tool.name, words: 'Asked again for the same thing; not run twice.' });
        else if (/at most/.test(p.skip)) note({ kind: 'limit', tool: p.tool.name, words: p.skip });
        continue;
      }
      const out = await runOne(p.tool, p.call, o.ctx).catch(error => {
        if (isAbort(error)) return null;
        throw error;
      });
      if (!out) return stopped();
      if (signal.aborted) {
        // Stop pressed while a change was being made: it was made (or not), and is still said.
        if (p.line) note({ kind: out.ok ? 'change' : 'failed', tool: p.tool.name, words: out.words, line: p.line });
        return stopped();
      }
      callsRun++;
      ran++;
      used.push(p.tool.name);
      if (!p.tool.repeatable) {
        const key = sameCallKey(p.call.name, p.call.args);
        done.add(key);
        if (p.tool.kind !== 'change') looked.add(key);
      }
      if (out.ok && p.tool.kind === 'change') {
        for (const key of looked) done.delete(key);
        looked.clear();
      }
      const r = resultText(out, mark, limits.resultLetters - lettersSent);
      lettersSent += r.letters;
      let text = r.text;
      let picture: ToolOutput['picture'];
      if (out.picture) {
        if (picturesSent < limits.pictures) {
          picture = out.picture;
          picturesSent++;
        } else text += ` Not sent: one answer may show at most ${limits.pictures} pictures. Answer from what you saw, or use image_info.`;
      }
      results.push({ id: p.call.id, name: p.call.name, content: text, isError: !out.ok, ...(picture ? { picture } : {}) });
      if (!out.ok) failures++;
      note({ kind: out.ok ? (p.tool.kind === 'change' ? 'change' : 'look') : 'failed', tool: p.tool.name, words: out.words, ...(p.line ? { line: p.line } : {}) });
    }
    // Auto-save: each document the card said would be saved, once, after its changes; still on only if it is now.
    for (const doc of toSave) {
      const changed = plans.filter(p => !p.skip && chosenDoc(p.call.args) === doc);
      const last = results.filter(r => !r.isError && changed.some(p => p.call.id === r.id)).at(-1);
      if (!last) continue;
      if (signal.aborted) return stopped();
      if ((await o.ctx.host.saving?.())?.auto !== true) break;
      const path = doc.path()!;
      const saved = await saveDocument(doc, o.ctx).catch(error => ({ ok: false, nothing: false, words: `Not saved: ${error instanceof Error ? error.message : String(error)}` }));
      if (saved.nothing) continue;
      if (saved.ok) for (const r of results) if (changed.some(p => p.call.id === r.id)) r.content = r.content.replace(` ${NOT_SAVED_YET}`, '');
      last.content += ` ${saved.words}`;
      note({ kind: saved.ok ? 'change' : 'failed', tool: 'auto_save', words: saved.words, line: { what: `Save ${named(doc)}`, where: path } });
      if (signal.aborted) return stopped();
    }
    steps.push({ kind: 'assistant', text: read.text, raw: rawOf(read), calls: read.calls, ...(read.blocks ? { blocks: read.blocks } : {}) });
    steps.push({ kind: 'results', results });

    failingRounds = ran > 0 && failures === ran ? failingRounds + 1 : 0;
    if (!lastTurn && failingRounds >= limits.failing) {
      lastTurn = 'failing';
      note({ kind: 'limit', tool: '', words: 'The tools kept failing, so the AI is asked to answer now.' });
    }
    if (!lastTurn && callsRun >= limits.calls) {
      lastTurn = 'limit';
      note({ kind: 'limit', tool: '', words: `The ${limits.calls} tool calls one answer may use are used up.` });
    }
  }
}

/** The turn as the model wrote it, sent back as it was in the text and grammar routes. */
const rawOf = (read: ReadTurn): string => read.raw ?? read.text;

