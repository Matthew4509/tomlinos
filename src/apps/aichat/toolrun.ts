// The tool harness (src/ai/tools/) in the AI conversation Assistant and Chat › Agents show: a tool run behind the same
// Agent interface a plain answer has (aichat/agent.ts), so the pane asks, shows and stops it the same way. What it adds:
//   - the host the tools reach: the signed-in person's own files (shell.fs) and the desktop's apps, nothing else;
//   - a model in its own form: the Local runner with native OpenAI-form tools (assistant/runner.ts askRunner), the
//     built-in browser model by the route the switch picks (ai/tools/forms.ts browserRoute). Claude and OpenRouter answer
//     without tools until their server routes take tools (see toolsFor);
//   - pictures (view_image): offered only to a Local runner that says it reads pictures (runner.ts runnerSeesPictures);
//     the browser models cannot, and keep image_info;
//   - the card: one per job, "Allow once" or "Not now", pressed by the person. A click a script makes (isTrusted false)
//     is not taken, so nothing on the page can press it for them; Stop ends the wait.
import { h, on } from '../../core/dom.ts';
import { runnerSeesPictures, runnerToolsAsk } from '../assistant/runner.ts';
import { systemPrompt, trimHistory, type AnswerFormat, type ChatTurn, type OnDevice } from '../assistant/engine.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { AppHandle, Shell } from '../../shell/types.ts';
import { pathParts } from '../../ai/tools/paths.ts';
import { browserRoute } from '../../ai/tools/forms.ts';
import { deviceModel, nativeModel } from '../../ai/tools/drivers.ts';
import { runTools, type Limits, type RunNote, type ToolModel } from '../../ai/tools/run.ts';
import { offeredTools } from '../../ai/tools/registry.ts';
import { openSurface, type DocSurface } from '../../ai/tools/surfaces.ts';
import { loadHelp } from '../../ai/help/load.ts';
import { showPlace } from '../../shell/showme.ts';
import type { Step } from '../../ai/tools/forms.ts';
import type { CardLine, ToolHost } from '../../ai/tools/types.ts';
import { isDevice, type Agent, type AgentId, type AgentReply, type AgentTurns } from './agent.ts';

/** How much a run may carry, by where the model runs: a small browser model reads far less at once than a home runner. */
const ROOM = {
  device: { readLimit: 3000, history: 3000, limits: { resultLetters: 6000 } as Partial<Limits> },
  runner: { readLimit: 12_000, history: 12_000, limits: { resultLetters: 30_000 } as Partial<Limits> },
};

/** The tools reach the signed-in person's files and the desktop's apps; `own` is the AI's window, never "in front". */
export function toolHost(shell: Shell, own: AppHandle, openedFrom: () => string | null = () => null): ToolHost {
  return {
    fs: shell.fs,
    apps: () => shell.apps().filter(a => !shell.previewLocked(a)).map(a => ({ id: a.id, title: a.title })),
    frontApp: () => {
      const win = shell.windows.stack().reverse().find(w => w.id !== own.id && w.state !== 'min');
      if (!win) return null;
      const title = shell.apps().find(a => a.id === win.appId)?.title ?? win.title;
      // A window opened on a file is keyed "<app>:<path>"; the path is said only when the path rules let the AI see it.
      const arg = win.key.startsWith(`${win.appId}:/`) ? win.key.slice(win.appId.length + 1) : null;
      let file: string | null = null;
      try {
        if (arg && pathParts(arg)) file = arg;
      } catch {
        // In the System folder: not said.
      }
      return { id: win.appId, title, file };
    },
    openedFrom,
    openApp: (id, path) => shell.openApp(id, path),
    recycle: async paths => (await shell.bin.put(paths)).failures.map(f => f.reason),
    // The documents of the open windows (each app offers its own: ai/tools/surfaces.ts), front first, minimised last.
    documents: () => {
      const wins = shell.windows.stack().reverse().filter(w => w.id !== own.id);
      return [...wins.filter(w => w.state !== 'min'), ...wins.filter(w => w.state === 'min')].map(w => openSurface(w.id)).filter((s): s is DocSurface => !!s);
    },
    help: loadHelp,
    // The app's window nearest the front (the app Help was asked from when none is named, else the one in front); a
    // minimised one is not lit (the person could not see it), and the AI's own window never is.
    showMe: (place, app) => {
      const id = app ?? openedFrom() ?? null;
      const wins = shell.windows.stack().reverse().filter(w => w.id !== own.id && w.state !== 'min');
      const win = id ? wins.find(w => w.appId === id) : wins[0];
      const title = shell.apps().find(a => a.id === (id ?? win?.appId))?.title ?? id ?? 'that app';
      if (!win) return { ok: false, words: `${title} is not open in a window, so nothing can be lit. Say where it is in words, or offer to open it with open_app.` };
      return showPlace(win.body, place, title, own.signal);
    },
  };
}

/** The line that tells the model which app's Help menu it was asked from (Help › Ask...); '' when none. */
export function askedFrom(host: ToolHost): string {
  const id = host.openedFrom();
  const title = id ? host.apps().find(a => a.id === id)?.title ?? null : null;
  return title ? ` The person opened you from ${title}'s Help menu, so a question is most likely about ${title}: use search_help for questions about using it.` : '';
}

/**
 * Which AIs a tool run is offered to: the Local runner (native tools) and the built-in browser models. Claude and
 * OpenRouter are not yet: their server routes (server/api/ai.php, openrouter.php) send plain turns only, and each step
 * of a run is a paid request, so they wait on the owner's word (HANDOFF-2026-12-27-PHASE-5.md).
 */
export function toolsFor(agent: AgentId | null): 'runner' | 'device' | null {
  return agent === 'localrunner' ? 'runner' : isDevice(agent) ? 'device' : null;
}

