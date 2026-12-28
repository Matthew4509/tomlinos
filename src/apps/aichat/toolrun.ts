// The tool harness (src/ai/tools/) in the AI conversation Assistant and Chat › Agents show: a tool run behind the same
// Agent interface a plain answer has (aichat/agent.ts), so the pane asks, shows and stops it the same way. What it adds:
//   - the host the tools reach: the signed-in person's own files (shell.fs) and the desktop's apps, nothing else;
//   - a model in its own form: the Local runner and OpenRouter with native OpenAI-form tools (assistant/runner.ts
//     askRunner), Claude with its own (assistant/claude.ts askClaudeTools), the built-in browser model by the route the
//     switch picks (ai/tools/forms.ts browserRoute). The server only carries tools and calls; every tool runs here;
//   - pictures (view_image): offered to Claude, and to a Local runner that says it reads pictures (runner.ts
//     runnerSeesPictures); the browser models cannot, and keep image_info; OpenRouter's models are not asked;
//   - the card: one per job, "Allow once" or "Not now", pressed by the person. A click a script makes (isTrusted false)
//     is not taken, so nothing on the page can press it for them; Stop ends the wait. With "Auto-approve" on (Settings ›
//     AI) the pane answers the card itself, without showing it, and records what was done;
//   - a locked screen: the files stay shut then, so the run waits at its next step (model turn, card or tool) and goes
//     on once the screen is unlocked (whenUnlocked).
import { h, on } from '../../core/dom.ts';
import { runnerSeesPictures, runnerToolsAsk } from '../assistant/runner.ts';
import { systemPrompt, trimHistory, type AnswerFormat, type ChatTurn, type OnDevice } from '../assistant/engine.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { AppHandle, Shell } from '../../shell/types.ts';
import { pathParts } from '../../ai/tools/paths.ts';
import { browserRoute } from '../../ai/tools/forms.ts';
import { claudeModel, deviceModel, nativeModel } from '../../ai/tools/drivers.ts';
import { askClaudeTools, type ClaudeDone } from '../assistant/claude.ts';
import { runTools, type Limits, type RunNote, type ToolModel } from '../../ai/tools/run.ts';
import { offeredTools } from '../../ai/tools/registry.ts';
import { openSurface, type DocSurface } from '../../ai/tools/surfaces.ts';
import { savingChoices } from '../assistant/prefs.ts';
import { loadHelp } from '../../ai/help/load.ts';
import { showPlace } from '../../shell/showme.ts';
import type { Step } from '../../ai/tools/forms.ts';
import type { CardLine, ToolContext, ToolDef, ToolHost } from '../../ai/tools/types.ts';
import { GROUPS } from '../../ai/tools/groups.ts';
import { isDevice, type Agent, type AgentId, type AgentReply, type AgentTurns } from './agent.ts';

/** How much a run may carry, by where the model runs: a small browser model reads far less at once than a home runner. */
const ROOM = {
  device: { readLimit: 3000, history: 3000, limits: { resultLetters: 6000 } as Partial<Limits> },
  runner: { readLimit: 12_000, history: 12_000, limits: { resultLetters: 30_000 } as Partial<Limits> },
  // Paid by the token: a long chat still goes, but file text is held as for the runner.
  claude: { readLimit: 12_000, history: 100_000, limits: { resultLetters: 30_000 } as Partial<Limits> },
  openrouter: { readLimit: 12_000, history: 100_000, limits: { resultLetters: 30_000 } as Partial<Limits> },
};

export type ToolKind = keyof typeof ROOM;

/**
 * Resolves once the screen is not locked (at once when it is not): the server refuses the person's files and paid keys
 * while it is, so work that needs them waits. A plain screensaver that asks for nothing does not count. Stop ends the wait.
 */
export function whenUnlocked(shell: Shell, signal?: AbortSignal): Promise<void> {
  if (!shell.lock?.locks) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = new AbortController();
    const stopped = () => {
      done.abort();
      reject(new DOMException('Stopped', 'AbortError'));
    };
    if (signal?.aborted) return stopped();
    signal?.addEventListener('abort', stopped, { once: true, signal: done.signal });
    shell.lockChanged.on(locked => {
      if (locked) return;
      done.abort();
      resolve();
    }, done.signal);
  });
}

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
    openApp: async (id, path) => {
      await shell.openApp(id, path);
      sideBySide(shell, own);
    },
    recycle: async paths => (await shell.bin.put(paths)).failures.map(f => f.reason),
    // The documents of the open windows (each app offers its own: ai/tools/surfaces.ts), front first, minimised last.
    documents: () => {
      const wins = shell.windows.stack().reverse().filter(w => w.id !== own.id);
      return [...wins.filter(w => w.state !== 'min'), ...wins.filter(w => w.state === 'min')].map(w => openSurface(w.id)).filter((s): s is DocSurface => !!s);
    },
    help: loadHelp,
    // Read at each use; only Settings › AI changes them, by a real click.
    saving: () => savingChoices(shell.fs),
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

