// The one tool list every model is given (each in its own form: forms.ts), made from the groups (groups.ts). Checked as
// it is made, so a group added later that breaks a rule fails its first test, not a person's question: names unique and
// in the form every provider takes, a change tool always with its card line, every required argument described.
import { GROUPS } from './groups.ts';
import type { ToolDef, ToolGroup, ToolHost } from './types.ts';

const NAME = /^[a-z][a-z0-9_]{1,62}$/;

export function toolList(groups: readonly ToolGroup[] = GROUPS): ToolDef[] {
  const seen = new Set<string>();
  const out: ToolDef[] = [];
  for (const g of groups) {
    for (const t of g.tools) {
      if (!NAME.test(t.name)) throw new Error(`Tool name ${t.name} is not lower_snake_case.`);
      if (seen.has(t.name)) throw new Error(`Tool ${t.name} is in two groups.`);
      if (t.group !== g.name) throw new Error(`Tool ${t.name} says it is in ${t.group}, but is listed in ${g.name}.`);
      if (t.kind === 'change' && typeof t.describe !== 'function') throw new Error(`Change tool ${t.name} has no card line (describe).`);
      if (t.kind === 'look' && t.describe) throw new Error(`Look tool ${t.name} has a card line; look tools run without a card.`);
      if (t.needsPictures && t.kind !== 'look') throw new Error(`Tool ${t.name} needs pictures but changes something; only look tools send pictures.`);
      for (const r of t.parameters.required ?? []) if (!t.parameters.properties[r]) throw new Error(`Tool ${t.name} needs "${r}", which it does not describe.`);
      seen.add(t.name);
      out.push(t);
    }
  }
  return out;
}

/**
 * The tools offered in one turn. Every question carries its tool list, so it is kept short: the core groups (apps,
 * files, help, a new picture, use_tools) always, and first, so the start of the list is the same for a whole chat (a
 * model's prompt cache can use it again); then each other group only while a document of its kind is open, or once the
 * model asks for it (use_tools). `asked` is the job's own set: a group offered or asked for stays for the rest of the
 * job. `order` is the chat's: the other groups keep the order in which the chat first had them. A tool that sends a
 * picture (view_image) goes only to a model that reads pictures.
 */
export function offeredTools(host: ToolHost, room: 'runner' | 'device', groups: readonly ToolGroup[] = GROUPS, asked?: Set<string>, order: string[] = []): ToolDef[] {
  const sees = room === 'runner' && !!host.seesPictures?.();
  const all = toolList(groups).filter(t => !t.needsPictures || sees);
  const core = new Set(groups.filter(g => !g.offered).map(g => g.name));
  const more = groups.filter(g => g.offered && (asked?.has(g.name) || g.offered(host))).map(g => g.name);
  for (const name of more) {
    asked?.add(name);
    if (!order.includes(name)) order.push(name);
  }
  more.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...all.filter(t => core.has(t.group)), ...more.flatMap(name => all.filter(t => t.group === name))];
}

/** The tools of the named groups only (all of them when none are named). */
export function toolsOf(names?: readonly string[], groups: readonly ToolGroup[] = GROUPS): ToolDef[] {
  const all = toolList(groups);
  return names ? all.filter(t => names.includes(t.group)) : all;
}
