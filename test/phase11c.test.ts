// Faults found by the first runs with real models, each checked with stand-ins: a question carries only the tools it
// needs (the rest added by an open document or use_tools); the saved AI chats are never search results; an answer's
// Markdown is shown formatted and nothing in it is ever HTML; CAD holes are measured from a rectangle in the drawing.
// Run: node --test test/phase11c.test.ts
import { StandInElement, StandInText } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offeredTools, toolList } from '../src/ai/tools/registry.ts';
import { GROUPS } from '../src/ai/tools/groups.ts';
import { TOOL_SETS } from '../src/ai/tools/groups/more.ts';
import { grammarSchema, readText } from '../src/ai/tools/forms.ts';
import { runTools, type ToolModel } from '../src/ai/tools/run.ts';
import type { Args, ToolContext, ToolDef, ToolHost } from '../src/ai/tools/types.ts';
import type { DocSurface } from '../src/ai/tools/surfaces.ts';
import { markdownNodes } from '../src/apps/aichat/markdown.ts';
import { cadSurface, type CadHooks } from '../src/apps/cad/ai-jobs.ts';
import { newDrawing, type Ent } from '../src/apps/cad/model.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';

const tool = (name: string) => toolList().find(t => t.name === name)!;
const names = (tools: ToolDef[]) => tools.map(t => t.name);
const groupsIn = (tools: ToolDef[]) => [...new Set(tools.map(t => t.group))];
const doc = (kind: string, app: string) => ({ kind, app, editable: true, path: () => null, name: () => 'x' }) as unknown as DocSurface;

async function desktop(docs: DocSurface[] = []) {
  const fs = new FileSystem(new MemoryStore());
  await fs.list('/');
  const host: ToolHost = {
    fs, apps: () => [{ id: 'cad', title: 'CAD Draft' }], frontApp: () => null, openedFrom: () => null,
    openApp: async () => {}, recycle: async () => [], documents: () => docs,
  };
  const ctx = (): ToolContext => ({ host, signal: new AbortController().signal, readLimit: 4000, asked: new Set() });
  return { fs, host, ctx };
}

// ---- The tool list --------------------------------------------------------------------------------------------------

const CORE = ['Apps', 'Files', 'New picture', 'More tools', 'Help'];

test('with nothing open every model is offered the core tools only, a fraction of the whole list', async () => {
  const { host } = await desktop();
  for (const room of ['runner', 'device'] as const) assert.deepEqual(groupsIn(offeredTools(host, room)), CORE);
  const size = (tools: ToolDef[]) => JSON.stringify(tools.map(t => [t.name, t.description, t.parameters])).length;
  assert.ok(size(offeredTools(host, 'runner')) < size(toolList()) / 4, 'under a quarter of the whole list');
  assert.deepEqual(Object.values(TOOL_SETS).sort(), GROUPS.filter(g => g.offered).map(g => g.name).sort(), 'use_tools can ask for every group left out');
});

test('an open document adds its group after the core, which keeps its place; a chat keeps the order groups came in', async () => {
  const docs: DocSurface[] = [];
  const { host } = await desktop(docs);
  const order: string[] = [];
  const nothing = names(offeredTools(host, 'runner', GROUPS, new Set(), order));
  docs.push(doc('cad', 'cad'));
  const cad = names(offeredTools(host, 'runner', GROUPS, new Set(), order));
  assert.deepEqual(cad.slice(0, nothing.length), nothing, 'the start of the list is the same');
  // A picture opened later comes after the drawing tools, though Images is listed before CAD.
  docs.unshift(doc('image', 'photoedit'));
  const both = offeredTools(host, 'runner', GROUPS, new Set(), order);
  assert.deepEqual(groupsIn(both), [...CORE, 'CAD', 'Images']);
  assert.deepEqual(names(both).slice(0, cad.length), cad);
  // Closed again: a new job leaves them out.
  docs.length = 0;
  assert.deepEqual(names(offeredTools(host, 'runner', GROUPS, new Set(), order)), nothing);
});

test('a group offered in a job stays for the rest of it, the document closed or not', async () => {
  const docs = [doc('cad', 'cad')];
  const { host } = await desktop(docs);
  const asked = new Set<string>();
  offeredTools(host, 'runner', GROUPS, asked);
  docs.length = 0;
  assert.ok(names(offeredTools(host, 'runner', GROUPS, asked)).includes('cad_rect'));
});

