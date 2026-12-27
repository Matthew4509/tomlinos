// The Help group (look only): search_help finds the passages of TOMLIN OS's own words that answer a question about its
// apps (ai/help/search.ts, from the index the build makes), fitted to the model's room; show_me lights the menu or
// button an answer names, in the app's window, for a few seconds. Neither changes anything, so neither has a card, and
// show_me never clicks or opens a menu: the person does that.
import { passageBlock } from '../../help/search.ts';
import { ToolRefused, type ToolContext, type ToolDef, type ToolGroup } from '../types.ts';

const APP = { type: 'string', description: 'The app it is about, by name or id, like Write or cad (the app Help was asked from when not given)', maxLength: 60 } as const;

/** The app a call is about: the one named, else the one Help was asked from, else the one in front. */
function appFor(ctx: ToolContext, asked: unknown, apps: { appOf(name: string): string | null } | null): string | null {
  const named = String(asked ?? '').trim();
  if (named) {
    const id = apps?.appOf(named) ?? ctx.host.apps().find(a => a.id.toLowerCase() === named.toLowerCase() || a.title.toLowerCase() === named.toLowerCase())?.id ?? null;
    if (!id) throw new ToolRefused(`There is no app called "${named.slice(0, 60)}". Use list_apps to see them.`);
    return id;
  }
  return ctx.host.openedFrom() ?? ctx.host.frontApp()?.id ?? null;
}

const searchHelp: ToolDef = {
  name: 'search_help', group: 'Help', kind: 'look',
  description: 'Finds what TOMLIN OS\'s own menus, buttons, keys and help say about a question on using its apps. Use it before answering such a question.',
  parameters: { type: 'object', properties: { question: { type: 'string', description: 'The question, in the person\'s words', maxLength: 500 }, app: APP }, required: ['question'] },
  async run(args, ctx) {
    const help = (await ctx.host.help?.()) ?? null;
    if (ctx.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    if (!help) return { ok: false, words: 'TOMLIN OS\'s help cannot be searched on this copy. Answer from what you know, and say you could not check the help.' };
    const question = String(args.question);
    const app = appFor(ctx, args.app, help);
    const found = help.find(question, { app, letters: ctx.readLimit });
    if (!found.length) {
      return { ok: true, words: `Nothing in TOMLIN OS's help matched “${question.slice(0, 120)}”. Tell the person plainly that you did not find it in TOMLIN OS's help; do not make up a menu, button or key.` };
    }
    return {
      ok: true,
      words: `The best ${found.length === 1 ? 'passage' : `${found.length} passages`} from TOMLIN OS's own menus and help. Answer from them, naming the place as it is given (for example Edit › Undo); if they do not answer the question, say plainly you did not find it.`,
      data: { from: 'search_help', text: passageBlock(found) },
    };
  },
};

const showMe: ToolDef = {
  name: 'show_me', group: 'Help', kind: 'look',
  description: 'Lights up a menu or toolbar button in an app\'s window for a few seconds, so the person can see where it is. It never clicks.',
  parameters: { type: 'object', properties: { place: { type: 'string', description: 'The menu or button as the help names it, like Edit › Undo or Bold', maxLength: 200 }, app: APP }, required: ['place'] },
  async run(args, ctx) {
    if (!ctx.host.showMe) throw new ToolRefused('Nothing can be shown here.');
    const help = (await ctx.host.help?.()) ?? null;
    const app = appFor(ctx, args.app, help);
    return ctx.host.showMe(String(args.place), app);
  },
};

export const helpGroup: ToolGroup = {
  name: 'Help',
  tools: [searchHelp, showMe],
};
