// use_tools: the one way the model asks for a group it was not offered (registry.ts offeredTools). It only adds tool
// descriptions to the rest of the job, so it has no card. It opens nothing and allows nothing: the added tools keep
// their own cards, path rules and refusals, and still work only on a document that is open.
import { ToolRefused, type ToolDef, type ToolGroup } from '../types.ts';

/** The names use_tools takes, and the group each adds. */
export const TOOL_SETS: Readonly<Record<string, string>> = {
  documents: 'Documents', spreadsheets: 'Sheet', pdf: 'PDF and Reader', pictures: 'Images', drawings: 'CAD', saving: 'Saving',
};

const useTools: ToolDef = {
  name: 'use_tools', group: 'More tools', kind: 'look',
  description: 'Gets more tools, from your next step: documents, spreadsheets, pdf, pictures, drawings (CAD) or saving.',
  parameters: { type: 'object', properties: { kind: { type: 'string', enum: Object.keys(TOOL_SETS) } }, required: ['kind'] },
  async run(args, ctx) {
    const kind = String(args.kind);
    if (!Object.hasOwn(TOOL_SETS, kind)) throw new ToolRefused(`There are no such tools. Ask for one of: ${Object.keys(TOOL_SETS).join(', ')}.`);
    (ctx.asked ??= new Set()).add(TOOL_SETS[kind]);
    return { ok: true, words: `The ${kind} tools are offered from your next step. They work on what is open in its app; if nothing is, open it first (open_app or open_file_in).` };
  },
};

export const moreGroup: ToolGroup = { name: 'More tools', tools: [useTools] };
