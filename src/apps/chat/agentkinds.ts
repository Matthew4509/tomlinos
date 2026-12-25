// The two kinds of agent Chat's Agents tab talks to (the Agent interface is in chat/agent.ts): a service reached with
// the person's own key (Claude, OpenRouter; assistant/claude.ts streams both), and the built-in AI run on this device
// (assistant/engine.ts), who is Gemma, the same person everywhere (assistant/persona.ts).
import type { FileSystem } from '../../fs/fs.ts';
import type { ServiceApi } from '../../net/service.ts';
import { askClaude, CLAUDE_MAX_INPUT } from '../assistant/claude.ts';
import { checkDevice, type OnDevice } from '../assistant/engine.ts';
import { inHerOwnWords, jobAsked, personaTurns } from '../assistant/persona.ts';
import type { Agent, AgentReply, AgentTurns, CloudAgent, DeviceAgent } from './agent.ts';

/** "Try a shorter version": the longest answer asked for, in word-pieces (about 150 words). */
export const SHORT_ANSWER = 200;

/** Claude or OpenRouter, through the desktop's server (server/api/ai.php, openrouter.php): Stop ends the request. */
export class ServiceAgent implements Agent {
  readonly id: CloudAgent;
  private readonly api: ServiceApi | null;
  private stopping: AbortController | null = null;

  constructor(id: CloudAgent, api: ServiceApi | null) {
    this.id = id;
    this.api = api;
  }

  async maxInput(): Promise<number> {
    return CLAUDE_MAX_INPUT;
  }

  async ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string }): Promise<AgentReply> {
    const stop = (this.stopping = new AbortController());
    let stopped = false;
    // OpenRouter's server half streams the same way as Claude's (server/api/openrouter.php).
    const r = await askClaude(this.api!, turns, onText, stop.signal).catch(error => {
      if ((error as Error).name === 'AbortError') {
        stopped = true;
        return { text: options.soFar(), done: null, error: null };
      }
      throw error;
    });
    return {
      text: r.text, perSecond: 0, stopped, error: r.error, done: r.done,
      // Cut at the length limit: said, so a part answer is not taken for a whole one (CH-P1-4).
      note: !r.error && r.done?.stop === 'max_tokens' ? 'The answer reached the length limit, so it ends part-way. Ask it to carry on, or ask for a shorter answer.' : null,
    };
  }

  stop(): void {
    this.stopping?.abort();
  }
}

/**
 * The built-in AI on this device. A quick job is done by the plain helper, and its answer (a summary, a rewrite) is kept
 * as written: her filters are for chat. Stop is the engine's own (it ends the answer where it is).
 */
export class OnDeviceAgent implements Agent {
  readonly id: DeviceAgent;
  private readonly ai: OnDevice;
  private readonly fs: FileSystem;
  private readonly person: () => string;

  /** `person`: the signed-in person's name, which she is told. */
  constructor(id: DeviceAgent, ai: OnDevice, fs: FileSystem, person: () => string) {
    this.id = id;
    this.ai = ai;
    this.fs = fs;
    this.person = person;
  }

  async maxInput(): Promise<number> {
    return (await checkDevice()).maxInput;
  }

  async ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string }): Promise<AgentReply> {
    const r = await this.ai.ask(await personaTurns(this.fs, this.person(), turns), onText, options.short ? SHORT_ANSWER : undefined);
    const answer = jobAsked(turns) ? r.text : inHerOwnWords(r.text);
    return {
      text: answer, perSecond: r.perSecond, stopped: false, error: null, done: null,
      note: r.looped ? 'The answer began repeating itself, so it was stopped there.'
        : r.cut ? 'The answer reached the length limit, so it ends part-way. Ask her to carry on, or ask for a shorter answer.' : null,
    };
  }

  stop(): void {
    this.ai.stop();
  }
}