/**
 * A window the AI opened that the AI's own window would cover (its title bar's close button under it): the two are put
 * side by side, the AI's on the right half and the document on the left, so the person sees the change being made
 * while the card, which brings the AI's window to the front, waits. Not on a narrow screen, and not when the AI's window
 * is maximised, minimised or already snapped.
 */
export function sideBySide(shell: Shell, own: AppHandle): void {
  const stack = shell.windows.stack();
  const mine = stack.find(w => w.id === own.id);
  const opened = [...stack].reverse().find(w => w.id !== own.id && w.state !== 'min');
  if (!mine || !opened || mine.state !== 'normal' || mine.unsnapped || window.innerWidth < 1000) return;
  const r = mine.rect;
  const o = opened.rect;
  // The opened window's close button sits at its top right corner.
  const x = o.x + o.w - 20;
  const y = o.y + 12;
  if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) return;
  shell.windows.snap(mine, 'right');
  shell.windows.snap(opened, 'left');
}

/** The line that tells the model which app's Help menu it was asked from (Help › Ask...); '' when none. */
export function askedFrom(host: ToolHost): string {
  const id = host.openedFrom();
  const title = id ? host.apps().find(a => a.id === id)?.title ?? null : null;
  return title ? ` The person opened you from ${title}'s Help menu, so a question is most likely about ${title}: use search_help for questions about using it.` : '';
}

