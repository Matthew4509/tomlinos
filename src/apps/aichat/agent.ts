// Who answers in Chat's Agents tab (aichat/agentpane.ts). An agent is named by a short id, kept in the pick list's
// values, in what the pane is connected to and in the "What happened?" record: "device:<model id>" for a model run on
// this device, or an AI reached through the desktop's server: a service with the person's own key ("claude",
// "openrouter") or the Local runner at home ("localrunner"). These functions are the only ones that read or write one,
// so the pane never takes an id apart by hand.
import type { ClaudeDone } from '../assistant/claude.ts';
import type { ChatTurn } from '../assistant/engine.ts';

/**
 * An AI reached through the desktop's server, which Chat can be opened on ("agents:claude"): Claude or OpenRouter with
 * the person's own key, or the Local runner (a model in Tomlin or llama-server at home, set by the owner).
 */
export type CloudAgent = 'claude' | 'openrouter' | 'localrunner';
/** A model run on this device, by its id. */
export type DeviceAgent = `device:${string}`;
export type AgentId = DeviceAgent | CloudAgent;

export const CLOUD_AGENTS: readonly CloudAgent[] = ['claude', 'openrouter', 'localrunner'];

/** The service's own name, for what the pane says ("Send them to Claude too?"). */
export const serviceName = (agent: CloudAgent): string => (agent === 'claude' ? 'Claude' : agent === 'openrouter' ? 'OpenRouter' : 'the Local runner');

export function isCloud(id: string | null | undefined): id is CloudAgent {
  return id === 'claude' || id === 'openrouter' || id === 'localrunner';
}

/** The Local runner: at home, free, nothing leaves the home network (no cost, no "send earlier messages?" question). */
export const isHome = (id: string | null | undefined): id is 'localrunner' => id === 'localrunner';

export function isDevice(id: string | null | undefined): id is DeviceAgent {
  return !!id && id.startsWith('device:');
}

/** The model id of a device agent; null for a service or nothing. */
export function deviceModel(id: string | null | undefined): string | null {
  return isDevice(id) ? id.slice(7) : null;
}

export function deviceAgent(model: string): DeviceAgent {
  return `device:${model}`;
}

/** A pick list value (or anything else read back) as an agent id; null when it names none. */
export function agentId(value: string | null | undefined): AgentId | null {
  return isCloud(value) || isDevice(value) ? value : null;
}

/** What one question to an agent brought back (see Agent.ask). */
export interface AgentReply {
  /** The answer as it is to be kept. */
  text: string;
  /** Word-pieces a second, for the line under the answer; 0 for a service. */
  perSecond: number;
  /** Stop ended it; `text` is what had come. */
  stopped: boolean;
  /** Why the answer broke off, in the service's words; null when it did not. */
  error: string | null;
  /** A line for the note under the controls (cut at the length limit, began repeating itself); null for none. */
  note: string | null;
  /** A service's closing line: the cost, and the month's spending after it. Null for the built-in AI or when none came. */
  done: ClaudeDone | null;
  /** The tools a tool run used (aichat/toolrun.ts), in order; left out for a plain answer. */
  used?: string[];
}

/** A question's turns as the pane sends them. */
export type AgentTurns = ChatTurn[];

/**
 * One AI the Agents tab can talk to (aichat/agentkinds.ts): how a question goes to it and its answer comes back, how
 * that answer is stopped, and how much one question may carry. The thread, the question kept, Regenerate and the
 * "What happened?" record stay with the pane.
 */
export interface Agent {
  readonly id: AgentId;
  /** The most letters one question may carry. */
  maxInput(): Promise<number>;
  /**
   * Asks; the answer so far goes to `onText` as it is written. `short`: a short answer is asked for. `soFar`: what the
   * pane has shown, kept as the answer when Stop ends it. `system`: more for the system prompt (the help passages a
   * built-in model is sent with); an agent that takes none leaves it out. Throws what went wrong before an answer could come.
   */
  ask(turns: AgentTurns, onText: (all: string) => void, options: { short: boolean; soFar: () => string; system?: string }): Promise<AgentReply>;
  /** Stops the answer under way, if any. */
  stop(): void;
}
