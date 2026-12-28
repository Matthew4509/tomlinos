// Chat's Agents tab: pick an AI, connect it, and talk; every thread is kept in Documents/AI chats (aichat/agents.ts).
// The built-in models run on this device (assistant/engine.ts; connecting loads the model, the first time a download
// from this TOMLIN OS). Claude answers with the person's own key (assistant/claude.ts; the key is added in the
// Claude settings in Settings › AI). The AI can be swapped in the middle of a thread; each answer is labelled with the AI
// that wrote it.
//
// The built-in AI and the open thread belong to the whole desktop, not to this tab: moving from the Overview's chat to
// another view shows "Already connected" and the chat so far. A model already running (started here or in another view) is joined without starting it again, and the thread
// (aichat/live.ts) is the same one every view shows.
//
// The person's own choices (assistant/prefs.ts): favourite models come first and the first is chosen when nothing else
// is; hidden ones stay out of the list; "Disconnect when idle" frees the graphics memory after a while without a
// question, and the next message starts the same model again by itself. While an answer is written, the line under it
// says how it is going; Copy, Regenerate and Edit sit under the messages. When the built-in AI stops part-way or cannot
// start, a short line says so, and "What happened?" opens a small box with the likely reason and the ways out.
//
// A locked screen (Settings › AI, "When the screen locks"): with "Free the CPU and GPU" an answer from a model on this
// computer is stopped and the built-in model unloaded at once; otherwise it carries on. Either way a tool run waits at
// its next step, and the thread is written, only once the screen is unlocked (the files are shut till then).
//
// The Assistant app shows the same pane in its compact form (`compact`): only the thread and the box, with the model
// picker and the other controls moved to its menu bar and toolbar. There is no Connect step: the first question starts
// the chosen model.
import { h, on } from '../../core/dom.ts';
import { errorWords } from '../../shell/dialogs.ts';
import { formatSize } from '../../core/format.ts';
import { ServiceApi } from '../../net/service.ts';
import { joinPath } from '../../fs/names.ts';
import { writeChosen } from '../../shell/docwindow.ts';
import { pickSave } from '../../shell/filepicker.ts';
import type { DialogButton } from '../../shell/dialogs.ts';
import type { AppHandle } from '../../shell/types.ts';
import { checkDevice, OLD_CHIP_MAX_INPUT, fitText, isDownloadProblem, jobPrompt, modelName, probeSavedModel, startProblem, IN_ANOTHER_TAB, OnDevice, rememberModel, type StopReason } from '../assistant/engine.ts';
import { listModels, withMyModels, type ModelInfo } from '../assistant/models.ts';
import { autoApproves, defaultDevice, IDLE_MINUTES, lockFrees, NO_PREFS, orderModels, readPrefs, withFavourite, withPinned, changePrefs as changePrefsFile, type AiPrefs } from '../assistant/prefs.ts';
import { money, type ClaudeSettings } from '../assistant/claude.ts';
import type { OpenRouterSettings } from '../assistant/openrouter.ts';
import { readRunnerModel, runnerName, type LocalRunnerSettings } from '../assistant/runner.ts';
import { baseName } from '../../fs/names.ts';
import { pickFile } from '../../shell/filepicker.ts';
import { isTextName } from '../notepadpro/findfiles.ts';
import { AGENT_FOLDER, listThreads, openThread, threadFromText, threadLabel, threadToText, titleFrom, type AgentThread, type AgentTurn } from './agents.ts';
import { footWords, LiveChat, PIECE_HINT, writingWords, type Pending } from './live.ts';
import { agentId, deviceAgent, deviceModel, isCloud, isDevice, isHome, serviceName, type Agent, type AgentId, type AgentTurns, type CloudAgent } from './agent.ts';
import { OnDeviceAgent, ServiceAgent } from './agentkinds.ts';
import { noteLine, toolCard, toolHost, toolsFor, ToolAgent, whenUnlocked } from './toolrun.ts';
import { loadHelp } from '../../ai/help/load.ts';
import { asksForHelp, DEVICE_HELP_LETTERS, helpPrompt } from '../../ai/help/search.ts';
import { markdownNodes } from './markdown.ts';
import { aiSettingsChanged } from '../../ai/changed.ts';
import { startHelpWith } from './helprule.ts';

/**
 * The person's answer, per thread and per service, to "Send them to <service> too?" about answers written on this
 * device: 'all' sends them, 'only' leaves them (and the questions they answered) out. Kept for the thread object and
 * for its file, so another view or the same thread opened again does not ask again. The answer by file is dropped when
 * the thread is deleted and whenever a thread first takes a file name (a name set free can go to another chat, which
 * is asked afresh).
 */
const earlierSent = new WeakMap<AgentThread, Map<CloudAgent, 'all' | 'only'>>();
const earlierSentByFile = new Map<string, 'all' | 'only'>();
const forgetEarlier = (file: string): void => {
  for (const key of [...earlierSentByFile.keys()]) if (key.slice(key.indexOf('/') + 1).toLowerCase() === file.toLowerCase()) earlierSentByFile.delete(key);
};
/** Every Claude and OpenRouter model name read while the page is open: an answer under one of them came from there,
 *  though the model chosen in Settings has changed since. */
const cloudNames = new Set<string>(['Claude', 'OpenRouter']);
/** Per thread, the order in which tool groups were added to it, so its tool list keeps the same start (registry.ts). */
const toolOrder = new WeakMap<AgentThread, string[]>();

/** How a question is sent: a new one; the last one again (Regenerate); or the last one cut short after the chip stopped. */
type SendMode = 'new' | 'again' | 'short';

/** Why the last try went wrong, for "What happened?": what kind, the words, the question it lost, and which AI. */
interface Trouble {
  kind: 'lost' | 'start' | 'empty';
  words: string;
  question: { text: string; shown: string } | null;
  agent: AgentId | null;
}

export interface PaneOptions {
  /** The Assistant's form: no rows of buttons and no Connect step (the first question starts the chosen model). */
  compact?: boolean;
  /** Called after the controls are drawn again, so a menu bar or toolbar outside the pane can follow them. */
  changed?: () => void;
  /** The app whose Help › Ask... opened it (its id), null when none: help questions are then about that app. */
  openedFrom?: () => string | null;
}

/** The pane, and its controls for a menu bar outside it (each control's own `disabled` says whether it can be used). */
export interface AgentPane {
  el: HTMLElement;
  shown: (want?: CloudAgent) => Promise<void>;
  pick: HTMLSelectElement;
  box: HTMLTextAreaElement;
  buttons: Record<'newChat' | 'pin' | 'stop' | 'saveAs' | 'openSaved' | 'remove' | 'disconnect' | 'keys' | 'summarise' | 'rewrite' | 'askFile', HTMLButtonElement>;
  idle: HTMLInputElement;
  /** "Let the AI use tools": the person's files and apps, each change asked on a card first (aichat/toolrun.ts). */
  tools: HTMLInputElement;
  /** The kept threads the Recent list holds, newest first (file names). */
  recent: () => string[];
  /** Opens a kept thread by its file name, as the Recent list does. */
  openRecent: (name: string) => void;
  /** The thread open now is kept in this file (null until first kept). */
  file: () => string | null;
}

