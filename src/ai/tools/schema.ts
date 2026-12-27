// A tool's arguments checked against its schema before it runs: every required one there, each of the right kind.
// Small models are let off small slips that cannot change what is meant ("5" for 5, "true" for true); a name the
// schema does not have is left out, not passed on. Anything else is a broken call, given back to the model in words.
import type { Args, ObjectSchema } from './types.ts';

/** The longest text one argument may carry unless its schema says otherwise. */
export const MAX_ARG_LETTERS = 4000;

export function checkArgs(schema: ObjectSchema, raw: unknown): { args: Args } | { error: string } {
  if (raw === undefined || raw === null || raw === '') raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'the arguments must be a JSON object, like {"path": "/Documents"}' };
  const given = raw as Record<string, unknown>;
  const args: Args = {};
  for (const [name, s] of Object.entries(schema.properties)) {
    let v = given[name];
    if (v === undefined || v === null || v === '') {
      if (schema.required?.includes(name)) return { error: `"${name}" is needed` };
      continue;
    }
    if (s.type === 'string') {
      if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
      if (typeof v !== 'string') return { error: `"${name}" must be text` };
      const most = s.maxLength ?? MAX_ARG_LETTERS;
      if (v.length > most) return { error: `"${name}" is too long (at most ${most.toLocaleString('en-GB')} letters)` };
      if (s.enum && !s.enum.includes(v)) return { error: `"${name}" must be one of: ${s.enum.join(', ')}` };
      args[name] = v;
    } else if (s.type === 'integer' || s.type === 'number') {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n) || (s.type === 'integer' && !Number.isInteger(n))) return { error: `"${name}" must be ${s.type === 'integer' ? 'a whole number' : 'a number'}` };
      if ((s.minimum !== undefined && n < s.minimum) || (s.maximum !== undefined && n > s.maximum)) return { error: `"${name}" must be from ${s.minimum ?? '-'} to ${s.maximum ?? '-'}` };
      args[name] = n;
    } else {
      const b = v === 'true' ? true : v === 'false' ? false : v;
      if (typeof b !== 'boolean') return { error: `"${name}" must be true or false` };
      args[name] = b;
    }
  }
  return { args };
}

/** Arguments in one fixed order, to tell whether the same call was asked for twice. */
export function sameCallKey(name: string, args: Args): string {
  return `${name}\u0000${JSON.stringify(Object.keys(args).sort().map(k => [k, args[k]]))}`;
}