/** What the pane shows while a run goes: the steps done so far, and the card when one waits. */
export interface ToolView {
  step(note: RunNote): void;
  card(lines: CardLine[], signal: AbortSignal): Promise<boolean>;
}

/** The step lines under an answer being written ("Looked: list_files", "Changed: create_file"...). */
export function noteLine(n: RunNote): string {
  const head = n.kind === 'look' ? 'Looked' : n.kind === 'change' ? 'Changed' : n.kind === 'refused' ? 'Not done' : n.kind === 'failed' ? 'Could not' : n.kind === 'repeat' ? 'Skipped' : n.kind === 'broken' ? 'Retrying' : 'Stopping';
  return `${head}${n.tool ? `: ${n.tool}` : ''}${n.kind === 'look' || n.kind === 'change' ? '' : ` (${n.words})`}`;
}

/**
 * A tool run as an Agent: the turns before the question become the run's history, the question its first step. Stop
 * ends the run wherever it is.
 */
export class ToolAgent implements Agent {
  readonly id: AgentId;
  private stopping: AbortController | null = null;
  private readonly kind: 'runner' | 'device';
  private readonly parts: { lrApi: ServiceApi | null; ai: OnDevice; host: ToolHost; view: ToolView; maxInput: () => Promise<number> };

  constructor(id: AgentId, kind: 'runner' | 'device', parts: ToolAgent['parts']) {
    this.id = id;
    this.kind = kind;
    this.parts = parts;
  }

  maxInput(): Promise<number> {
    return this.parts.maxInput();
  }

  private model(): ToolModel {
    if (this.kind === 'runner') return nativeModel(runnerToolsAsk(this.parts.lrApi!));
    const ai = this.parts.ai;
    return deviceModel(async (turns, onText, format, signal) => {
      const stop = () => ai.stop();
      signal.addEventListener('abort', stop, { once: true });
      try {
        return await ai.ask(turns as ChatTurn[], onText, undefined, format as AnswerFormat | null);
      } finally {
        signal.removeEventListener('abort', stop);
      }
    }, browserRoute());
  }

  async ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string }): Promise<AgentReply> {
    const stop = (this.stopping = new AbortController());
    const room = ROOM[this.kind];
    const said = trimHistory(turns, room.history + (turns.at(-1)?.content.length ?? 0)).filter(t => t.role !== 'system');
    const question = said.at(-1)?.role === 'user' ? said.pop()!.content : turns.at(-1)?.content ?? '';
    // Asked once an answer: whether this run's model reads pictures (only a runner can say yes).
    const sees = this.kind === 'runner' && this.parts.lrApi ? await runnerSeesPictures(this.parts.lrApi) : false;
    const host: ToolHost = { ...this.parts.host, seesPictures: () => sees };
    const history: Step[] = said.map(t => (t.role === 'user' ? { kind: 'user', text: t.content } : { kind: 'assistant', text: t.content, raw: '', calls: [] }));
    const r = await runTools({
      model: this.model(),
      tools: offeredTools(host, this.kind),
      // Asked again each turn: a document opened by a call brings its tools into the same answer.
      offer: () => offeredTools(host, this.kind),
      ctx: { host, signal: stop.signal, readLimit: room.readLimit },
      approve: (lines, signal) => this.parts.view.card(lines, signal),
      system: `${systemPrompt()}${askedFrom(host)}`,
      history,
      question,
      limits: room.limits,
      onText,
      onNote: n => this.parts.view.step(n),
    });
    const stopped = r.ended === 'stopped';
    return {
      text: stopped ? options.soFar() || r.text : r.text,
      perSecond: 0, stopped, error: r.error, done: null, used: r.used,
      note: r.ended === 'limit' ? 'The AI reached the most tool steps one answer may take, so it answered from what it had.'
        : r.ended === 'circling' || r.ended === 'failing' ? 'The tools were not getting anywhere, so the AI answered from what it had.' : null,
    };
  }

  stop(): void {
    this.stopping?.abort();
  }
}

/**
 * The card, drawn into `into`: what will change and where, then Allow once and Not now. Only a real click (or key
 * press on the focused button) by the person counts; Stop (the signal) takes it away.
 */
export function toolCard(lines: CardLine[], signal: AbortSignal, place: (card: HTMLElement | null) => void, by: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const allow = h('button', { type: 'button', class: 'chat-code tool-allow' }, 'Allow once');
    const notNow = h('button', { type: 'button', class: 'chat-code tool-not-now' }, 'Not now');
    const card = h('li', { class: 'tool-card', role: 'group', 'aria-label': 'The AI asks to make a change' },
      h('p', { class: 'tool-card-head' }, `${by} asks to make ${lines.length === 1 ? 'this change' : `these ${lines.length} changes`}:`),
      h('ul', { class: 'tool-card-lines' }, ...lines.map(l => h('li', {}, h('span', { class: 'tool-what' }, l.what), h('span', { class: 'tool-where' }, ` in ${l.where}`)))),
      h('div', { class: 'tool-card-buttons' }, allow, notNow));
    const done = new AbortController();
    const finish = (answer: boolean | null) => {
      done.abort();
      place(null);
      if (answer === null) reject(new DOMException('Stopped', 'AbortError'));
      else resolve(answer);
    };
    const press = (answer: boolean) => (e: Event) => {
      if (!e.isTrusted) return;
      finish(answer);
    };
    on(allow, 'click', press(true), done.signal);
    on(notNow, 'click', press(false), done.signal);
    if (signal.aborted) return finish(null);
    signal.addEventListener('abort', () => finish(null), { once: true, signal: done.signal });
    place(card);
    notNow.focus();
  });
}
