// Help from the apps' own words (src/ai/help/, tools/help-index.mjs, the Help tool group): the index made from the
// source (menus as "Menu › Item", toolbar buttons, Keys lists, dialogs, CAD Draft's help, the README); the search over
// it (40 made-up questions across the apps, test/fixtures/help-questions.json, find the right passage); passages fitted
// to the room; "not found" said plainly; search_help and show_me through a stand-in host; the Help model rule; Ask...'s
// argument; and a tool run that is offered a document's tools in the turn after the call that opened it.
// No model is loaded and nothing is fetched: the index is built from this checkout's source, as the build does.
// Run: node --test test/help.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { buildHelpIndex, closeOf, cutParts, literal, partsOf } from '../tools/help-index.mjs';
import { asksForHelp, helpPrompt, helpWords, HelpSearch, MIN_SCORE, passageBlock, type HelpIndexFile } from '../src/ai/help/search.ts';
import { offeredTools, toolList } from '../src/ai/tools/registry.ts';
import { GROUPS } from '../src/ai/tools/groups.ts';
import { readText, textShown, type Step } from '../src/ai/tools/forms.ts';
import { runTools, type ToolModel } from '../src/ai/tools/run.ts';
import type { ToolContext, ToolDef, ToolGroup, ToolHost } from '../src/ai/tools/types.ts';
import { askedApp, startHelpWith, TOO_SMALL_FOR_HELP, HELP_MODELS } from '../src/apps/aichat/helprule.ts';
import { placeParts } from '../src/shell/showme.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

const INDEX = buildHelpIndex() as HelpIndexFile;
const HELP = new HelpSearch(INDEX);
const byId = (id: string) => INDEX.passages.find(p => p.id === id);

// ---- Reading the source ----

test('the source reader: brackets past strings, templates, comments and regular expressions; literals only', () => {
  const src = `[ 'a]', /x\\]/g, \`t\${[1, 2]}\`, // ] comment\n { b: '}' } ]`;
  assert.equal(closeOf(src, 0), src.length - 1);
  assert.deepEqual(partsOf(`[ 'one', // a note\n 'two', ...more ]`), [`'one'`, `'two'`, '...more']);
  assert.equal(literal(`'It\\'s'`), "It's");
  assert.equal(literal('`plain`'), 'plain');
  assert.equal(literal('`a ${b}`'), null, 'a label worked out by code is left out');
  assert.equal(literal('`a ${b}`', true), 'a …', 'a dialog text keeps its words round it');
  assert.equal(literal(`'a' + 'b'`), 'ab');
  assert.equal(literal('name'), null);
  assert.deepEqual(cutParts(['aaaa', 'bbbb', 'cccc'], '\n', 9), ['aaaa\nbbbb', 'cccc']);
});

test('the index: each app\'s menus as "Menu › Item (keys)", with Ask... in the Help menus', () => {
  const edit = byId('write:menu:edit')!;
  assert.equal(edit.place, 'Edit');
  assert.match(edit.text, /^Edit › Undo \(Ctrl\+Z\)$/m);
  assert.match(byId('write:menu:insert')!.text, /^Insert › Picture › From Pictures\.\.\.$/m, 'a submenu one step further in');
  assert.match(byId('editor:menu:edit')!.text, /^Edit › Find next \(F3\)$/m, 'shared items (textBoxEdits) and the app\'s own');
  for (const app of ['write', 'sheet', 'editor', 'notepadpro', 'calculator', 'explorer', 'pdf', 'cad', 'photoedit']) {
    assert.match(byId(`${app}:menu:help`)?.text ?? '', /^Help › Ask\.\.\.$/m, `${app}'s Help menu has Ask...`);
  }
  assert.match(byId('cad:menu:help')!.text, /Help › What CAD Draft does/);
  assert.doesNotMatch(byId('cad:menu:help')!.text, /About TOMLIN OS/, 'CAD Draft\'s own Help menu, not the shared one');
  assert.match(byId('photoedit:menu:image')!.text, /^Image › Crop to selection$/m, 'Photo Editor\'s menus are lists of items made by functions');
  assert.ok(!INDEX.passages.some(p => p.app === 'tomlin' || p.app === 'printer'), 'apps switched off or hidden are left out');
});