test('use_tools: the next turn of the same job is offered the group; no card; another kind of name is refused', async () => {
  const { host, ctx } = await desktop();
  const c = ctx();
  const offered: string[][] = [];
  const replies = ['<tool_call>{"name":"use_tools","arguments":{"kind":"drawings"}}</tool_call>', 'Done.'];
  let n = 0;
  const model: ToolModel = {
    async turn(_system, _steps, tools) {
      offered.push(names(tools ?? []));
      return { read: readText(replies[n++], tools ?? [], () => 'c1'), error: null };
    },
  };
  const offer = () => offeredTools(host, 'device', GROUPS, c.asked);
  const r = await runTools({ model, tools: offer(), offer, ctx: c, system: 'S', history: [], question: 'q', approve: async () => assert.fail('no card') });
  assert.equal(r.ended, 'answered');
  assert.ok(!offered[0].includes('cad_rect') && offered[1].includes('cad_rect'));
  assert.deepEqual(offered[1].slice(0, offered[0].length), offered[0]);
  await assert.rejects(tool('use_tools').run({ kind: 'System' }, ctx()), /There are no such tools/);
  // A tool not offered yet, called anyway, is not run, and the words say how to get it.
  assert.match(readText('<tool_call>{"name":"cad_rect","arguments":{"width":1,"height":1}}</tool_call>', offeredTools(host, 'device'), () => 'c2').broken!, /call use_tools first/);
});

test('the grammar route\'s schema is built from the offered list only', async () => {
  const { host } = await desktop();
  const offered = offeredTools(host, 'device');
  const schema = grammarSchema(offered) as { anyOf: Array<{ properties: { tool?: { enum: string[] } } }> };
  assert.deepEqual(schema.anyOf.slice(1).map(a => a.properties.tool!.enum[0]), names(offered));
});

// ---- Searching ------------------------------------------------------------------------------------------------------

test('find_files never gives a saved AI chat, by name or by what is in it; list_files still lists them', async () => {
  const { fs, ctx } = await desktop();
  await fs.ensureFolder('/Documents/AI chats');
  await fs.writeText('/Documents/AI chats/my letter to the bank.md', '### You\nfind my letter to the bank');
  await fs.writeText('/Documents/bank.txt', 'Dear bank, here is my letter.');
  for (const args of [{ words: 'letter', look_inside: true }, { words: 'bank', folder: '/documents', look_inside: true }, { words: 'chats' }] as Args[]) {
    const out = await tool('find_files').run(args, ctx());
    assert.ok(!/AI chats/.test(out.data?.text ?? ''), `${JSON.stringify(args)}: ${out.data?.text}`);
  }
  assert.match((await tool('find_files').run({ words: 'letter', look_inside: true }, ctx())).data!.text, /\/Documents\/bank\.txt/);
  const inside = await tool('find_files').run({ words: 'letter', folder: '/Documents/AI chats' }, ctx());
  assert.ok(!inside.data && /not searched/.test(inside.words));
  assert.match((await tool('list_files').run({ folder: '/Documents/AI chats' }, ctx())).data!.text, /my letter to the bank\.md/);
});

// ---- Formatted answers ----------------------------------------------------------------------------------------------

/** An element as a short line: tag[attrs](children). */
function shape(node: unknown): string {
  if (node instanceof StandInText) return JSON.stringify(node.textContent);
  const el = node as StandInElement;
  const attrs = ['class', 'start'].map(a => el.getAttribute(a)).filter(Boolean).join(' ');
  return `${el.tagName.toLowerCase()}${attrs ? `[${attrs}]` : ''}(${el.kids.map(shape).join(' ')})`;
}
const shown = (text: string) => markdownNodes(text).map(shape).join(' ');

test('Markdown: bold, italics, code, code blocks, lists, headings as bold lines', () => {
  assert.equal(shown('**Canberra** is *the* capital, not `Syd*ney*`.'), 'p(strong("Canberra") " is " em("the") " capital, not " code("Syd*ney*") ".")');
  assert.equal(shown('## Steps ##\n1. One\n2. **Two**\n\n- a\n  - b'), 'p[md-heading](strong("Steps")) ol(li("One") li(strong("Two"))) ul(li("a") li[md-sub]("b"))');
  assert.equal(shown('```js\nconst a = **1**;\n```\nafter'), 'pre(code("const a = **1**;")) p("after")');
  assert.equal(shown('```\nstill being written'), 'pre(code("still being written"))');
  assert.equal(shown('3. three\nline two\nstill'), 'ol[3](li("three")) p("line two" "\\n" "still")');
});

