// The "your own Claude key" side (server/api/ai.php). The key goes to the
// server once and never comes back: the page only ever learns its last four characters. The server keeps the monthly
// limit and the cost log; this file shows them, and sends a conversation and reads the answer as it arrives.
import { h } from '../../core/dom.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { DialogLayer } from '../../shell/dialogs.ts';
import type { ChatTurn } from './engine.ts';
import type { ClaudeBlock, ClaudeMessage, ClaudeTool } from '../../ai/tools/forms.ts';
import type { ClaudeTurn } from '../../ai/tools/drivers.ts';
import { keyedProvider, money, type KeyedSection } from './keytile.ts';

export interface ClaudeModel {
  id: string;
  name: string;
  in: number;
  out: number;
  note: string;
}
export interface ClaudeSettings {
  hasKey: boolean;
  hint: string;
  model: string;
  models: ClaudeModel[];
  cap: number;
  spent: number;
  month: string;
  maxOutput: number;
}
export interface ClaudeDone {
  model: string;
  in: number;
  out: number;
  cost: number;
  stop: string;
  /** Null when the cost book could not be read just after the booking. */
  spent: number | null;
  cap: number;
}
/** How much text one question may carry to Claude (letters); the server allows a little more for the conversation. */
export const CLAUDE_MAX_INPUT = 300_000;

// The money format lives with the key tiles both services share; Chat takes it from here.
export { money };

/**
 * The turns in the order the server takes: empty ones left out, and two turns in a row from the same side made one (a
 * question left unanswered when the page was closed mid-answer goes with the next question, its words kept).
 */
export function alternating(turns: ChatTurn[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const t of turns) {
    if (t.role === 'system' || !t.content.trim()) continue;
    const prev = out[out.length - 1];
    if (prev?.role === t.role) prev.content = `${prev.content}\n\n${t.content}`;
    else out.push({ role: t.role, content: t.content });
  }
  return out;
}

/**
 * The conversation to send: the newest turns that fit in `maxChars`, starting with the person's turn (the server
 * refuses any other order), and at most `maxTurns` of them.
 */