test('the index: toolbar buttons, Keys lists, dialogs, CAD Draft\'s help and the README', () => {
  assert.match(byId('write:toolbar')!.text, /Bold \(Ctrl\+B\)/);
  assert.match(byId('photoedit:toolbar')!.text, /Undo \(Ctrl\+Z\)/, 'a btn(...) helper\'s label argument');
  assert.equal(byId('cad:keys')!.place, 'Help › Keys');
  assert.match(byId('cad:keys')!.text, /F3 snaps on and off/);
  assert.equal(byId('photoedit:keys')!.kind, 'keys', 'Photo Editor\'s Keys box');
  assert.match(byId('shortcuts:windows')!.text, /Snap the front window to the left or right half/);
  assert.equal(byId('cad:help:3')!.title, 'CAD Draft: Snaps');
  assert.match(byId('write:dialog:word-count')?.title ?? '', /Word count/);
  assert.match(byId('readme:what-your-hosting-needs')!.text, /shared web hosting/);
  assert.match(byId('readme:steps-cpanel')!.text, /public_html/, 'underscores kept');
  assert.ok(!INDEX.passages.some(p => /^Screenshots|^Licence|^Build from source/.test(p.title.replace(/^README: /, ''))), 'sections for developers left out');
  const kinds = new Set(INDEX.passages.map(p => p.kind));
  for (const k of ['menu', 'toolbar', 'labels', 'dialog', 'keys', 'help', 'readme']) assert.ok(kinds.has(k as never), k);
  assert.ok(INDEX.passages.length > 300, `${INDEX.passages.length} passages`);
  assert.equal(new Set(INDEX.passages.map(p => p.id)).size, INDEX.passages.length, 'ids unique');
});

// ---- The search ----

test('40 made-up questions across the apps find the right passage (top-1 and top-3 hit rates)', () => {
  const qs = JSON.parse(readFileSync(new URL('./fixtures/help-questions.json', import.meta.url), 'utf8')) as Array<{ q: string; from?: string; want: string[] }>;
  assert.equal(qs.length, 40);
  assert.ok(new Set(qs.map(q => q.from ?? '').concat(qs.flatMap(q => q.want.map(w => w.split(':')[0])))).size >= 10, 'across the apps');
  let top1 = 0;
  let top3 = 0;
  const misses: string[] = [];
  for (const x of qs) {
    for (const w of x.want) assert.ok(byId(w), `the fixture names a passage the index has: ${w}`);
    const ids = HELP.find(x.q, { app: x.from ?? null, letters: 100_000 }).map(p => p.id);
    if (x.want.includes(ids[0])) top1++;
    if (ids.slice(0, 3).some(id => x.want.includes(id))) top3++;
    else misses.push(`${x.q} => ${ids.slice(0, 3).join(', ') || 'nothing'}`);
  }
  console.log(`help search: top-1 ${top1}/40 (${(top1 / 0.4).toFixed(1)}%), top-3 ${top3}/40 (${(top3 / 0.4).toFixed(1)}%)${misses.length ? `\n  not in the top 3:\n  ${misses.join('\n  ')}` : ''}`);
  assert.ok(top1 >= 30, `top-1 ${top1}/40`);
  assert.ok(top3 >= 36, `top-3 ${top3}/40`);
});

