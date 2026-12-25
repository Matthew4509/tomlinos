// Who answers in Chat's Agents tab (chat/agentpane.ts). An agent is named by a short id, kept in the pick list's
// values, in what the pane is connected to and in the "What happened?" record: "device:<model id>" for a model run on
// this device, or the service reached with the person's own key ("claude", "openrouter"). These functions are the only
// ones that read or write one, so the pane never takes an id apart by hand.

/** An AI reached with the person's own key, which Chat can be opened on ("agents:claude"). */
export type CloudAgent = 'claude' | 'openrouter';
/** A model run on this device, by its id. */
export type DeviceAgent = `device:${string}`;
export type AgentId = DeviceAgent | CloudAgent;

export const CLOUD_AGENTS: readonly CloudAgent[] = ['claude', 'openrouter'];

/** The service's own name, for what the pane says ("Send them to Claude too?"). */
export const serviceName = (agent: CloudAgent): string => (agent === 'claude' ? 'Claude' : 'OpenRouter');

export function isCloud(id: string | null | undefined): id is CloudAgent {
  return id === 'claude' || id === 'openrouter';
}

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
