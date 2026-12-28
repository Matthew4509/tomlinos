// One driver per family of model (run.ts's ToolModel): each puts the run's steps in its model's form (forms.ts), asks
// once, and reads the answer back. How a question actually travels (the server's routes, the browser's engine) is given
// to each as a function, so the drivers are tested in Node with stand-ins.
import { claudeMessages, claudeTools, deviceTurns, grammarPrompt, grammarSchema, openAiMessages, openAiTools, partialAnswer, readClaude, readGrammar, readOpenAi, readText, textShown, textToolPrompt, type BrowserRoute, type ClaudeBlock, type ClaudeMessage, type ClaudeTool, type OpenAiMessage, type OpenAiTool } from './forms.ts';
import type { ToolModel } from './run.ts';

const ids = () => {
  let n = 0;
  return () => `call_${Date.now().toString(36)}_${++n}`;
};

/** The words of a turn with no tools offered: calls written anyway are not run (and not shown). */
const wordsOnly = (text: string) => ({ read: { text, calls: [], broken: null }, error: null });

/**
 * OpenAI-form tools (the Local runner, OpenRouter): `ask` sends the messages and tools (null: none) and gives back the
 * words, the calls the server put together, and any fault in words. `keepTools` (OpenRouter): the last turn, which may
 * take no tools, still sends them with choice 'none', as some makers refuse a conversation with calls and no tools.
 */
export function nativeModel(ask: (messages: OpenAiMessage[], tools: OpenAiTool[] | null, onText: (all: string) => void, signal: AbortSignal, choice?: 'none') => Promise<{ text: string; calls: Array<{ id: string; name: string; arguments: string }>; error: string | null }>, keepTools = false): ToolModel {
  const newId = ids();
  let last: OpenAiTool[] | null = null;
  return {
    async turn(system, steps, tools, onText, signal) {
      if (tools) last = openAiTools(tools);
      const r = !tools && keepTools && last
        ? await ask(openAiMessages(system, steps), last, onText, signal, 'none')
        : await ask(openAiMessages(system, steps), tools ? last : null, onText, signal);
      if (!tools) return { ...wordsOnly(r.text), error: r.error };
      return { read: readOpenAi(r.text, r.calls, tools, newId), error: r.error };
    },
  };
}

/** One turn as the Claude route gave it (assistant/claude.ts askClaudeTools). `stop`: why Claude stopped writing. */
export interface ClaudeTurn {
  blocks: ClaudeBlock[];
  error: string | null;
  stop?: string;
  /** A tool call's arguments could not be read (cut off on the way). */
  unread?: boolean;
}

/** Claude's form. The last turn takes no tools but still sends them with choice 'none' (the API asks for them). */
export function claudeModel(ask: (system: string, messages: ClaudeMessage[], tools: ClaudeTool[] | null, onText: (all: string) => void, signal: AbortSignal, choice?: 'none') => Promise<ClaudeTurn>): ToolModel {
  const newId = ids();
  let last: ClaudeTool[] | null = null;
  return {
    async turn(system, steps, tools, onText, signal) {
      if (tools) last = claudeTools(tools);
      const r = await ask(system, claudeMessages(steps), last, onText, signal, tools ? undefined : 'none');
      const words = r.blocks.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('');
      if (!tools) return { ...wordsOnly(words), error: r.error };
      // Only a turn Claude ended to use a tool is run: one cut off at the length limit may hold half a call.
      const called = r.blocks.some(b => b.type === 'tool_use');
      if (r.unread || (called && r.stop !== undefined && r.stop !== 'tool_use')) {
        return { read: { text: words, calls: [], broken: 'the call was cut off before it finished' }, error: r.error };
      }
      const read = readClaude(r.blocks, tools, newId);
      if (read.calls.length) read.blocks = r.blocks;
      return { read, error: r.error };
    },
  };
}

/** A turn of a browser model as its engine takes it: plain turns, and a JSON schema for the grammar route. */
export type DeviceAsk = (turns: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>, onText: (raw: string) => void, format: { type: 'json_object'; schema: string } | null, signal: AbortSignal) => Promise<{ text: string }>;

/**
 * A small browser model, by the route the switch says (forms.ts browserRoute): tools listed in the system prompt, and
 * either <tool_call> text or JSON held to a schema back.
 */
export function deviceModel(ask: DeviceAsk, route: BrowserRoute): ToolModel {
  const newId = ids();
  return {
    async turn(system, steps, tools, onText, signal) {
      if (!tools) {
        const r = await ask(deviceTurns(system, steps, route), raw => onText(textShown(raw)), null, signal);
        return wordsOnly(textShown(r.text));
      }
      if (route === 'text') {
        const r = await ask(deviceTurns(`${system}\n\n${textToolPrompt(tools)}`, steps, route), raw => onText(textShown(raw)), null, signal);
        return { read: readText(r.text, tools, newId), error: null };
      }
      const format = { type: 'json_object' as const, schema: JSON.stringify(grammarSchema(tools)) };
      const r = await ask(deviceTurns(`${system}\n\n${grammarPrompt(tools)}`, steps, route), raw => onText(partialAnswer(raw)), format, signal);
      return { read: readGrammar(r.text, tools, newId), error: null };
    },
  };
}
