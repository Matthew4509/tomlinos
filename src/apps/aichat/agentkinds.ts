// The two kinds of agent Chat's Agents tab talks to (the Agent interface is in aichat/agent.ts): a service reached with
// the person's own key (Claude, OpenRouter; assistant/claude.ts streams both), and the built-in AI run on this device
// (assistant/engine.ts), a plain helpful assistant.
import type { ServiceApi } from '../../net/service.ts';
import { askClaude, CLAUDE_MAX_INPUT } from '../assistant/claude.ts';
import { RUNNER_MAX_INPUT } from '../assistant/runner.ts';
import { checkDevice, trimHistory, type OnDevice } from '../assistant/engine.ts';
import type { Agent, AgentReply, AgentTurns, CloudAgent, DeviceAgent } from './agent.ts';

/** "Try a shorter version": the longest answer asked for, in word-pieces (about 150 words). */
export const SHORT_ANSWER = 200;

/**
 * Claude, OpenRouter or the Local runner, through the desktop's server (server/api/ai.php, openrouter.php,
 * localrunner.php): Stop ends the request.
 */
export class ServiceAgent implements Agent {
  readonly id: CloudAgent;
  private readonly api: ServiceApi | null;
  private stopping: AbortController | null = null;

  constructor(id: CloudAgent, api: ServiceApi | null) {
    this.id = id;
    this.api = api;
  }

  async maxInput(): Promise<number> {
    return this.id === 'localrunner' ? RUNNER_MAX_INPUT : CLAUDE_MAX_INPUT;
  }

  async ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string }): Promise<AgentReply> {
    const stop = (this.stopping = new AbortController());
    let stopped = false;
    // OpenRouter's and the Local runner's server halves stream the same way as Claude's (server/api/openrouter.php,
    // localrunner.php).
    const r = await askClaude(this.api!, turns, onText, stop.signal, await this.maxInput()).catch(error => {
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

/** The built-in AI on this device: the plain system prompt and the recent turns. Stop is the engine's own (it ends the answer where it is). */
export class OnDeviceAgent implements Agent {
  readonly id: DeviceAgent;
  private readonly ai: OnDevice;

  constructor(id: DeviceAgent, ai: OnDevice) {
    this.id = id;
    this.ai = ai;
  }

  async maxInput(): Promise<number> {
    return (await checkDevice()).maxInput;
  }

  async ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string; system?: string }): Promise<AgentReply> {
    // The help passages take their room from the recent turns, not on top of them.
    const extra = options.system ?? '';
    const r = await this.ai.ask(trimHistory(turns, 10000 - extra.length, undefined, extra), onText, options.short ? SHORT_ANSWER : undefined);
    return {
      text: r.text, perSecond: r.perSecond, stopped: false, error: null, done: null,
      note: r.looped ? 'The answer began repeating itself, so it was stopped there.'
        : r.cut ? 'The answer reached the length limit, so it ends part-way. Ask it to carry on, or ask for a shorter answer.'
          : r.inputCut ? 'Your message is long, so only its first part was given to the AI.' : null,
    };
  }

  stop(): void {
    this.ai.stop();
  }
}
