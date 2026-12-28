// The Local runner's talking half, with no screen parts (server/api/localrunner.php; the Settings tile is in
// localrunner.ts): its settings as the server gives them, its name in the pickers, and one turn with OpenAI-form tools,
// the tool calls arriving piece by piece as the runner writes them. Chat › Agents and Assistant reach it through
// aichat/agentkinds.ts (plain chat); the tool harness uses askRunner.
import type { ServiceApi } from '../../net/service.ts';

export interface LocalRunnerSettings {
  /** An address is saved. */
  set: boolean;
  owner: boolean;
  /** The model the runner last named ('' before it was first read). */
  model: string;
  defaultUrl: string;
  /** The owner only. */
  url?: string;
  hasKey?: boolean;
  hint?: string;
}

/** The most letters one question to the runner carries: a home model's context is far shorter than a cloud one's. */
export const RUNNER_MAX_INPUT = 48_000;

/** The picker's name for the runner: "Local runner: <model>". */
export const runnerName = (s: Pick<LocalRunnerSettings, 'model'> | null): string => `Local runner: ${s?.model ? shortModelName(s.model) : 'model not read yet'}`;

/**
 * A runner's model as lists show it: the file's name without its folder, ".gguf", the "-00001-of-00002" part number
 * or the quantisation ("-UD-Q2_K_XL", ".Q4_K_M"), so "D:\models\Qwen4-35B-A3B-UD-Q2_K_XL-00001-of-00002.gguf" reads
 * "Qwen4-35B-A3B". The full name stays in the list's tip.
 */
export function shortModelName(model: string): string {
  const base = model.split(/[\\/]/).pop() ?? model;
  const short = base
    .replace(/\.gguf$/i, '')
    .replace(/-\d{5}-of-\d{5}$/i, '')
    .replace(/[-_.](UD[-_])?(I?Q\d[\w]*|F16|BF16|F32|MXFP4)$/i, '');
  return short || base;
}

/** One piece of a tool call as the server passes it on ({"tc": ...}). */
export interface ToolCallPiece {
  i: number;
  id?: string;
  name?: string;
  args?: string;
}
/** A tool call put together. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}
/** An OpenAI-form message, as the runner takes them. */
export type RunnerMessage =
  | { role: 'system'; content: string }
  /** A person's turn: words, or words and a picture (view_image) as data: image_url parts, which the server checks. */
  | { role: 'user'; content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> }
  | { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string };
/** An OpenAI-form tool. */
export interface RunnerTool {
  type: 'function';
  function: { name: string; description?: string; parameters?: Record<string, unknown> };
}

/**
 * The runner's loaded model, read now (op=models), with whether it reads pictures (llama-server started with the
 * model's picture file says so in /props; not said is false).
 */
export async function readRunnerModel(api: ServiceApi, signal: AbortSignal = AbortSignal.timeout(4000)): Promise<{ model: string; pictures: boolean }> {
  const r = await api.call<{ model: string; pictures?: boolean | null }>('models', { signal });
  return { model: r.model, pictures: r.pictures === true };
}

/**
 * Whether the runner reads pictures now, asked at the start of each answer (a few seconds at most; the runner is at
 * home, so it is quick), never kept: a runner started again with or without its picture file is seen at the next
 * answer. Not known (no answer, or a runner that does not say) is false: view_image is then not offered.
 */
export async function runnerSeesPictures(api: ServiceApi): Promise<boolean> {
  try {
    return (await readRunnerModel(api)).pictures;
  } catch {
    return false;
  }
}

/**
 * Puts the streamed pieces of tool calls together, by index: the id and name as they first come, the arguments joined.
 */
export function joinCalls(pieces: ToolCallPiece[]): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const p of pieces) {
    if (!Number.isInteger(p.i) || p.i < 0 || p.i > 31) continue;
    const c = (calls[p.i] ??= { id: '', name: '', arguments: '' });
    if (p.id && !c.id) c.id = p.id;
    if (p.name && !c.name) c.name = p.name;
    if (p.args) c.arguments += p.args;
  }
  return calls.filter(Boolean);
}

/**
 * askRunner in the form the tool harness's native driver takes (ai/tools/drivers.ts nativeModel): messages and tools
 * in, words and put-together calls out. A refusal throws the server's words; Stop throws an AbortError.
 */
export function runnerToolsAsk(api: ServiceApi, onDone?: (line: Record<string, unknown>) => void) {
  return async (messages: RunnerMessage[], tools: RunnerTool[] | null, onText: (all: string) => void, signal: AbortSignal, choice?: 'none') => {
    const r = await askRunner(api, messages, tools, { onText, onDone }, signal, choice);
    return { text: r.text, calls: r.calls, error: r.error };
  };
}

/**
 * One turn with tools to the runner (for the tool harness): the words arrive in `onText`, each piece of a tool call in
 * `onCall`, as they come. Throws the server's words on refusal and a Stop as an AbortError.
 */
export async function askRunner(api: ServiceApi, messages: RunnerMessage[], tools: RunnerTool[] | null, handlers: { onText?: (all: string) => void; onCall?: (piece: ToolCallPiece) => void; onDone?: (line: Record<string, unknown>) => void }, signal: AbortSignal, choice?: 'none'): Promise<{ text: string; calls: ToolCall[]; stop: string; error: string | null }> {
  let text = '';
  let stop = '';
  let error: string | null = null;
  let done = false;
  const pieces: ToolCallPiece[] = [];
  await api.stream('chat', { messages, ...(tools?.length ? { tools, ...(choice ? { tool_choice: choice } : {}) } : {}) }, line => {
    if (typeof line.t === 'string') {
      text += line.t;
      handlers.onText?.(text);
    } else if (line.tc && typeof line.tc === 'object') {
      const piece = line.tc as ToolCallPiece;
      pieces.push(piece);
      handlers.onCall?.(piece);
    } else if (line.done) {
      done = true;
      stop = typeof line.stop === 'string' ? line.stop : '';
      handlers.onDone?.(line);
    } else if (typeof line.error === 'string') error = line.error;
  }, signal);
  if (!done && !error) error = 'The answer broke off before it finished: the connection to the server ended early.';
  return { text, calls: joinCalls(pieces), stop, error };
}
