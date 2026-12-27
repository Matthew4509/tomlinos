// The one tool list every model is given (each in its own form: forms.ts), made from the groups (groups.ts). Checked as
// it is made, so a group added later that breaks a rule fails its first test, not a person's question: names unique and
// in the form every provider takes, a change tool always with its card line, every required argument described.
import { GROUPS } from './groups.ts';
import type { ToolDef, ToolGroup } from './types.ts';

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
      for (const r of t.parameters.required ?? []) if (!t.parameters.properties[r]) throw new Error(`Tool ${t.name} needs "${r}", which it does not describe.`);
      seen.add(t.name);
      out.push(t);
    }
  }
  return out;
}

/** The tools of the named groups only (all of them when none are named). */
export function toolsOf(names?: readonly string[], groups: readonly ToolGroup[] = GROUPS): ToolDef[] {
  const all = toolList(groups);
  return names ? all.filter(t => names.includes(t.group)) : all;
}