test('nothing matches a question the help does not cover: the search says so (empty), and the prompt says to say so plainly', () => {
  assert.deepEqual(HELP.find('what is the capital of France'), []);
  assert.deepEqual(HELP.find('zzqv blorp'), []);
  assert.match(helpPrompt([], 'Write'), /say plainly that you did not find it in TOMLIN OS's help; never make up a menu/);
  assert.equal(helpPrompt([], null), '');
  const found = HELP.find('how do I undo in Write');
  const prompt = helpPrompt(found, 'Write');
  assert.match(prompt, /name the place as the passage gives it, with menus joined by ›, for example "Edit › Undo \(Ctrl\+Z\)"/);
  assert.match(prompt, /If none answers the question, say plainly that you did not find it/);
  assert.match(prompt, /\[1\] Write: the Edit menu\nPlace: Edit\nEdit › Undo \(Ctrl\+Z\)/);
});

test('passages are fitted to the room: never more letters than given, the first cut to fit when it alone is longer', () => {
  for (const letters of [300, 800, 2400]) {
    const found = HELP.find('how do I add page numbers to my document in Write', { letters });
    assert.ok(found.length >= 1);
    const size = found.reduce((n, p) => n + p.title.length + p.place.length + p.text.length + 16, 0);
    assert.ok(size <= letters + 40, `${size} letters for room ${letters}`);
  }
  assert.ok(HELP.find('crop a photo in Photo Editor', { most: 2, letters: 100_000 }).length <= 2);
  assert.deepEqual(HELP.find('crop a photo', { letters: 20 }), [], 'no room, nothing');
});

test('the words: stems, the same things folded, slips read as the nearest word, an app named or asked from counts', () => {
  assert.deepEqual(helpWords('Saving the pictures'), helpWords('saved picture'));
  assert.deepEqual(helpWords('a photo'), helpWords('a picture'), 'the same thing in other words');
  assert.deepEqual(helpWords('take it back'), ['undo']);
  assert.ok(helpWords('press Ctrl + Shift + V').includes('ctrl+shift+v'));
  assert.equal(HELP.find('how do I rotaet a photo')[0]?.id, 'photoedit:menu:image', 'a slip ("rotaet") still finds it');
  assert.equal(HELP.namedIn('how do I sort in Excel'), 'sheet');
  assert.equal(HELP.namedIn('write me a poem'), null, '"write" as a plain verb is not the app');
  assert.equal(HELP.namedIn('how do I undo in Write'), 'write');
  assert.equal(HELP.appOf('CAD Draft'), 'cad');
  assert.equal(HELP.find('undo', { app: 'photoedit' })[0].app, 'photoedit', 'the app asked from comes first');
  assert.equal(HELP.find('undo', { app: 'cad' })[0].app, 'cad');
  assert.ok(MIN_SCORE > 0);
});

test('a plain question goes with passages only when it reads as one about using TOMLIN OS', () => {
  assert.equal(asksForHelp('write me a poem about cats', HELP, null), false);
  assert.equal(asksForHelp('hello there', HELP, null), false);
  assert.equal(asksForHelp('how do I make a chart', HELP, null), true);
  assert.equal(asksForHelp('which key turns the grid on', HELP, null), true);
  assert.equal(asksForHelp('bold', HELP, 'write'), true, 'anything asked from a Help menu');
});

// ---- The Help tools ----

async function helpHost(over: Partial<ToolHost> = {}) {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const shown: Array<{ place: string; app: string | null }> = [];
  const host: ToolHost = {
    fs,
    apps: () => [{ id: 'write', title: 'Write' }, { id: 'cad', title: 'CAD Draft' }, { id: 'editor', title: 'Light Notes' }],
    frontApp: () => ({ id: 'editor', title: 'Light Notes', file: null }),
    openedFrom: () => 'write',
    openApp: async () => {},
    recycle: async () => [],
    help: async () => HELP,
    showMe: (place, app) => {
      shown.push({ place, app });
      return { ok: true, words: `Lit ${place}.` };
    },
    ...over,
  };
  const ctx: ToolContext = { host, signal: new AbortController().signal, readLimit: 3000 };
  return { host, ctx, shown };
}
const TOOLS = toolList();
const helpTool = (name: string) => TOOLS.find(t => t.name === name)!;

test('the Help group: search_help and show_me, both look tools (no card), offered to the browser models too', async () => {
  assert.deepEqual(GROUPS.at(-1)!.name, 'Help');
  assert.deepEqual(TOOLS.filter(t => t.group === 'Help').map(t => [t.name, t.kind]), [['search_help', 'look'], ['show_me', 'look']]);
  const { host } = await helpHost();
  const names = offeredTools(host, 'device').map(t => t.name);
  assert.ok(names.includes('search_help') && names.includes('show_me'));
});

test('search_help: the best passages fenced as data, fitted to the read limit, for the app asked from; plain words when nothing matches', async () => {
  const { ctx } = await helpHost();
  const out = await helpTool('search_help').run({ question: 'how do I undo' }, ctx);
  assert.equal(out.ok, true);
  assert.match(out.words, /naming the place as it is given \(for example Edit › Undo\)/);
  assert.match(out.data!.text, /^\[1\] Write: the Edit menu\nPlace: Edit\n/, 'Write (asked from) first');
  assert.ok(out.data!.text.length <= ctx.readLimit + 60);
  const cad = await helpTool('search_help').run({ question: 'how do I undo', app: 'CAD Draft' }, ctx);
  assert.match(cad.data!.text, /^\[1\] CAD Draft: /, 'an app named in the call');
  const none = await helpTool('search_help').run({ question: 'what is the capital of France' }, ctx);
  assert.equal(none.data, undefined);
  assert.match(none.words, /Nothing in TOMLIN OS's help matched .*Tell the person plainly that you did not find it/);
  const { ctx: bare } = await helpHost({ help: async () => null });
  assert.match((await helpTool('search_help').run({ question: 'undo' }, bare)).words, /cannot be searched on this copy/);
  await assert.rejects(helpTool('search_help').run({ question: 'undo', app: 'Nonesuch' }, ctx), /no app called "Nonesuch"/);
});

test('show_me: asks the host to light the place in the app asked from (or the one named); nothing is clicked', async () => {
  const { ctx, shown } = await helpHost();
  assert.match((await helpTool('show_me').run({ place: 'Edit › Undo' }, ctx)).words, /Lit Edit › Undo/);
  await helpTool('show_me').run({ place: 'Bold', app: 'cad' }, ctx);
  assert.deepEqual(shown, [{ place: 'Edit › Undo', app: 'write' }, { place: 'Bold', app: 'cad' }]);
  const { ctx: none } = await helpHost({ showMe: undefined });
  await assert.rejects(helpTool('show_me').run({ place: 'Edit' }, none), /Nothing can be shown here/);
  assert.deepEqual(placeParts('Edit › Undo (Ctrl+Z)'), ['Edit', 'Undo']);
  assert.deepEqual(placeParts('Format > Font > Bigger text'), ['Format', 'Font', 'Bigger text']);
  assert.deepEqual(placeParts('the Bold button'), ['Bold']);
  assert.deepEqual(placeParts('File › Save as...'), ['File', 'Save as']);
});

// ---- The Help model rule and Ask... ----

test('the Help model rule: Qwen 3.5 0.8B does not answer help; "Start help with" the help models offered, the one the device suits first', () => {
  const all = [TOO_SMALL_FOR_HELP, ...HELP_MODELS];
  assert.equal(startHelpWith('Qwen3.5-4B-q4f32_1-MLC', all, null), null);
  assert.equal(startHelpWith('gemma-2-2b-it-q4f32_1-MLC', all, null), null);
  assert.equal(startHelpWith(null, all, null), null, 'a linked runner or a service answers');
  assert.deepEqual(startHelpWith(TOO_SMALL_FOR_HELP, all, { phone: false, memoryGb: 16, maxInput: 9000, webgpu: true }), ['Qwen3.5-4B-q4f32_1-MLC', 'gemma-2-2b-it-q4f32_1-MLC']);
  assert.deepEqual(startHelpWith(TOO_SMALL_FOR_HELP, all, { phone: false, memoryGb: 4, maxInput: 9000, webgpu: true }), ['Qwen3.5-4B-q4f32_1-MLC', 'gemma-2-2b-it-q4f32_1-MLC'], 'a small device: still the 4B first (only a phone starts smaller)');
  assert.deepEqual(startHelpWith(TOO_SMALL_FOR_HELP, [TOO_SMALL_FOR_HELP], null), [], 'none offered: said so');
});

test('Ask...: Assistant reads "ask:<app>" as the app it was opened from', () => {
  assert.equal(askedApp('ask:write'), 'write');
  assert.equal(askedApp('ask:'), null);
  assert.equal(askedApp(undefined), undefined);
  assert.equal(askedApp('agents'), undefined);
});

// ---- Tools offered again each turn (the Phase 6 carry-over) ----

/** A scripted model in the text route that keeps the tool names it was offered each turn. */
function scripted(replies: string[], offered: string[][]): ToolModel {
  let at = 0;
  let n = 0;
  return {
    async turn(_system: string, _steps: Step[], tools: ToolDef[] | null, onText: (s: string) => void) {
      offered.push(tools ? tools.map(t => t.name) : []);
      const raw = replies[at++] ?? 'Done.';
      onText(textShown(raw));
      return { read: tools ? readText(raw, tools, () => `id_${++n}`) : { text: textShown(raw), calls: [], broken: null }, error: null };
    },
  };
}
const call = (name: string, args: object = {}) => `<tool_call>{"name":"${name}","arguments":${JSON.stringify(args)}}</tool_call>`;

test('a document opened by a call brings its tools into the same answer: the offered tools are worked out again each turn', async () => {
  let open = false;
  const look = (name: string, group: string, run: () => void = () => {}): ToolDef => ({
    name, group, kind: 'look', description: name, parameters: { type: 'object', properties: {} },
    run: async () => {
      run();
      return { ok: true, words: `${name} done.` };
    },
  });
  const groups: ToolGroup[] = [
    { name: 'Apps', tools: [look('open_report', 'Apps', () => (open = true))] },
    { name: 'Documents', tools: [look('make_heading', 'Documents')], offered: () => open },
  ];
  const { host, ctx } = await helpHost();
  const go = async (again: boolean) => {
    open = false;
    const offered: string[][] = [];
    const r = await runTools({
      model: scripted([call('open_report'), call('make_heading'), 'Opened it and made the title a heading.'], offered),
      tools: offeredTools(host, 'device', groups),
      offer: again ? () => offeredTools(host, 'device', groups) : undefined,
      ctx, system: 'SYS', history: [], question: 'open the report and make the title a heading', approve: async () => true,
    });
    return { r, offered };
  };
  const now = await go(true);
  assert.deepEqual(now.offered[0], ['open_report'], 'nothing open at first: no document tools');
  assert.deepEqual(now.offered[1], ['open_report', 'make_heading'], 'the turn after the opening call is offered them');
  assert.deepEqual(now.r.used, ['open_report', 'make_heading']);
  assert.equal(now.r.ended, 'answered');
  // Without being asked again (as before), the second half is a call to a tool not offered: it does not run.
  const before = await go(false);
  assert.deepEqual(before.r.used, ['open_report']);
});

test('the passages as shown: numbered, with their place', () => {
  assert.equal(passageBlock([{ id: 'a', app: 'write', kind: 'menu', place: 'Edit', title: 'Write: the Edit menu', text: 'Edit › Undo (Ctrl+Z)' }]), '[1] Write: the Edit menu\nPlace: Edit\nEdit › Undo (Ctrl+Z)');
});