/** Which kind of tool run an AI gets; each step of one with Claude or OpenRouter is a paid request of its own. */
export function toolsFor(agent: AgentId | null): ToolKind | null {
  return agent === 'localrunner' ? 'runner' : agent === 'claude' || agent === 'openrouter' ? agent : isDevice(agent) ? 'device' : null;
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
  private readonly kind: ToolKind;
  /** `api`: the server route of the runner or the service (null for a built-in model). `plain`: the same AI without
   *  tools, for a model that takes none. `order`: the chat's order of added tool groups (registry.ts offeredTools). */
  private readonly parts: { api: ServiceApi | null; ai: OnDevice; host: ToolHost; view: ToolView; plain: Agent; unlocked: (signal: AbortSignal) => Promise<void>; order?: string[] };
  private done: ClaudeDone | null = null;
  /** Why the Local runner last stopped ('max_tokens' at the length limit). */
  private runnerStop = '';

  constructor(id: AgentId, kind: ToolKind, parts: ToolAgent['parts']) {
    this.id = id;
    this.kind = kind;
    this.parts = parts;
  }

  maxInput(): Promise<number> {
    return this.parts.plain.maxInput();
  }

  private model(): ToolModel {
    const api = this.parts.api!;
    const spent = (line: unknown) => (this.done = line as ClaudeDone | null);
    // The runner's last line is kept only for why it stopped (an answer cut at the length limit is said so); it costs nothing.
    if (this.kind === 'runner') return nativeModel(runnerToolsAsk(api, line => (this.runnerStop = typeof line.stop === 'string' ? line.stop : '')));
    if (this.kind === 'openrouter') return nativeModel(runnerToolsAsk(api, spent), true);
    if (this.kind === 'claude') {
      return claudeModel(async (system, messages, tools, onText, signal, choice) => {
        const r = await askClaudeTools(api, system, messages, tools, onText, signal, choice);
        spent(r.done);
        return r;
      });
    }
    const ai = this.parts.ai;
    return deviceModel(async (turns, onText, format, signal) => {
      // Asked first, so Stop reaches it while it waits for another app's answer (it is then not written), and a Stop
      // pressed just before counts too.
      const answer = ai.ask(turns as ChatTurn[], onText, undefined, format as AnswerFormat | null);
      const stop = () => ai.stop();
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      try {
        return await answer;
      } finally {
        signal.removeEventListener('abort', stop);
      }
    }, browserRoute());
  }

  /** The tools, each waiting for an unlocked screen before it looks or changes anything. */
  private waiting(tools: ToolDef[], signal: AbortSignal): ToolDef[] {
    return tools.map(t => ({
      ...t,
      ...(t.describe ? { describe: async (args, ctx) => (await this.parts.unlocked(signal), t.describe!(args, ctx)) } satisfies Partial<ToolDef> : {}),
      run: async (args, ctx) => (await this.parts.unlocked(signal), t.run(args, ctx)),
    }));
  }

  async ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string }): Promise<AgentReply> {
    const stop = (this.stopping = new AbortController());
    this.done = null;
    this.runnerStop = '';
    const room = ROOM[this.kind];
    const said = trimHistory(turns, room.history + (turns.at(-1)?.content.length ?? 0)).filter(t => t.role !== 'system');
    const question = said.at(-1)?.role === 'user' ? said.pop()!.content : turns.at(-1)?.content ?? '';
    // Asked once an answer: whether this run's model reads pictures. Claude does; a runner says for itself.
    const sees = this.kind === 'claude' || (this.kind === 'runner' && !!this.parts.api && await runnerSeesPictures(this.parts.api));
    const saving = this.parts.host.saving;
    const host: ToolHost = {
      ...this.parts.host, seesPictures: () => sees,
      ...(saving ? { saving: async () => (await this.parts.unlocked(stop.signal), saving()) } : {}),
    };
    const history: Step[] = said.map(t => (t.role === 'user' ? { kind: 'user', text: t.content } : { kind: 'assistant', text: t.content, raw: '', calls: [] }));
    // Claude takes a conversation that starts with the person only.
    if (this.kind === 'claude') while (history[0]?.kind === 'assistant') history.shift();
    // One context for the whole job: it keeps the tool groups added to it (use_tools, or a document opened).
    const ctx: ToolContext = { host, signal: stop.signal, readLimit: room.readLimit, asked: new Set() };
    const offer = () => this.waiting(offeredTools(host, this.kind === 'device' ? 'device' : 'runner', GROUPS, ctx.asked, this.parts.order), stop.signal);
    const model = this.model();
    let steps = 0;
    let r;
    try {
      r = await runTools({
        model: {
          turn: async (system, list, tools, shown, signal) => {
            await this.parts.unlocked(signal);
            const t = await model.turn(system, list, tools, shown, signal);
            steps++;
            return t;
          },
        },
        tools: offer(),
        // Asked again each turn: a document opened by a call, or use_tools, brings more tools into the same answer.
        offer,
        ctx,
        approve: async (lines, signal) => (await this.parts.unlocked(signal), this.parts.view.card(lines, signal)),
        system: `${systemPrompt()}${askedFrom(host)}`,
        history,
        question,
        limits: room.limits,
        onText,
        onNote: n => this.parts.view.step(n),
      });
    } catch (error) {
      // An OpenRouter model that takes no tools is refused before any work: asked again without them.
      if (steps || !(error as { data?: { noTools?: boolean } }).data?.noTools) throw error;
      const plain = await this.parts.plain.ask(turns, onText, options);
      return { ...plain, note: plain.note ?? 'This model takes no tools, so it answered without them.' };
    }
    const stopped = r.ended === 'stopped';
    const why = this.kind === 'runner' ? this.runnerStop : (this.done as ClaudeDone | null)?.stop ?? '';
    return {
      text: stopped ? options.soFar() || r.text : r.text,
      perSecond: 0, stopped, error: r.error, done: this.done, used: r.used,
      note: r.ended === 'limit' ? 'The AI reached the most tool steps one answer may take, so it answered from what it had.'
        : r.ended === 'circling' || r.ended === 'failing' ? 'The tools were not getting anywhere, so the AI answered from what it had.'
          : why === 'max_tokens' || why === 'length' ? 'The answer reached the length limit, so it ends part-way. Ask it to carry on, or ask for a shorter answer.' : null,
    };
  }

  stop(): void {
    this.stopping?.abort();
    this.parts.plain.stop();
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
    // Someone typing (in the chat box or any other text field) keeps their place: their next Space or Enter must not
    // press a button. The card is then announced instead. Otherwise Not now takes focus, refusing being the safe side.
    const typing = isTextField(document.activeElement);
    if (typing) card.append(h('span', { class: 'visually-hidden', role: 'alert' }, `${by} asks to make a change. Allow once or Not now are under the answer.`));
    place(card);
    if (!typing) notNow.focus();
  });
}

/** Whether `el` takes typed text (a text box, a box of lines, or editable text). */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  const box = el as HTMLInputElement;
  if (tag === 'textarea') return !box.disabled && !box.readOnly;
  if (tag === 'input') return !box.disabled && !box.readOnly && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'].includes(box.type);
  return (el as HTMLElement).isContentEditable === true;
}