test('Markdown leaves sums, file names and unmatched marks as written', () => {
  for (const text of ['2 * 3 * 4 = 24', 'my_file_name.txt', 'a ** b', '*open', '5*4 and 6*7', 'C:\\Users']) {
    assert.equal(markdownNodes(text)[0].textContent, text, text);
    assert.ok(!/strong|em\(/.test(shown(text)), shown(text));
  }
  const long = '*a '.repeat(20_000);
  const from = Date.now();
  markdownNodes(long);
  assert.ok(Date.now() - from < 2000, 'unmatched marks do not slow it down');
});

test('nothing a model writes becomes HTML: only the named elements are made, and markup stays as letters', () => {
  const evil = '<img src=x onerror=alert(1)> **<script>alert(2)</script>** [go](javascript:alert(3))\n- <iframe srcdoc="x">\n# <style>*{}</style>\n```<svg onload=x>\n<a href=x>\n```';
  const tags = new Set<string>();
  let text = '';
  const walk = (node: unknown) => {
    if (node instanceof StandInText) return void (text += node.textContent);
    const el = node as StandInElement;
    tags.add(el.tagName.toLowerCase());
    for (const a of ['href', 'src', 'srcdoc', 'onerror', 'onload', 'style']) assert.equal(el.getAttribute(a), null);
    el.kids.forEach(walk);
  };
  markdownNodes(evil).forEach(walk);
  for (const t of tags) assert.ok(['p', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li'].includes(t), t);
  for (const part of ['<img src=x onerror=alert(1)>', '<script>alert(2)</script>', '[go](javascript:alert(3))', '<iframe srcdoc="x">', '<a href=x>']) assert.ok(text.includes(part), part);
});

// ---- CAD: holes from the plate --------------------------------------------------------------------------------------

function cadWindow() {
  const drawing = newDrawing('mm');
  let id = 1;
  const hooks: CadHooks = {
    name: () => 'Drawing', path: () => null, saved: () => false, undoSteps: () => 0, drawing: () => drawing,
    change(edit) {
      drawing.ents = [...drawing.ents, ...edit.add.map(a => ({ ...a.shape, id: id++, layer: a.layer }) as Ent)];
    },
  };
  return { surface: cadSurface(hooks), circles: () => drawing.ents.flatMap(e => (e.type === 'circle' ? [[e.c.x, e.c.y]] : [])) };
}

/** One card: every card line, then every run, with the same arguments objects. */
async function card(c: ToolContext, ...calls: Array<[string, Args]>): Promise<string[]> {
  const lines: string[] = [];
  for (const [name, args] of calls) lines.push((await tool(name).describe!(args, c)).what);
  for (const [name, args] of calls) assert.ok((await tool(name).run(args, c)).ok, name);
  return lines;
}

test('a plate drawn by its centre: holes "from the corners" land in it, whatever corner the model supposes', async () => {
  const centred = [[-40, -15], [40, -15], [40, 15], [-40, 15]];
  for (const extra of [{}, { width: 100, height: 50 }, { x: 0, y: 0, width: 100, height: 50 }] as Args[]) {
    const w = cadWindow();
    const { ctx } = await desktop([w.surface]);
    const lines = await card(ctx(), ['cad_rect', { width: 100, height: 50, at: 'centre' }], ['cad_hole_pattern', { diameter: 6, inset: 10, ...extra }]);
    assert.deepEqual(w.circles(), centred, JSON.stringify(extra));
    assert.match(lines[1], /rectangle drawn on this card \(100 x 50 mm from -50, -25\)/);
  }
});

test('of several rectangles the last is meant; width, height and x y pick another', async () => {
  const w = cadWindow();
  const { ctx } = await desktop([w.surface]);
  await card(ctx(), ['cad_rect', { width: 100, height: 50 }]);
  await card(ctx(), ['cad_rect', { width: 100, height: 50, x: 200 }]);
  await card(ctx(), ['cad_rect', { width: 20, height: 20, x: 400 }]);
  const where = async (args: Args) => (await tool('cad_hole_pattern').describe!({ diameter: 2, inset: 5, ...args }, ctx())).what;
  assert.match(await where({}), /of the last rectangle drawn \(20 x 20 mm from 400, 0\)/);
  assert.match(await where({ width: 100, height: 50 }), /of the rectangle already drawn \(100 x 50 mm from 200, 0\)/);
  assert.match(await where({ width: 100, height: 50, x: 0, y: 0 }), /of the rectangle already drawn \(100 x 50 mm from 0, 0\)/);
});