export function agentPane(app: AppHandle, opts: PaneOptions = {}): AgentPane {
  const { shell, signal } = app;
  const compact = !!opts.compact;
  const api = shell.account ? new ServiceApi(shell.account.api.base, 'ai') : null;
  const orApi = shell.account ? new ServiceApi(shell.account.api.base, 'openrouter') : null;
  const lrApi = shell.account ? new ServiceApi(shell.account.api.base, 'localrunner') : null;
  const ai = new OnDevice();
  signal.addEventListener('abort', () => void ai.unload(), { once: true });
  const live = LiveChat.for(shell);

  let models: ModelInfo[] = [];
  let prefs: AiPrefs = { ...NO_PREFS, favourites: [], hidden: [] };
  let claude: ClaudeSettings | null = null;
  let openrouter: OpenRouterSettings | null = null;
  let runner: LocalRunnerSettings | null = null;
  /** The agent that answers (aichat/agent.ts); null until connected. */
  let connected: AgentId | null = null;
  /**
   * What this pane is doing: nothing, asking the "earlier messages" question (nothing else is sent meanwhile), starting
   * a model, or waiting for its own answer from `agent` (whose stop() ends it; `stopAsked` once Stop was pressed). The built-in AI is shared by every view, so it can be answering in another one while this pane is idle:
   * `elsewhere()`.
   */
  type PaneState =
    | { k: 'idle' }
    | { k: 'asking' }
    | { k: 'starting' }
    | { k: 'answering'; agent: Agent; stopAsked: boolean };
  /** The answers the lock screen stopped ("Free the CPU and GPU"), said as that. */
  const lockStopped = new WeakSet<Agent>();
  let state: PaneState = { k: 'idle' };
  /** This tab is starting a model, or waiting for its own answer. */
  const busy = () => state.k === 'starting' || state.k === 'answering';
  /** The shared AI is answering in another view. */
  const elsewhere = () => live.busy && !busy();
  let trouble: Trouble | null = null;

  const pick = h('select', { class: 'agent-pick', 'aria-label': 'Agent' });
  const starBtn = h('button', { type: 'button', class: 'chat-code agent-star', 'aria-label': 'Favourite', 'aria-pressed': 'false' }, '☆');
  // Pin: the agent chosen first on every device the person uses (kept in their files, so a smaller PC does not undo it).
  const pinBtn = h('button', { type: 'button', class: 'chat-code agent-pin', 'aria-pressed': 'false' }, 'Pin');
  const connectBtn = h('button', { type: 'button', class: 'chat-code' }, 'Connect');
  // Disconnect: for the built-in AI it stops the model for the whole
  // desktop (every view too) and frees its graphics memory; the thread stays.
  const disconnectBtn = h('button', { type: 'button', class: 'chat-code', hidden: true, title: 'Stop the AI. The thread stays; for the built-in AI its graphics memory is freed.' }, 'Disconnect');
  const keyBtn = h('button', { type: 'button', class: 'chat-code', title: 'Add or change your Claude or OpenRouter key, or the Local runner, in Settings › AI' }, 'AI keys...');
  const idleBox = h('input', { type: 'checkbox' });
  const idleLabel = h('label', { class: 'agent-idle', title: `After ${IDLE_MINUTES} minutes without a question, the built-in AI stops and frees its graphics memory. Your next message starts it again by itself.` }, idleBox, ' Disconnect when idle');
  // Tools: the Local runner and the built-in models may look at the person's files and apps, and ask to change them.
  const toolsBox = h('input', { type: 'checkbox', checked: true });
  const toolsLabel = h('label', { class: 'agent-idle', title: 'The AI may look at your files and apps, and asks (on a card you press) before it changes or saves anything, unless you allow that in Settings › AI. With Claude or OpenRouter, what it reads is sent to them, and each step is a paid request.' }, toolsBox, ' Use tools');
  /** A tool run's card waiting for the person, drawn at the end of the thread (aichat/toolrun.ts toolCard). */
  let toolCardEl: HTMLElement | null = null;
  const recent = h('select', { class: 'agent-pick', 'aria-label': 'Recent threads' });
  const newBtn = h('button', { type: 'button', class: 'chat-code' }, compact ? 'New chat' : 'New thread');
  const saveBtn = h('button', { type: 'button', class: 'chat-code', title: 'Save a copy of this thread somewhere else' }, 'Save as...');
  const openBtn = h('button', { type: 'button', class: 'chat-code', title: 'Open a thread saved with Save as... as a new thread' }, 'Open a saved thread...');
  const deleteBtn = h('button', { type: 'button', class: 'chat-code', title: 'Move this thread to the Recycle Bin' }, 'Delete');
  // Quick jobs on text in the box, or on a text file.
  const sumBtn = h('button', { type: 'button', class: 'chat-code', title: 'Summarise the text in the box, or a file you choose' }, 'Summarise');
  const rewriteBtn = h('button', { type: 'button', class: 'chat-code', title: 'Rewrite the text in the box clearly and politely' }, 'Rewrite');
  const askFileBtn = h('button', { type: 'button', class: 'chat-code', title: 'Choose a text file, then ask a question about it' }, 'Ask about a file...');
  const noteText = h('span', {});
  const note = h('p', { class: 'agent-note', role: 'status', hidden: true }, noteText);
  const progress = h('progress', { class: 'agent-progress', max: 1, value: 0, hidden: true });
  // The thread is not a live region (the answer is drawn again every 80 ms while it comes, and its timer ticks each
  // second): a screen reader is told once, by `said`, that an answer has begun, and then its words or what went wrong.
  const list = h('ol', { class: 'chat-msgs', 'aria-label': 'Thread' });
  const said = h('p', { class: 'visually-hidden', 'aria-live': 'polite' });
  const announce = (words: string): void => {
    // Emptied first, so the same words said twice are still read out.
    said.textContent = '';
    window.setTimeout(() => (said.textContent = words.replace(/\s+/g, ' ').trim().slice(0, 600)), 50);
  };
  const box = h('textarea', { class: 'chat-box', rows: 2, 'aria-label': 'Message to the agent' });
  const sendBtn = h('button', { type: 'submit', class: 'chat-send' }, 'Send');
  const stopBtn = h('button', { type: 'button', class: 'chat-code', hidden: true }, 'Stop');
  const form = h('form', { class: 'chat-say' }, box, sendBtn, stopBtn);
  // Compact (Assistant): the rows of buttons are not shown; the menu bar and toolbar outside use them instead.
  const el = h('div', { class: compact ? 'agent-pane agent-compact' : 'agent-pane', hidden: !compact },
    h('div', { class: 'agent-bar', hidden: compact }, pick, starBtn, pinBtn, connectBtn, disconnectBtn, keyBtn, idleLabel, toolsLabel),
    h('div', { class: 'agent-bar', hidden: compact }, recent, newBtn, openBtn, saveBtn, deleteBtn),
    h('div', { class: 'agent-bar', hidden: compact }, sumBtn, rewriteBtn, askFileBtn),
    note, progress, list, said, form);

  const agentName = (agent: AgentId | null): string =>
    agent === 'claude' ? (claude?.models.find(m => m.id === claude?.model)?.name ?? 'Claude')
      : agent === 'openrouter' ? (openrouter?.modelName || 'OpenRouter')
        : agent === 'localrunner' ? runnerName(runner)
        : agent ? modelName(deviceModel(agent) ?? '') : '';
  /** A pinned agent's name; a runner that is not set up here is still "the Local runner". */
  const pinnedName = (agent: string): string => (agent === 'localrunner' && !runner?.set ? 'Local runner' : agentName(agentId(agent)) || agent);
  /** The agent behind an id (aichat/agentkinds.ts), made for each question. */
  const agentFor = (id: AgentId): Agent => (isCloud(id)
    ? new ServiceAgent(id, id === 'claude' ? api : id === 'openrouter' ? orApi : lrApi)
    : new OnDeviceAgent(id, ai));
  /** A service can be connected: its key is saved (and for OpenRouter, a model chosen); the Local runner: set up by the owner. */
  const cloudReady = (agent: CloudAgent): boolean => (agent === 'claude' ? !!claude?.hasKey : agent === 'localrunner' ? !!runner?.set : !!(openrouter?.hasKey && openrouter.model));

  /** "What happened?": a button that opens the small box explaining the last stop. */
  const helpButton = (): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: 'agent-help', title: 'Why the AI stopped, and what to do' }, 'What happened? ', h('span', { class: 'agent-help-mark', 'aria-hidden': 'true' }, '!'));
    on(b, 'click', () => void openHelp(), signal);
    return b;
  };

  /** The line under the controls: words, and "What happened?" when there is a stop to explain. */
  function setNote(text: string, help = false): void {
    noteText.textContent = text;
    note.querySelector('.agent-help')?.remove();
    note.querySelector('.agent-start-help')?.remove();
    if (help) note.append(' ', helpButton());
    note.hidden = !text && !help;
  }

  // ---- Drawing ----
  const lastIndex = (role: AgentTurn['role']): number => {
    const turns = live.thread.turns;
    for (let i = turns.length - 1; i >= 0; i--) if (turns[i].role === role) return i;
    return -1;
  };

  /** Copy on every answer; Regenerate on the last answer; Edit on the last question. Only while nothing is being written. */
  function actionsFor(t: AgentTurn): HTMLElement | null {
    const turns = live.thread.turns;
    const i = turns.indexOf(t);
    if (i < 0) return null;
    const idle = !busy() && !live.busy;
    const acts: HTMLElement[] = [];
    if (t.role === 'assistant') {
      const copy = h('button', { type: 'button', class: 'chat-act', title: 'Copy this answer' }, 'Copy');
      on(copy, 'click', () => void navigator.clipboard.writeText(t.text).then(
        () => shell.toast('Answer copied.'),
        () => shell.toast('The browser did not allow copying. Select the answer and press Ctrl+C.'),
      ), signal);
      acts.push(copy);
      if (i === turns.length - 1 && idle && turns[i - 1]?.role === 'user') {
        const again = h('button', { type: 'button', class: 'chat-act', title: 'Ask the same question again for a new answer (this one is replaced)', disabled: !canSend() }, 'Regenerate');
        on(again, 'click', () => void regenerate(), signal);
        acts.push(again);
      }
    } else if (i === lastIndex('user') && idle) {
      const edit = h('button', { type: 'button', class: 'chat-act', title: 'Put this question back in the box to change it (its answer is taken away)' }, 'Edit');
      on(edit, 'click', () => void editLast(), signal);
      acts.push(edit);
    }
    return acts.length ? h('div', { class: 'chat-acts' }, ...acts) : null;
  }

  /** What was changed for an answer with no card to press (Auto-approve). */
  const doneList = (lines: string[] | undefined): HTMLElement | null => (lines?.length
    ? h('ul', { class: 'tool-steps tool-done', 'aria-label': 'Done without asking' }, ...lines.map(l => h('li', {}, `Done without asking: ${l}`)))
    : null);

  function renderTurn(t: AgentTurn, writing = false): { li: HTMLElement; text: HTMLElement; status: HTMLElement | null } {
    const name = t.role === 'user' ? 'You' : t.by ?? 'AI';
    const text = h('div', { class: 'chat-text' });
    // An answer's Markdown is shown formatted (markdown.ts); what the person typed stays as typed.
    if (t.role === 'assistant' && t.text) text.replaceChildren(...markdownNodes(t.text));
    else text.textContent = live.labels.get(t) ?? (t.text || (writing ? '…' : ''));
    const foot = writing ? null : live.feet.get(t);
    const status = writing ? h('p', { class: 'agent-foot', 'data-writing': '', title: PIECE_HINT }) : foot ? h('p', { class: 'agent-foot', title: PIECE_HINT }, foot) : null;
    // A time edited by hand into one that does not exist is read as 0 (agents.ts): no time is shown for it.
    const when = new Date(t.at);
    const time = t.at > 0 && Number.isFinite(when.getTime())
      ? h('time', { datetime: when.toISOString() }, when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
      : null;
    const li = h('li', { class: 'chat-msg' + (t.role === 'user' ? ' mine' : ' agent') },
      h('span', { class: `chat-av ${t.role === 'user' ? 'chat-av-0' : 'chat-av-5'}`, 'aria-hidden': 'true' }, t.role === 'user' ? 'Y' : name[0].toUpperCase()),
      h('div', { class: 'chat-msg-body' },
        h('div', { class: 'chat-who' }, name, time),
        text, writing ? null : doneList(t.done), status, writing ? null : actionsFor(t)));
    return { li, text, status: writing ? status : null };
  }

  /** The answer being written (here or in another view), updated as it comes without drawing the thread again. */
  let pendingText: HTMLElement | null = null;
  let pendingStatus: HTMLElement | null = null;
  let pendingSteps: HTMLElement | null = null;
  /** A tool run's step lines (only while it runs); none for a plain answer. */
  function paintSteps(): void {
    if (!pendingSteps) return;
    const steps = live.pending?.steps ?? [];
    pendingSteps.hidden = !steps.length;
    if (pendingSteps.childElementCount !== steps.length) pendingSteps.replaceChildren(...steps.map(s => h('li', {}, s)));
  }
  function renderThread(): void {
    const thread = live.thread;
    list.replaceChildren(...thread.turns.map(t => renderTurn(t).li));
    pendingText = null;
    pendingStatus = null;
    pendingSteps = null;
    if (live.pending) {
      const p = renderTurn({ role: 'assistant', by: live.pending.by, text: live.pending.text, at: live.pending.started }, true);
      pendingText = p.text;
      pendingStatus = p.status;
      pendingSteps = h('ul', { class: 'tool-steps', 'aria-label': 'Tool steps' });
      p.text.before(pendingSteps);
      paintSteps();
      if (pendingStatus) pendingStatus.textContent = writingWords(live.pending);
      list.append(p.li);
      if (toolCardEl) list.append(toolCardEl);
    } else if (!thread.turns.length) list.append(h('li', { class: 'chat-empty' }, connected
      ? `Ask ${agentName(connected)} something. This thread is kept in Documents › AI chats as you go.`
      : compact ? 'Type a question below and press Enter. Chats are kept in Documents › AI chats, so closing or reloading loses nothing.'
        : 'Choose an agent above and press Connect. Threads are kept in Documents › AI chats, so closing or reloading loses nothing.'));
    // Why the last question got no answer stays under the thread, in every view, until the next question is sent.
    // (Said aloud once, when it happened: not drawn as an alert, which would be read again at every redraw.)
    const failed = !live.pending && live.lastError?.thread === thread ? live.lastError : null;
    if (failed) {
      const help = failed.help && trouble;
      list.append(h('li', { class: 'chat-empty agent-error' }, failed.words, help ? ' ' : false, help ? helpButton() : false));
    }
    list.scrollTop = list.scrollHeight;
  }

  function renderPending(): void {
    if (!live.pending || !pendingText) return renderThread();
    if (live.pending.text) pendingText.replaceChildren(...markdownNodes(live.pending.text));
    else pendingText.textContent = live.pending.steps?.length ? '' : '…';
    paintSteps();
    if (pendingStatus) pendingStatus.textContent = writingWords(live.pending);
    list.scrollTop = list.scrollHeight;
  }

  /** The built-in AI was stopped for being idle, and can start again by itself when a message is sent. */
  function resumable(): boolean {
    const last = OnDevice.lastModel();
    const why = OnDevice.lastStop();
    return !connected && !OnDevice.running() && (why === 'idle' || why === 'locked') && !!last
      && [...pick.options].some(o => o.value === deviceAgent(last.id) && !o.disabled);
  }
  /** Compact: a model is chosen that the next question can start (no Connect step there). */
  const startable = (): boolean => compact && !!pick.value && !pick.selectedOptions[0]?.disabled && (!isCloud(pick.value) || cloudReady(pick.value));
  const canSend = (): boolean => !busy() && !live.busy && (!!connected || resumable() || startable());

  function paintStar(): void {
    const id = deviceModel(pick.value);
    const isFav = !!id && prefs.favourites.includes(id);
    starBtn.hidden = !id;
    starBtn.textContent = isFav ? '★' : '☆';
    starBtn.setAttribute('aria-pressed', String(isFav));
    starBtn.title = isFav ? 'A favourite: listed first. Press to take it off your favourites.' : 'Make it a favourite: favourites are listed first, and the first is chosen when Chat opens.';
  }

  function paintPin(): void {
    const isPinned = !!pick.value && prefs.pinned === pick.value;
    pinBtn.hidden = !pick.value;
    pinBtn.textContent = isPinned ? 'Pinned' : 'Pin';
    pinBtn.setAttribute('aria-pressed', String(isPinned));
    pinBtn.title = isPinned
      ? 'Pinned: chosen first when the Assistant opens, on every computer you use. Press to unpin it.'
      : 'Pin this one: it is chosen first when the Assistant opens, on every computer you use. A computer that cannot run it uses another for now, and the pin stays.';
  }

  function renderControls(): void {
    const chosen = pick.value;
    const isConnected = !!chosen && chosen === connected;
    const waiting = elsewhere();
    const again = resumable();
    connectBtn.textContent = isConnected ? 'Connected' : 'Connect';
    connectBtn.disabled = busy() || isConnected || !chosen || (isCloud(chosen) && !cloudReady(chosen));
    disconnectBtn.hidden = !connected;
    disconnectBtn.disabled = busy() || live.busy;
    keyBtn.hidden = !api;
    starBtn.disabled = busy();
    pinBtn.disabled = busy();
    paintPin();
    idleLabel.hidden = !models.length;
    sendBtn.disabled = !canSend();
    box.disabled = !connected && !again && !startable();
    box.placeholder = again ? `Ask ${modelName(OnDevice.lastModel()?.id ?? '')}: it starts again by itself.`
      : !connected && startable() ? `Ask ${agentName(agentId(pick.value))}: it starts when you send. Enter sends.`
      : !connected ? (compact ? 'Choose a model in the list above, then ask.' : 'Connect an agent, then ask.')
        : waiting ? 'The AI is answering in another window; ask when it has finished.'
          : `Ask ${agentName(connected)}. Enter sends; Shift+Enter starts a new line.`;
    stopBtn.hidden = !busy();
    sumBtn.disabled = rewriteBtn.disabled = askFileBtn.disabled = !canSend();
    saveBtn.disabled = deleteBtn.disabled = busy() || live.busy || !live.file;
    newBtn.disabled = openBtn.disabled = busy() || live.busy;
    recent.disabled = busy() || live.busy;
    paintStar();
    opts.changed?.();
  }

  /** The list as it was last drawn, so reading again does not redraw (and close) an open list that has not changed. */
  let listed = '';
  let filled: Promise<void> = Promise.resolve();

  /** Reads the models, keys and runner again. `keepPicked`: the choice in the list stays, though another AI is connected. */
  function fillAgents(keepPicked = false): Promise<void> {
    // One read at a time, so a slower, older one never lands on top of a newer.
    return (filled = filled.catch(() => {}).then(() => readAgents(keepPicked)));
  }
  async function readAgents(keepPicked: boolean): Promise<void> {
    // Saved on this TOMLIN OS, or fetched from Hugging Face when started (assistant/models.ts).
    const modelList = await listModels(shell.account ? new ServiceApi(shell.account.api.base, 'models') : null);
    models = await withMyModels(modelList.models, shell.fs);
    // The server answered with a fault (not "no such service"): say so, rather than an empty list with no reason.
    if (modelList.problem) setNote(`The built-in models could not be listed just now (${modelList.problem}). Try again in a moment.`);
    prefs = await readPrefs(shell.fs);
    idleBox.checked = prefs.idleDisconnect;
    toolsBox.checked = !prefs.toolsOff;
    OnDevice.idleAfter(prefs.idleDisconnect ? IDLE_MINUTES : null);
    // Kept apart until everything is read, so a question sent meanwhile still finds the settings it had.
    // A read that fails keeps what was last read.
    let claudeRead = claude;
    let openrouterRead = openrouter;
    // The Local runner's settings are read beside the keys; when it is set, the model it has loaded now is asked for
    // too (a few seconds at most, so a runner switched off never holds the list up).
    const readRunner = async (): Promise<LocalRunnerSettings | null> => {
      if (!lrApi) return null;
      try {
        const s = await lrApi.call<LocalRunnerSettings>('settings');
        if (s.set) {
          try {
            // Also notes whether it reads pictures, for view_image (runner.ts runnerSeesPictures).
            s.model = (await readRunnerModel(lrApi)).model || s.model;
          } catch {
            // Not answering just now: the name last seen stays.
          }
        }
        return s;
      } catch {
        return null;
      }
    };
    const runnerRead = readRunner();
    if (api) {
      try {
        claudeRead = await api.call<ClaudeSettings>('settings');
      } catch {
        // Not read just now.
      }
    }
    if (orApi) {
      try {
        openrouterRead = await orApi.call<OpenRouterSettings>('settings');
      } catch {
        // Not read just now.
      }
    }
    const runnerGot = await runnerRead;
    // Read before the list is filled, so the list and its choice change together.
    const device = await checkDevice().catch(() => null);
    claude = claudeRead;
    openrouter = openrouterRead;
    runner = runnerGot ?? runner;
    for (const m of claude?.models ?? []) cloudNames.add(m.name);
    if (openrouter?.modelName) cloudNames.add(openrouter.modelName);
    const was = pick.value;
    // The one connected or running stays in the list even when hidden.
    const deviceNow = deviceModel(connected) ?? OnDevice.running()?.id ?? deviceModel(was);
    const shownModels = orderModels(models, prefs, deviceNow);
    const options = [
      ...shownModels.map(m => h('option', { value: deviceAgent(m.id), title: `${modelName(m.id)}, on this device, ${formatSize(m.bytes)}${m.mine ? ', one you added' : m.saved ? '' : ', downloaded from Hugging Face the first time'}` }, `${prefs.favourites.includes(m.id) ? '★ ' : ''}${modelName(m.id)} (this device, ${formatSize(m.bytes)})`)),
      claude?.hasKey
        ? h('option', { value: 'claude' }, `${agentName('claude')} (your API key)`)
        : h('option', { value: 'claude', disabled: true }, api ? 'Claude: add your key first (AI keys...)' : 'Claude: needs the TOMLIN OS server'),
      openrouter?.hasKey && openrouter.model
        ? h('option', { value: 'openrouter' }, `${agentName('openrouter')} (OpenRouter, your key)`)
        : h('option', { value: 'openrouter', disabled: true }, orApi ? 'OpenRouter: add your key and a model first (AI keys...)' : 'OpenRouter: needs the TOMLIN OS server'),
      runner?.set
        ? h('option', { value: 'localrunner', title: `${runner.model}, on this PC or your home network` }, runnerName(runner))
        : h('option', { value: 'localrunner', disabled: true }, !lrApi ? 'Local runner: needs the TOMLIN OS server' : runner?.owner ? 'Local runner: add its address first (AI keys...)' : 'Local runner: the owner sets it up in Settings › AI')];
    if (!models.length && !claude?.hasKey && !openrouter?.hasKey && !runner?.set) options.unshift(h('option', { value: '', disabled: true }, 'No agent available yet'));
    const list = JSON.stringify(options.map(o => [o.value, o.textContent, o.disabled]));
    if (list === listed) return;
    listed = list;
    pick.replaceChildren(...options);
    const wanted = keepPicked && was ? [was, connected] : [connected ?? was];
    const keep = wanted.map(v => [...pick.options].find(o => o.value === v && !o.disabled)).find(o => !!o);
    // Nothing chosen yet: the first favourite, else the default built-in model (Qwen 3.5 4B on every computer, the 0.8B
    // first on a phone: prefs.ts defaultDevice), else the first in the list.
    // The pinned agent first, on any device; one this device cannot run is passed over for now (the pin is kept).
    const pinnedOpt = prefs.pinned ? [...pick.options].find(o => o.value === prefs.pinned && !o.disabled) : undefined;
    const favourite = pinnedOpt ?? [...pick.options].find(o => o.value === deviceAgent(String(prefs.favourites.find(id => models.some(m => m.id === id)))) && !o.disabled);
    const usable = [...pick.options].filter(o => !o.disabled).map(o => deviceModel(o.value)).filter((id): id is string => !!id);
    const preferred = keep || favourite ? null : defaultDevice(usable, device, OLD_CHIP_MAX_INPUT);
    pick.value = keep ? keep.value : (favourite?.value ?? (preferred ? deviceAgent(preferred) : null) ?? [...pick.options].find(o => !o.disabled)?.value ?? '');
    if (!keep && prefs.pinned && !pinnedOpt && pick.value) {
      setNote(`Your pinned ${pinnedName(prefs.pinned)} cannot be used on this computer just now, so ${pinnedName(pick.value)} is chosen for this visit. Your pin is kept.`);
    }
  }

  /** The settings changed, or the list is about to be used: read again, and drop a service that is no longer set up. */
  async function readAgain(): Promise<void> {
    await fillAgents(true);
    if (!busy() && connected && isCloud(connected) && !cloudReady(connected)) {
      setNote(`${agentName(connected)} is no longer set up, so it is disconnected.`);
      connected = null;
    }
    joinRunning();
    if (!live.thread.turns.length && !live.pending) renderThread();
    renderControls();
  }

  async function fillRecent(): Promise<void> {
    const threads = (await listThreads(shell.fs)).slice(0, 30);
    const file = live.file;
    recent.replaceChildren(
      h('option', { value: '' }, threads.length ? `Recent threads (${threads.length})` : 'No kept threads yet'),
      ...threads.map(t => h('option', { value: t.name }, threadLabel(t.name))));
    recent.value = file && threads.some(t => t.name === file) ? file : '';
  }

  /** Reads the person's choices fresh (Settings may have changed them), changes one, and keeps them. */
  async function changePrefs(change: (p: AiPrefs) => AiPrefs): Promise<boolean> {
    try {
      prefs = await changePrefsFile(shell.fs, change);
      return true;
    } catch (error) {
      await shell.report('Could not keep your AI choices', error);
      return false;
    }
  }

  // ---- Connecting ----
  const stoppedWords = (why: StopReason | null) =>
    why === 'disconnect' ? 'Disconnected: the built-in AI stopped and its graphics memory is free. Press Connect to start it again.'
      : why === 'lost' ? 'Disconnected: the AI stopped part-way.'
        : why === 'locked' ? 'The screen locked, so the built-in AI was stopped to free the CPU and GPU. Your next message starts it again by itself.'
        : why === 'idle' ? `Disconnected after ${IDLE_MINUTES} minutes without a question, to free graphics memory. Your next message starts it again by itself.`
          : 'The built-in AI stopped. Press Connect to start it again.';
  /** The note for a paid service once connected: what it costs, with the month's spending as last heard. */
  const paidWords = (service: CloudAgent): string => service === 'localrunner'
    ? `Connected: ${agentName('localrunner')}. What you send goes to the runner on this PC or your home network, not to the internet, and it is free.`
    : service === 'claude'
    ? `Connected: ${agentName('claude')}, with your API key. What you send goes to Anthropic and is paid by your account (${money(claude!.spent)} of your ${money(claude!.cap)} limit used this month). With Use tools on, what it reads from your files goes there too.`
    : `Connected: ${agentName('openrouter')}, with your OpenRouter key. What you send goes to OpenRouter and the model's maker, paid from your credit (${money(openrouter!.spent)} of your ${money(openrouter!.cap)} limit used this month). With Use tools on, what it reads from your files goes there too.`;
  const connectedWords = (id: string, already: boolean) =>
    `${already ? 'Already connected' : 'Connected'}: ${modelName(id)}, on this device. Nothing you type leaves it. It is small and can be wrong.`;

  /**
   * The built-in model running on this desktop (started here or in another view) is joined: nothing starts again.
   * Not when Claude was chosen here, and not while this tab is busy.
   */
  function joinRunning(): void {
    const running = OnDevice.running();
    if (isDevice(connected) && (!running || connected !== deviceAgent(running.id))) {
      const was = connected;
      connected = null;
      if (!running) {
        const why = OnDevice.lastStop();
        if (why === 'lost' && !trouble) trouble = { kind: 'lost', words: '', question: null, agent: was };
        setNote(stoppedWords(why), why === 'lost');
      }
    }
    if (!running || busy() || connected) return;
    const value = deviceAgent(running.id);
    if (![...pick.options].some(o => o.value === value && !o.disabled)) return;
    connected = value;
    pick.value = value;
    setNote(connectedWords(running.id, true));
  }

  async function connect(): Promise<void> {
    const chosen = pick.value;
    if (!chosen || busy()) return;
    if (isCloud(chosen)) {
      if (!cloudReady(chosen)) return;
      connected = chosen;
      setNote(paidWords(chosen));
      renderControls();
      renderThread();
      box.focus();
      return;
    }
    const model = models.find(m => deviceAgent(m.id) === chosen);
    if (!model) return;
    const already = ai.ready && ai.model?.id === model.id;
    if (!already) {
      const device = await checkDevice();
      if (!device.webgpu) {
        setNote(device.advice);
        return;
      }
      state = { k: 'starting' };
      renderControls();
      progress.hidden = false;
      setNote(`Starting ${modelName(model.id)}...`);
      try {
        // Another model running on this desktop is replaced, for every view too.
        await ai.load(model, (fraction, text) => {
          progress.value = fraction;
          setNote(text.replace(/\[[^\]]*\]\s*/g, '').slice(0, 160));
        });
      } catch (error) {
        const words = error instanceof Error ? error.message : 'unknown error';
        const fromServer = model.saved !== false;
        const detail = fromServer && isDownloadProblem(words) ? await probeSavedModel(model) : '';
        trouble = { kind: 'start', words: startProblem(words, 'Connect', fromServer, detail), question: null, agent: deviceAgent(model.id) };
        setNote(`${modelName(model.id)} could not start.`, true);
      } finally {
        state = { k: 'idle' };
        progress.hidden = true;
      }
    }
    if (ai.ready && ai.model?.id === model.id) {
      connected = deviceAgent(model.id);
      trouble = null;
      rememberModel(model.id);
      setNote(connectedWords(model.id, already));
    }
    renderControls();
    renderThread();
    box.focus();
  }

  /** After "Disconnect when idle": the same model starts again by itself, then the message goes. */
  async function resume(): Promise<boolean> {
    const last = OnDevice.lastModel();
    if (!resumable() || !last) return false;
    pick.value = deviceAgent(last.id);
    await connect();
    return connected === deviceAgent(last.id);
  }

  // ---- Keeping ----
  /** Keeps `thread` in its file; the first time it takes a name, an earlier "Send them too" for that name is dropped. */
  async function keepFile(thread: AgentThread): Promise<void> {
    const had = live.fileOf(thread);
    const name = await live.keep(shell.fs, thread);
    if (!had) forgetEarlier(name);
  }

  async function keep(thread = live.thread): Promise<void> {
    if (!thread.turns.length && !live.fileOf(thread)) return;
    try {
      // An answer that finished behind a locked screen is written once it is unlocked.
      await whenUnlocked(shell, signal);
      if (thread.turns.length) await keepFile(thread);
      else {
        // Its only question was taken back: the file already written for it goes to the Recycle Bin, so the question
        // does not come back when the page is opened again.
        const gone = await live.letGo(thread, name => shell.actions.deleteToBin([joinPath(AGENT_FOLDER, name)]));
        if (!gone) return;
        forgetEarlier(gone);
      }
      await fillRecent();
    } catch (error) {
      setNote(`This thread could not be kept in ${AGENT_FOLDER}: ${errorWords(error, 'unknown error')}. Save as... still works.`);
    }
    renderControls();
  }

  // ---- Talking ----
  /**
   * An answer written on this device. The kept file names only who answered, so anything not a known Claude or
   * OpenRouter name counts as on this device (asking once too often is better than sending it unasked).
   */
  const onDevice = (t: AgentTurn): boolean => {
    if (t.role !== 'assistant') return false;
    return !cloudNames.has(t.by ?? '');
  };

  /** The turns without the answers written on this device, and without the questions those answered. */
  const withoutDevice = (turns: AgentTurn[]): AgentTurn[] => {
    const out: AgentTurn[] = [];
    for (const t of turns) {
      if (!onDevice(t)) out.push(t);
      else while (out.length && out[out.length - 1].role === 'user') out.pop();
    }
    return out;
  };

  /**
   * Before a thread holding answers written on this device first goes to Claude or OpenRouter: whether those go too.
   * Null when the person closed the question without choosing (nothing is sent).
   */
  async function earlierChoice(thread: AgentThread, agent: CloudAgent): Promise<'all' | 'only' | null> {
    if (!thread.turns.some(onDevice)) return 'all';
    const file = live.thread === thread ? live.file : null;
    const key = file ? `${agent}/${file}` : '';
    const kept = earlierSent.get(thread)?.get(agent) ?? (key ? earlierSentByFile.get(key) : undefined);
    if (kept) return kept;
    const service = serviceName(agent);
    const choice = await shell.dialogs.ask<'all' | 'only' | null>({
      title: 'Earlier messages',
      text: `This chat has earlier messages answered on this device. Send them to ${service} too?`,
      buttons: [{ label: 'Send them too', value: 'all' }, { label: "Leave this device's answers out", value: 'only', primary: true }],
      cancel: null,
    });
    if (!choice || signal.aborted) return null;
    const map = earlierSent.get(thread) ?? new Map<CloudAgent, 'all' | 'only'>();
    map.set(agent, choice);
    earlierSent.set(thread, map);
    if (key) earlierSentByFile.set(key, choice);
    return choice;
  }

  // With nothing connected, what the built-in AI takes (the next message starts it again).
  const limit = () => agentFor(isCloud(connected) ? connected : deviceAgent('')).maxInput();

  /**
   * `shown` is what the thread shows for a quick job ("Summarise: ..."), when it differs from what the AI is sent.
   * `again`: the last question is already in the thread (Regenerate); its earlier answer, if any, stays in the thread
   * and its file until a new one has fully arrived, and stays for good when the new one fails or is stopped.
   * `short`: only this question, cut to half of what the device takes, with a short answer asked for (after the
   * graphics chip stopped).
   */
  /** The built-in models this pane's list offers (ids). */
  const offeredModels = (): string[] => [...pick.options].filter(o => !o.disabled).map(o => deviceModel(o.value)).filter((id): id is string => !!id);

  /**
   * Help › Ask... with Qwen 3.5 0.8B chosen: it is too small for help, so the question is not answered with it.
   * "Start help with" and the help models offered here; pressing one starts it and sends the question still in the box.
   */
  function offerHelpModels(ids: string[], small: string): void {
    if (!ids.length) {
      setNote(`${modelName(small)} is too small to answer help questions well, and neither Gemma 2 2B nor Qwen 3.5 4B is offered here. Choose another AI in the list.`);
      return;
    }
    setNote(`${modelName(small)} is too small to answer help questions well. Start help with:`);
    const row = h('span', { class: 'agent-start-help' }, ...ids.map(id => {
      const b = h('button', { type: 'button', class: 'chat-code' }, modelName(id));
      on(b, 'click', () => void startHelp(id), signal);
      return b;
    }));
    note.append(' ', row);
  }
  async function startHelp(id: string): Promise<void> {
    if (busy() || live.busy) return;
    pick.value = deviceAgent(id);
    pick.dispatchEvent(new Event('change'));
    await connect();
    if (connected === deviceAgent(id) && box.value.trim()) await send(box.value, undefined, 'new', true);
  }

  /** The help passages a plain question to a built-in model is sent with ('' when it is not a help question, or none match). */
  async function helpFor(question: string): Promise<string> {
    const from = opts.openedFrom?.() ?? null;
    const help = await loadHelp();
    if (!help || !asksForHelp(question, help, from)) return '';
    const room = Math.min(DEVICE_HELP_LETTERS, Math.floor((await checkDevice()).maxInput / 4));
    if (room < 400) return '';
    const title = from ? shell.apps().find(a => a.id === from)?.title ?? null : null;
    return helpPrompt(help.find(question, { app: from, letters: room }), title);
  }

  /** `fromBox`: what is sent was typed in the box, so the box is emptied; a draft left there otherwise stays. */
  async function send(text: string, shown = text, mode: SendMode = 'new', fromBox = false): Promise<void> {
    if (state.k !== 'idle' || live.busy || !text.trim()) return;
    // The Help model rule: a question typed after Help › Ask... is not answered by a built-in model too small for it.
    if (opts.openedFrom?.() && mode === 'new' && shown === text) {
      const target = connected ?? (resumable() ? deviceAgent(OnDevice.lastModel()!.id) : pick.value);
      const small = deviceModel(target);
      const instead = startHelpWith(small, offeredModels(), await checkDevice().catch(() => null));
      if (instead && small) {
        offerHelpModels(instead, small);
        return;
      }
    }
    if (!connected && !(await resume())) {
      // Compact: the chosen model starts now, then the question goes.
      if (!startable()) return;
      await connect();
      if (!connected || state.k !== 'idle' || live.busy) return;
    }
    const agent = connected!;
    const device = isDevice(agent);
    // The screen locked while the model was starting: with "Free the CPU and GPU" the question is not asked of it.
    if ((device || isHome(agent)) && shell.lock.locks && lockFrees()) {
      if (device) await OnDevice.freeForLock();
      return;
    }
    const by = agentName(agent);
    const thread = live.thread;
    // Answers written on this device go to Claude or OpenRouter only when the person says so (asked once a thread).
    let leaveOut = false;
    if (isCloud(agent) && !isHome(agent) && mode !== 'short') {
      state = { k: 'asking' };
      const choice = await earlierChoice(thread, agent).finally(() => {
        if (state.k === 'asking') state = { k: 'idle' };
      });
      if (!choice || busy() || live.busy || connected !== agent || live.thread !== thread) return;
      leaveOut = choice === 'only';
    }
    // With tools on, the Local runner and the built-in models answer through a tool run (not for "a shorter version").
    // On an older graphics chip only a few sentences run at once, and the tools' instructions alone are longer: the
    // built-in AI answers there without tools.
    let toolKind = toolsBox.checked && mode !== 'short' ? toolsFor(agent) : null;
    if (toolKind === 'device' && (await checkDevice()).maxInput <= OLD_CHIP_MAX_INPUT) toolKind = null;
    const plain = agentFor(agent);
    /** Changes made with no card (Auto-approve), for the record under the answer. */
    const done: string[] = [];
    let unasked = false;
    const order = toolOrder.get(thread) ?? [];
    toolOrder.set(thread, order);
    const talker: Agent = toolKind ? new ToolAgent(agent, toolKind, {
      order,
      api: agent === 'claude' ? api : agent === 'openrouter' ? orApi : agent === 'localrunner' ? lrApi : null,
      ai, plain, host: toolHost(shell, app, () => opts.openedFrom?.() ?? null), unlocked: s => whenUnlocked(shell, s),
      view: {
        step: n => {
          let line = noteLine(n);
          if (unasked && n.line && (n.kind === 'change' || n.kind === 'failed')) {
            const said = `${n.line.what} in ${n.line.where}${n.kind === 'failed' ? ' (it did not work)' : ''}`.replace(/\s+/g, ' ');
            done.push(said);
            line = `Done without asking: ${said}`;
          }
          if (live.pending !== pending) return;
          pending.steps = [...(pending.steps ?? []), line];
          live.tell('pending');
        },
        card: async (lines, cardSignal) => {
          // Read at each card, so turning it off counts at once. The setting is only ever changed in Settings › AI.
          unasked = await autoApproves(shell.fs);
          if (cardSignal.aborted) throw new DOMException('Stopped', 'AbortError');
          if (unasked) return true;
          return toolCard(lines, cardSignal, card => {
            toolCardEl = card;
            if (card) {
              job.update('Waiting for you to allow or refuse a change');
              list.append(card);
              list.scrollTop = list.scrollHeight;
            } else list.querySelector('.tool-card')?.remove();
          }, by);
        },
      },
    }) : plain;
    const answering: Extract<PaneState, { k: 'answering' }> = { k: 'answering', agent: talker, stopAsked: false };
    state = answering;
    live.busy = true;
    trouble = null;
    live.lastError = null;
    // Named as the thread shows the question: a quick job is "Summarise “notes.txt”", not the words the AI is sent.
    if (!thread.turns.length) thread.title = titleFrom(shown);
    const last = thread.turns[thread.turns.length - 1];
    const earlier = mode === 'again' && last?.role === 'assistant' && thread.turns[thread.turns.length - 2]?.role === 'user' ? last : null;
    let question = earlier ? thread.turns[thread.turns.length - 2] : last;
    /** What the box held when it was emptied for this question (null when it was left alone). */
    let boxWas: string | null = null;
    if (!earlier && (mode !== 'again' || question?.role !== 'user')) {
      question = { role: 'user', text, at: Date.now() };
      if (shown !== text) live.labels.set(question, shown);
      thread.turns.push(question);
      if (fromBox) {
        boxWas = box.value;
        box.value = '';
      }
    }
    announce(`${by} is answering.`);
    // A built-in model answering without tools is sent the help passages that match a help question (with tools on,
    // it asks for them with search_help).
    const helpWords = !toolKind && device && mode !== 'short' && shown === text ? await helpFor(text).catch(() => '') : '';
    const pending: Pending = { by, text: '', started: Date.now(), first: null, pieces: 0, device };
    live.pending = pending;
    live.tell('thread');
    // The line under the answer counts the seconds even while nothing has come yet.
    const ticker = setInterval(() => live.pending === pending && live.tell('pending'), 1000);
    // A Regenerate changes nothing yet, so the kept file is left as it is.
    if (!earlier) await keep(thread);
    const said = earlier ? thread.turns.slice(0, -1) : thread.turns;
    let turns: AgentTurns = (leaveOut ? withoutDevice(said) : said).map(t => ({ role: t.role, content: t.text }));
    if (mode === 'short') turns = [{ role: 'user', content: `${fitText(text, Math.max(200, Math.floor((await limit()) / 2))).text}\n\nAnswer in two or three short sentences.` }];
    // The answer on screen is drawn again at most every 80 ms, not for every piece: a long answer in hundreds of pieces
    // drew its whole text each time and held the page for seconds.
    let drawSoon = 0;
    const show = (t: string) => {
      if (live.thread !== thread) return;
      pending.pieces++;
      if (pending.first === null && t) pending.first = Date.now();
      pending.text = t;
      live.pending = pending;
      job.update(`${t.length.toLocaleString()} characters so far`);
      if (drawSoon) return;
      drawSoon = window.setTimeout(() => {
        drawSoon = 0;
        if (live.pending === pending) live.tell('pending');
      }, 80);
    };
    // Listed in the Task Manager while it is written (ended in the finally below), with the same Stop as the button here.
    const job = shell.jobs.start(`AI answer from ${by}`, {
      detail: 'Waiting for the first words',
      stop: () => {
        answering.stopAsked = true;
        talker.stop();
      },
    });
    let answer = '';
    let used: string[] = [];
    let perSecond = 0;
    let failed: string | null = null;
    let lost = false;
    let stopped = false;
    try {
      const r = await talker.ask(turns, show, { short: mode === 'short', soFar: () => live.pending?.text ?? '', system: helpWords || undefined });
      answer = r.text;
      used = r.used ?? [];
      perSecond = r.perSecond;
      if (r.stopped) stopped = true;
      // The month's spending after this answer: the note still showing the connected words follows it, so it does not
      // say $0.00 after a paid answer.
      const service = agent === 'claude' ? claude : agent === 'openrouter' ? openrouter : null;
      if (isCloud(agent) && service && typeof r.done?.spent === 'number') {
        const shown = noteText.textContent === paidWords(agent);
        service.spent = r.done.spent;
        if (typeof r.done.cap === 'number') service.cap = r.done.cap;
        if (shown && connected === agent) setNote(paidWords(agent));
      }
      if (r.error) failed = r.error;
      else if (r.note) setNote(r.note);
    } catch (error) {
      const words = error instanceof Error ? error.message : String(error);
      // Stop pressed (here, in the Task Manager, or the window closed) and the run ended with "stopped": not a fault.
      if (answering.stopAsked && (error as Error | null)?.name === 'AbortError') stopped = true;
      // The chip lost part-way through shows up in other words too (a buffer that can no longer be read back, a model
      // the engine says is no longer loaded): any of them means the on-device AI is gone and must be connected again.
      else if (/disposed|device.*(lost|destroyed)|DEVICE_HUNG/i.test(words)
        || (device && /mapAsync|GPUBuffer|GPUDevice|Instance dropped|Model not loaded|MLCEngine\.reload/i.test(words))) {
        lost = true;
        await ai.lost();
        connected = null;
        failed = 'Disconnected: the AI stopped part-way through this answer.';
      } else failed = words;
    } finally {
      clearInterval(ticker);
      job.end();
      state = { k: 'idle' };
      live.busy = false;
      live.pending = null;
    }
    if (answering.stopAsked) stopped = true;
    // Stopped by the lock screen: said as that, not as a fault.
    if (lockStopped.has(talker) && !answer.trim()) failed = 'Stopped: the screen locked.';
    // Changes made with no card are kept on the record even when no answer came. Stop pressed before any words came:
    // the question stays in the thread, answered "Stopped." (the person knows why there is no answer).
    const stoppedEarly = stopped && !earlier && !answer.trim() && !lockStopped.has(talker) && !failed;
    if ((done.length || stoppedEarly) && !earlier && !answer.trim()) answer = stopped ? 'Stopped.' : 'No answer came back.';
    if (earlier && (failed || stopped || !answer.trim())) {
      if (done.length) earlier.done = [...(earlier.done ?? []), ...done];
      // A Regenerate that did not finish: the thread and its file stay as they were, the earlier answer included.
      if (!failed && !stopped) failed = 'No answer came back.';
      if (failed) failed = `${failed} The earlier answer is kept.`;
      else setNote('Stopped: the earlier answer is kept.');
      if (device && failed) trouble = { kind: lost ? 'lost' : 'empty', words: failed, question: { text, shown: live.labels.get(question) ?? shown }, agent };
    } else if (answer.trim()) {
      if (earlier) {
        const at = thread.turns.lastIndexOf(earlier);
        if (at >= 0) thread.turns.splice(at, 1);
      }
      const turn: AgentTurn = { role: 'assistant', by, text: answer, at: Date.now(), ...(done.length ? { done } : {}) };
      thread.turns.push(turn);
      live.feet.set(turn, footWords(pending, turn.at, perSecond, stopped) + (used.length ? ` · tools used: ${[...new Set(used)].join(', ')}` : ''));
    } else {
      // An unanswered question is taken back (the next answer then follows the right question) and put back in the box.
      // (Found by itself: a message another tab kept may have been merged in after it.)
      const at = question ? thread.turns.lastIndexOf(question) : -1;
      if (at >= 0) thread.turns.splice(at, 1);
      // What was typed goes back in the box (unless something new was typed there meanwhile); a quick job's words
      // were never in it, and a draft there stays as it is.
      if (boxWas !== null && !box.value.trim()) box.value = boxWas;
      if (!failed) failed = 'No answer came back.';
      if (device && !lockStopped.has(talker)) trouble = { kind: lost ? 'lost' : 'empty', words: failed, question: { text, shown: live.labels.get(question) ?? shown }, agent };
    }
    // Kept on the chat, not only drawn here: a redraw (another view, the Assistant's refresh) still shows it.
    if (failed) live.lastError = { thread, words: failed, help: !!trouble };
    if (!earlier || !thread.turns.includes(earlier) || done.length) await keep(thread);
    live.tell('thread');
    if (failed) {
      announce(failed);
      if (lost) setNote(stoppedWords('lost'), true);
    } else announce(stopped && (earlier || answer === 'Stopped.') ? 'Stopped.' : `${by} ${stopped ? 'was stopped part-way' : 'answered'}: ${answer}`);
    renderControls();
    box.focus();
  }

  /** Regenerate: the same question asked again; the last answer is replaced only once a new one has fully arrived. */
  async function regenerate(): Promise<void> {
    const thread = live.thread;
    const last = thread.turns[thread.turns.length - 1];
    const question = thread.turns[thread.turns.length - 2];
    if (busy() || live.busy || last?.role !== 'assistant' || question?.role !== 'user') return;
    await send(question.text, live.labels.get(question) ?? question.text, 'again');
  }

  /** Edit: the last question goes back in the box, and it and its answer leave the thread (and its file). */
  async function editLast(): Promise<void> {
    const thread = live.thread;
    const i = lastIndex('user');
    if (busy() || live.busy || i < 0) return;
    const question = thread.turns[i];
    thread.turns.splice(i);
    live.tell('thread');
    box.value = question.text;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    // The kept file follows, so the old question does not come back when the thread is opened again (a thread left
    // with no messages has its file moved to the Recycle Bin: keep).
    if (live.file) await keep(thread);
  }

  /** "What happened?": the likely reason in a few lines, and the ways out to choose from. */
  async function openHelp(): Promise<void> {
    const t = trouble ?? { kind: 'lost' as const, words: '', question: null, agent: null };
    const lastDevice = OnDevice.lastModel();
    const agent = isDevice(t.agent) ? t.agent : lastDevice ? deviceAgent(lastDevice.id) : null;
    // Short: the likely reason in a sentence or two; a start's full words stay under "Details".
    const what = t.kind === 'start'
      ? (/did not download/.test(t.words) ? 'A file of the model did not download, even after a few tries. The parts already downloaded are kept, so the next try carries on.'
        // Running in another tab is not a memory problem: said as it is (GPU-P1-5).
        : t.words === IN_ANOTHER_TAB ? 'The built-in AI is running in another TOMLIN OS tab or window of this browser, and only one can run it at a time. Disconnect it there, or close that tab, then press Start again here.'
          : 'This PC may not have enough graphics memory for this model just now.')
      : t.kind === 'empty' ? 'No answer came back from the AI. A small model sometimes writes nothing for an unusual question.'
        : 'The AI stopped part-way through and was disconnected. This PC may be at its limit: Windows stops an older graphics chip when one piece of work runs too long, and a long question, a long chat or a large model makes that more likely.';
    const tips = h('ul', { class: 'dialog-list' },
      h('li', {}, 'Ask something shorter, or start a New thread (the whole chat is read again with every question).'),
      h('li', {}, 'Close other tabs and programs, so the AI has more memory.'),
      h('li', {}, 'If it keeps stopping, refresh this browser page (F5). Your chats are kept.'),
      h('li', {}, 'Choose a smaller model in the list.'));
    const buttons: DialogButton<string>[] = [];
    const offline = !connected || connected !== agent;
    if (agent && offline && pick.querySelector(`option[value="${CSS.escape(agent)}"]:not([disabled])`)) buttons.push({ label: 'Start again', value: 'start', primary: true });
    if (agent && t.question && t.kind !== 'start') buttons.push({ label: 'Try a shorter version', value: 'short', primary: !buttons.length });
    // A file that would not download may be gone from Hugging Face for good: Find AI models searches it for another.
    const notDownloaded = t.kind === 'start' && /did not download/.test(t.words);
    buttons.push({ label: 'Choose another model', value: 'pick' });
    if (notDownloaded) buttons.push({ label: 'Find another model', value: 'find' });
    buttons.push({ label: 'Close', value: 'close' });
    const choice = await shell.dialogs.ask<string>({
      title: t.kind === 'start' ? 'The AI could not start' : t.kind === 'empty' ? 'No answer came back' : 'The AI stopped',
      text: what,
      body: h('div', { class: 'agent-help-body' }, h('p', { class: 'dialog-text' }, 'What can help:'), tips,
        t.kind === 'start' ? h('details', { class: 'agent-help-more' }, h('summary', {}, 'Details'), h('p', { class: 'dialog-detail' }, t.words)) : null),
      buttons,
      cancel: 'close',
    });
    if (signal.aborted) return;
    if (choice === 'pick') {
      pick.focus();
      return;
    }
    if (choice === 'find') {
      void shell.openApp('aimodels');
      return;
    }
    if ((choice === 'start' || choice === 'short') && agent) {
      if (connected !== agent) {
        pick.value = agent;
        await connect();
      }
      if (choice === 'short' && t.question && connected === agent) await send(t.question.text, `${t.question.shown} (shorter version)`, 'short');
    }
  }

  // ---- Controls ----
  on(pick, 'change', () => {
    const chosen = pick.value;
    if (isCloud(chosen) && cloudReady(chosen)) void connect();
    else if (compact && chosen && chosen !== connected) {
      // No Connect step here: one already running is used at once, any other starts with the next question.
      if (ai.ready && `device:${ai.model?.id}` === chosen) void connect();
      else {
        if (!busy()) connected = null;
        setNote(`${modelName(deviceModel(chosen) ?? '')} starts when you send your question (the first time, it is copied into this browser from ${models.find(m => deviceAgent(m.id) === chosen)?.saved === false ? 'Hugging Face' : 'this TOMLIN OS'}).${ai.ready ? ` It replaces ${modelName(ai.model?.id ?? '')}, for the whole desktop.` : ''}`);
      }
    } else if (chosen && chosen !== connected) {
      setNote(ai.ready && `device:${ai.model?.id}` === chosen
        ? 'Already running on this device: press Connect to use it.'
        : `Press Connect to start it (the first time, the model is copied into this browser from ${models.find(m => deviceAgent(m.id) === chosen)?.saved === false ? 'Hugging Face' : 'this TOMLIN OS'}).${ai.ready ? ` It replaces ${modelName(ai.model?.id ?? '')}, for the whole desktop.` : ''}`);
    }
    renderControls();
  }, signal);
  on(pick, 'focus', () => void readAgain(), signal);
  aiSettingsChanged.on(() => void readAgain(), signal);
  on(pinBtn, 'click', async () => {
    const chosen = pick.value;
    if (!chosen) return;
    const was = prefs.pinned === chosen;
    if (!(await changePrefs(p => withPinned(p, was ? null : chosen)))) return;
    await fillAgents();
    renderControls();
    shell.toast(was ? `${pinnedName(chosen)} is no longer pinned.` : `${pinnedName(chosen)} is pinned: chosen first on every computer you use.`);
  }, signal);
  on(starBtn, 'click', async () => {
    const id = deviceModel(pick.value);
    if (!id) return;
    const isFav = prefs.favourites.includes(id);
    if (!(await changePrefs(p => withFavourite(p, id, !isFav)))) return;
    await fillAgents();
    renderControls();
    shell.toast(isFav ? `${modelName(id)} is no longer a favourite.` : `${modelName(id)} is a favourite: listed first.`);
  }, signal);
  on(idleBox, 'change', async () => {
    const want = idleBox.checked;
    if (!(await changePrefs(p => ({ ...p, idleDisconnect: want })))) {
      idleBox.checked = !want;
      return;
    }
    OnDevice.idleAfter(want ? IDLE_MINUTES : null);
  }, signal);
  on(toolsBox, 'change', async () => {
    const want = toolsBox.checked;
    if (!(await changePrefs(p => ({ ...p, toolsOff: want ? undefined : true })))) toolsBox.checked = !want;
    opts.changed?.();
  }, signal);
  on(connectBtn, 'click', () => void connect(), signal);
  on(disconnectBtn, 'click', async () => {
    if (!connected || busy() || live.busy) return;
    if (isCloud(connected)) {
      const was = agentName(connected);
      connected = null;
      setNote(`Disconnected from ${was}: nothing more is sent until you connect again.`);
    } else await ai.disconnect(); // the model stops for every view too; OnDevice.watch below says so here
    renderThread();
    renderControls();
  }, signal);
  on(keyBtn, 'click', () => void shell.openApp('settings', 'ai'), signal);

  // ---- Quick jobs ----
  async function chooseTextFile(): Promise<{ name: string; text: string } | null> {
    const path = await pickFile(shell, { title: 'Choose a text file', folder: '/Documents', types: [{ label: 'Text files', ext: ['txt', 'md', 'csv', 'json', 'log'] }, { label: 'All files', ext: [] }] });
    if (!path) return null;
    if (!isTextName(path)) {
      await shell.dialogs.alert('Not a text file', 'This reads text files (.txt, .md, .csv, code and the like). For a PDF or a picture, copy the words into the box instead.');
      return null;
    }
    try {
      return { name: baseName(path), text: new TextDecoder('utf-8', { fatal: true }).decode(await shell.fs.readFile(path)) };
    } catch {
      await shell.dialogs.alert('Could not read it', 'That file does not look like text.');
      return null;
    }
  }
  async function quick(job: 'summarise' | 'rewrite'): Promise<void> {
    let text = box.value.trim();
    let label: string;
    const verb = job === 'summarise' ? 'Summarise' : 'Rewrite';
    const fromBox = !!text;
    if (!fromBox) {
      const chosen = await chooseTextFile();
      if (!chosen) return;
      text = chosen.text;
      label = `${verb} “${chosen.name}”`;
    } else label = `${verb}:
${text}`;
    const max = await limit();
    const fit = fitText(text, max);
    if (fit.cut) setNote(`That text is long, so only the first ${max.toLocaleString()} letters were given to the AI.`);
    await send(jobPrompt(job, fit.text), label, 'new', fromBox);
  }
  on(sumBtn, 'click', () => void quick('summarise'), signal);
  on(rewriteBtn, 'click', () => void quick('rewrite'), signal);
  on(askFileBtn, 'click', async () => {
    const chosen = await chooseTextFile();
    if (!chosen) return;
    const q = await shell.dialogs.prompt({ title: `Ask about “${chosen.name}”`, label: 'Your question', ok: 'Ask', check: v => (v.trim() ? null : 'Type a question.') });
    if (!q) return;
    const fit = fitText(chosen.text, await limit());
    if (fit.cut) setNote('That file is long, so only its first part was given to the AI.');
    await send(jobPrompt('ask', fit.text, q), `About “${chosen.name}”: ${q}`);
  }, signal);
  on(newBtn, 'click', () => {
    if (busy() || live.busy) return;
    live.open({ title: '', turns: [] });
    box.focus();
  }, signal);
  on(recent, 'change', async () => {
    const name = recent.value;
    if (!name || busy() || live.busy) return;
    try {
      live.open(await openThread(shell.fs, name), name);
    } catch (error) {
      await shell.report('Could not open that thread', error);
    }
  }, signal);
  on(deleteBtn, 'click', async () => {
    const file = live.file;
    if (!file || busy() || live.busy) return;
    const ok = await shell.dialogs.confirm({ title: 'Delete this thread?', text: `“${threadLabel(file)}” moves to the Recycle Bin. You can restore it from there.`, ok: 'Delete', danger: true });
    if (!ok) return;
    await shell.actions.deleteToBin([joinPath(AGENT_FOLDER, file)]);
    // Its "Send them too" goes with it: a new chat given the same name is asked afresh.
    forgetEarlier(file);
    live.open({ title: '', turns: [] });
    await fillRecent();
  }, signal);
  on(saveBtn, 'click', async () => {
    const file = live.file;
    if (!file) return;
    const target = await pickSave(shell, { title: 'Save a copy of this thread', folder: '/Documents', name: file, types: [{ label: 'Markdown', ext: ['md'] }, { label: 'Plain text', ext: ['txt'] }] });
    if (!target) return;
    try {
      // Replace replaces only the copy that was there when the person agreed; a save made to it since is asked about.
      if (!(await writeChosen(shell, target, new TextEncoder().encode(threadToText(live.thread))))) return;
      shell.toast('Copy saved.');
    } catch (error) {
      await shell.report('Could not save the copy', error);
    }
  }, signal);
  // A thread saved with Save as... (Markdown or plain text, the same words) comes back as a new thread, kept in
  // AI chats under its own name; the file chosen is only read.
  on(openBtn, 'click', async () => {
    if (busy() || live.busy) return;
    const path = await pickFile(shell, { title: 'Open a saved thread', folder: '/Documents', types: [{ label: 'Saved threads', ext: ['md', 'txt'] }, { label: 'All files', ext: [] }] });
    if (!path) return;
    let thread: AgentThread;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await shell.fs.readFile(path));
      thread = threadFromText(text, baseName(path).replace(/\.(md|txt)$/i, ''));
    } catch (error) {
      await shell.report('Could not open that thread', error);
      return;
    }
    if (!thread.turns.length) {
      await shell.dialogs.alert('Not a saved thread', `“${baseName(path)}” has no messages in the form Save as... writes (each one starts with a “### You” or “### AI” line), so nothing was opened.`);
      return;
    }
    if (busy() || live.busy) return;
    live.open(thread);
    try {
      await keepFile(thread);
      await fillRecent();
      setNote(`“${baseName(path)}” opened as a new thread.`);
    } catch (error) {
      setNote(`This thread could not be kept in ${AGENT_FOLDER}: ${errorWords(error, 'unknown error')}. Save as... still works.`);
    }
    renderControls();
  }, signal);
  on(stopBtn, 'click', () => {
    if (state.k === 'answering') {
      state.stopAsked = true;
      state.agent.stop();
    } else if (!isCloud(connected)) ai.stop(); // the built-in AI answering in another view
  }, signal);
  on(box, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  }, signal);
  on(form, 'submit', (e: SubmitEvent) => {
    e.preventDefault();
    void send(box.value.trim(), undefined, 'new', true);
  }, signal);

  // The thread and the built-in AI are shared with the other views: what happens there shows here.
  live.watch(change => {
    if (change === 'pending') return renderPending();
    if (change === 'thread') {
      renderThread();
      void fillRecent();
    }
    renderControls();
  }, signal);
  // "When the screen locks": read in a microtask, once the screensaver is drawn (lock.locks); a plain screensaver or a
  // preview is no lock.
  shell.lockChanged.on(locked => {
    if (!locked) return;
    queueMicrotask(() => {
      if (!shell.lock.locks || !lockFrees()) return;
      // A model on this computer: the built-in one, or the Local runner (only this question is stopped there; its model
      // is llama-server's to keep or drop). Claude and OpenRouter use no CPU or GPU here.
      if (state.k === 'answering' && (isDevice(state.agent.id) || isHome(state.agent.id))) {
        state.stopAsked = true;
        lockStopped.add(state.agent);
        state.agent.stop();
      }
      void OnDevice.freeForLock();
    });
  }, signal);
  OnDevice.watch(() => {
    joinRunning();
    renderThread();
    renderControls();
  }, signal);
  // The window closing stops this pane's answer, so the AI is not left busy for the whole desktop: a card waiting
  // for the person, or a tool run that may ask for one, can only be answered here; an answer from a model on this
  // computer (built-in or Local runner) has no Stop in the other views; and a paid answer nobody can see any more
  // costs for nothing. Only a plain Claude or OpenRouter answer that another view is still showing carries on. Added
  // after live.watch, so this pane has already left the watchers when it runs.
  signal.addEventListener('abort', () => {
    if (state.k !== 'answering') return;
    const agent = state.agent;
    const onlyHere = !!toolCardEl || agent instanceof ToolAgent || isDevice(agent.id) || isHome(agent.id);
    if (!onlyHere && live.watched) return;
    state.stopAsked = true;
    agent.stop();
  }, { once: true });

  /**
   * Called each time the tab is shown: the agents and threads are read again (a key may have been added meanwhile).
   * `want`: "Use Claude" or "Use OpenRouter" in Settings › AI; that AI is chosen when its key is ready and nothing is
   * being answered, otherwise the usual choice stands.
   */
  async function shown(want?: CloudAgent): Promise<void> {
    await Promise.all([fillAgents(), fillRecent()]);
    // The newest kept thread opens again (once per desktop), so closing the Panel or reloading carries on.
    await live.start(shell.fs);
    if (want && !busy() && !live.busy && connected !== want && [...pick.options].some(o => o.value === want && !o.disabled)) {
      pick.value = want;
      await connect();
    }
    joinRunning();
    renderThread();
    renderControls();
  }
  renderControls();
  return {
    el, shown, pick, box,
    buttons: { newChat: newBtn, pin: pinBtn, stop: stopBtn, saveAs: saveBtn, openSaved: openBtn, remove: deleteBtn, disconnect: disconnectBtn, keys: keyBtn, summarise: sumBtn, rewrite: rewriteBtn, askFile: askFileBtn },
    idle: idleBox,
    tools: toolsBox,
    recent: () => [...recent.options].map(o => o.value).filter(Boolean),
    openRecent: name => {
      if (![...recent.options].some(o => o.value === name)) return;
      recent.value = name;
      recent.dispatchEvent(new Event('change'));
    },
    file: () => live.file,
  };
}