export function claudeTurns(turns: ChatTurn[], maxChars = CLAUDE_MAX_INPUT, maxTurns = 79): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  const said = alternating(turns);
  let chars = 0;
  for (let i = said.length - 1; i >= 0; i--) {
    const t = said[i];
    if (out.length >= maxTurns || (out.length && chars + t.content.length > maxChars)) break;
    chars += t.content.length;
    out.unshift({ role: t.role, content: t.content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

/**
 * One question to Claude (or OpenRouter), the answer arriving in `onText` as it is written. Throws the server's words on
 * refusal, and a Stop as an AbortError. An answer that ends without the server's closing "done" line (the connection
 * dropped, or the server hit a fault part-way) comes back with what came and words saying it was cut off, never as a
 * whole answer; the connection failing before any words throws as before.
 */
export async function askClaude(api: ServiceApi, turns: ChatTurn[], onText: (all: string) => void, signal: AbortSignal, maxChars = CLAUDE_MAX_INPUT): Promise<{ text: string; done: ClaudeDone | null; error: string | null }> {
  let text = '';
  let done: ClaudeDone | null = null;
  let error: string | null = null;
  let unreadable = 0;
  try {
    ({ unreadable } = await api.stream('chat', { messages: claudeTurns(turns, maxChars) }, line => {
      if (typeof line.t === 'string') {
        text += line.t;
        onText(text);
      } else if (line.done) done = line as unknown as ClaudeDone;
      else if (typeof line.error === 'string') error = line.error;
    }, signal));
  } catch (failure) {
    if ((failure as Error).name === 'AbortError' || signal.aborted || (!text && !error)) throw failure;
  }
  if (!done && !error) {
    const part = text ? ' The part that came is shown.' : '';
    error = unreadable
      ? `The answer broke off: the server sent something that could not be read (it may have hit a fault) before the answer finished.${part}`
      : `The answer broke off before it finished: the connection to the server ended early.${part}`;
  }
  return { text, done, error };
}

/** One block of a tool turn as the server sends it: a tool call's arguments arrive as JSON text. */
type SentBlock = Record<string, unknown> & { type?: unknown };

/**
 * One step of a tool run with Claude (ai/tools/drivers.ts claudeModel): the harness's instructions, the turns and the
 * tools go out; the words arrive in `onText`; each block comes back whole. The server runs no tool. Throws the server's
 * words on refusal, and a Stop as an AbortError.
 */
export async function askClaudeTools(api: ServiceApi, system: string, messages: ClaudeMessage[], tools: ClaudeTool[] | null, onText: (all: string) => void, signal: AbortSignal, choice?: 'none'): Promise<ClaudeTurn & { done: ClaudeDone | null }> {
  let text = '';
  let done: ClaudeDone | null = null;
  let error: string | null = null;
  let unread = false;
  const blocks: ClaudeBlock[] = [];
  await api.stream('chat', { system, messages, tools: tools ?? [], ...(choice ? { tool_choice: choice } : {}) }, line => {
    if (typeof line.t === 'string') {
      text += line.t;
      onText(text);
    } else if (line.block && typeof line.block === 'object') {
      const b = line.block as SentBlock;
      if (b.type === 'tool_use') {
        let input: unknown = {};
        try {
          if (typeof b.json === 'string' && b.json.trim()) input = JSON.parse(b.json);
        } catch {
          unread = true;
        }
        blocks.push({ type: 'tool_use', id: String(b.id), name: String(b.name), input });
      } else if (b.type === 'thinking' || b.type === 'redacted_thinking' || (b.type === 'text' && b.text)) blocks.push(b as unknown as ClaudeBlock);
    } else if (line.done) done = line as unknown as ClaudeDone;
    else if (typeof line.error === 'string') error = line.error;
  }, signal);
  const end = done as ClaudeDone | null;
  if (!end && !error) error = 'The answer broke off before it finished: the connection to the server ended early.';
  else if (end?.stop === 'refusal' && !error) error = 'Claude declined to answer that.';
  return { blocks, error, unread, ...(end ? { stop: end.stop } : {}), done: end };
}

/**
 * The Claude tile of Settings › AI: "Connect Claude" and whether a key is set; it opens a pop-up with the key, the
 * model, the monthly limit, Use Claude and the cost log (keyedProvider in keytile.ts). The models come with the settings.
 */
export function claudeSection(api: ServiceApi | null, dialogs: DialogLayer, signal: AbortSignal, onUse: (settings: ClaudeSettings) => void): KeyedSection<ClaudeSettings> {
  return keyedProvider<ClaudeSettings>(api, dialogs, signal, onUse, {
    kind: 'claude',
    name: 'Claude',
    keyLabel: 'API key',
    keyName: 'Anthropic API key',
    prefix: 'sk-ant-',
    about: ['More capable than the built-in AI, and it takes long text. Not free: each answer is paid for by your Anthropic account, and what you send goes to Anthropic.'],
    makeKey: 'Make a key at console.anthropic.com > API keys; one just for TOMLIN OS can be deleted on its own.',
    trying: 'Trying the key with Anthropic...',
    picker: () => {
      const modelSelect = h('select', { class: 'field', 'aria-label': 'Claude model' });
      return {
        rows: [h('label', { class: 'ai-row' }, h('span', {}, 'Model'), modelSelect)],
        name: s => s.models.find(m => m.id === s.model)?.name ?? s.model,
        paint: s => modelSelect.replaceChildren(...s.models.map(m => h('option', { value: m.id, selected: m.id === s.model }, `${m.name}: ${m.note} ($${m.in} in, $${m.out} out per million tokens)`))),
        changed: s => modelSelect.value !== s.model,
        toSave: () => modelSelect.value,
      };
    },
  });
}
