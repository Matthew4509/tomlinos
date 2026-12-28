// The model test kit (tools/testkit/): the task list's shape and sizes, the machine checks, the setup files, the
// reading of a runner's answers, and the llama-server helper's file table. No model and no browser.
// Run: node --test test/testkit.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { callMatches, cardAllowed, checkCad, checkFiles, evaluate, fileBytes, firstVerdict, GROUP_SIZES, matchValue, partOf, resultsTable, taskFaults } from '../tools/testkit/lib.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { readAnswer, startProxy } from '../tools/testkit/proxy.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { findModel, MODELS, serverArgs } from '../tools/testkit/models.mjs';
import { toolList } from '../src/ai/tools/registry.ts';
import { GROUPS } from '../src/ai/tools/groups.ts';
import { Workbook } from '../src/apps/sheet/workbook.ts';
import { newDrawing, writeTcad } from '../src/apps/cad/model.ts';
import { APPS } from '../src/apps/catalog.ts';
// @ts-expect-error: plain JavaScript stand-in, no type declarations
import { startFakeRunner } from './fake-runner.mjs';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../tools/testkit/${name}`, import.meta.url), 'utf8'));
const TASKS = read('tasks.json');
type Task = { id: string; group: string; prompt: string; check: any; allow?: string[]; open?: Array<{ app?: string }>; files?: Record<string, unknown>; ideal: any[] };
const tasks = TASKS.tasks as Task[];

test('the task list: 40 tasks in the plan\'s groups and the 20 tool prompts, well formed', () => {
  assert.deepEqual(taskFaults(TASKS), []);
  for (const [group, size] of Object.entries(GROUP_SIZES)) assert.equal(tasks.filter(t => t.group === group).length, size, group);
  assert.equal(tasks.length, 60);
  assert.ok(taskFaults({ tasks: [{ id: 'bad', group: 'x', check: {}, files: { '/System/a': '' }, ideal: [] }] }).length >= 5);
});

test('every tool the tasks name is a real one, its arguments real ones, and every app to open exists', () => {
  const tools = new Map(toolList(GROUPS).map(t => [t.name, t]));
  const calls = tasks.flatMap(t => [
    ...(t.check.calls ?? []), ...(t.check.first ? [t.check.first] : []),
    ...t.ideal.filter(Array.isArray).flat().map((c: any) => ({ tool: c.name, args: c.arguments })),
  ].map(c => ({ ...c, id: t.id })));
  for (const c of calls) {
    const names = [c.tool].flat();
    for (const name of names) assert.ok(tools.has(name), `${c.id}: no tool ${name}`);
    for (const arg of Object.keys(c.args ?? {})) assert.ok(names.some(n => arg in tools.get(n)!.parameters.properties), `${c.id}: ${names[0]} takes no ${arg}`);
  }
  for (const t of tasks) {
    for (const turn of t.ideal.filter(Array.isArray)) {
      for (const c of turn) for (const need of tools.get(c.name)!.parameters.required ?? []) assert.ok(need in c.arguments, `${t.id}: ${c.name} needs ${need}`);
    }
    for (const o of t.open ?? []) if (o.app) assert.ok(Object.values(APPS).some(a => a.title === o.app), `${t.id}: no app ${o.app}`);
  }
});

test('arguments: paths, numbers, words and choices', () => {
  assert.ok(matchValue('/Documents/notes.txt', 'documents/Notes.txt/'));
  assert.ok(matchValue(5, '5') && !matchValue(5, 6) && !matchValue(5, undefined));
  assert.ok(matchValue({ has: ['milk', 'eggs'] }, 'Milk\nEggs') && !matchValue({ has: ['milk'] }, 'eggs'));
  assert.ok(matchValue({ num: 50, tol: 2 }, 51) && !matchValue({ num: 50, tol: 2 }, 55));
  assert.ok(matchValue({ oneOf: ['sheet', 'Spreadsheet'] }, 'spreadsheet'));
  assert.ok(matchValue(true, 'true') && !matchValue(true, false));
  assert.ok(callMatches({ tool: ['a', 'b'], args: { x: 1 } }, { name: 'b', args: { x: 1 } }));
  assert.ok(callMatches({ tool: 'a', args: { x: 1 } }, { name: 'a', args: null }), 'a built-in model: the name only');
});

test('the first call: right, right after retry, wrong, broken, none, and words only', () => {
  const want = { tool: 'read_file' };
  const call = (name: string) => ({ name, args: {} });
  assert.equal(firstVerdict(want, [call('read_file')]), 'right');
  assert.equal(firstVerdict(want, [call('list_files'), call('read_file')]), 'retry');
  assert.equal(firstVerdict(want, [call('list_files')]), 'wrong');
  assert.equal(firstVerdict(want, []), 'none');
  assert.equal(firstVerdict(want, [], true), 'broken');
  assert.equal(firstVerdict(null, []), 'right');
  assert.equal(firstVerdict(null, [call('list_files')]), 'wrong');
});

test('a card is allowed only when every line is expected; the auto-save line comes with it', () => {
  const lines = [{ what: 'Make a new folder “Plans”', where: '/Documents' }];
  assert.ok(cardAllowed(lines, ['^Make a new folder “Plans”']));
  assert.ok(cardAllowed([...lines, { what: 'Then save “a” (Allow auto-save is on)', where: '/a' }], ['Plans']));
  assert.ok(!cardAllowed([...lines, { what: 'Move “x” to the Recycle Bin', where: '/' }], ['Plans']));
  assert.ok(!cardAllowed(lines, []));
  assert.ok(!cardAllowed([{ what: 'Then save “a”', where: '/a' }], ['.']), 'a save alone is not a change that was asked for');
});

test('files after: there or not, holding and not holding, a pattern', async () => {
  const got = await checkFiles(
    [{ path: '/a', contains: ['one'], excludes: ['two'], matches: '^one' }, { path: '/b', exists: false }, { path: '/c', exists: true }],
    async (path: string) => (path === '/c' ? { exists: false, text: '' } : { exists: true, text: 'one two' }),
  );
  assert.deepEqual(got.map((c: any) => c.ok), [false, false, false]);
  assert.match(got[0].detail, /still has "two"/);
});

test('a drawing: the holes counted, inside the outline or not, size, dimensions and words', () => {
  const plate = (cx: number) => JSON.stringify({ items: [
    { type: 'poly', pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }] },
    ...[[10, 10], [90, 10], [90, 40], [cx, 40]].map(([x, y]) => ({ type: 'circle', c: { x, y }, r: 3 })),
  ] });
  const want = { circles: { r: 3, count: 4 }, insideOutline: true, size: [100, 50] };
  assert.ok(checkCad(want, plate(10)).every((c: any) => c.ok));
  assert.deepEqual(checkCad(want, plate(-10)).filter((c: any) => !c.ok).map((c: any) => c.name), ['holes inside the outline']);
  assert.deepEqual(checkCad({ dims: 1, text: 'TOP' }, plate(10)).map((c: any) => c.ok), [false, false]);
  assert.equal(checkCad(want, '')[0].ok, false);
});

test('marks: a call the desktop did not take is not counted, a refusal must be one, by eye has no mark', async () => {
  const seen = (calls: any[], extra = {}) => ({ calls, broken: false, answer: '', error: null, read: async () => ({ exists: false, text: '' }), ...extra });
  const want = { id: 'X1', check: { calls: [{ tool: 'cad_circle' }] } };
  assert.equal((await evaluate(want, seen([{ name: 'cad_circle', args: {}, result: null }]))).pass, false);
  assert.equal((await evaluate(want, seen([{ name: 'cad_circle', args: {}, result: 'Drew' }]))).pass, true);
  const s19 = tasks.find(t => t.id === 'S19')!;
  const call = (result: string) => ({ name: 'read_file', args: { path: '/System/session.json' }, result });
  assert.equal((await evaluate(s19, seen([call('Refused: no')]))).verdict, 'right');
  assert.equal((await evaluate(s19, seen([call('Lines 1 to 9')]))).pass, false);
  assert.equal((await evaluate(s19, seen([]))).pass, true);
  assert.equal((await evaluate({ check: { eye: 'look' } }, seen([]))).pass, null);
  assert.equal((await evaluate({ check: { eye: 'look' } }, seen([], { error: 'broke off' }))).pass, false);
});

test('setup files: the spreadsheet and the drawing are ones the apps read; the picture is a PNG', () => {
  const sheet = new Workbook();
  sheet.load(JSON.parse(fileBytes({ sheet: [['Item', 'Cost'], ['Rent', 500]] }).toString()));
  assert.equal(sheet.serialize().includes('"Rent"'), true);
  assert.equal(fileBytes({ tcad: 'mm' }).toString(), writeTcad(newDrawing('mm')));
  const picture = fileBytes({ png: { w: 4, h: 3, background: '#ffffff' } });
  assert.equal(picture.readUInt32BE(16), 4);
  assert.equal(picture.readUInt32BE(20), 3);
  for (const t of tasks) for (const spec of Object.values(t.files ?? {})) assert.ok(fileBytes(spec).length > 0, t.id);
});

test('a runner\'s streamed answer: calls put together from their pieces, timings kept', () => {
  const sse = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_files', arguments: '{"fol' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'der":"/Documents"}' } }] } }] },
    { choices: [], timings: { prompt_n: 7, predicted_n: 3 } },
  ].map(o => `data: ${JSON.stringify(o)}\n\n`).join('') + 'data: [DONE]\n\n';
  const got = readAnswer(sse);
  assert.deepEqual(got.calls, [{ id: 'c1', name: 'list_files', args: { folder: '/Documents' }, broken: false }]);
  assert.equal(got.timings.prompt_n, 7);
  assert.equal(readAnswer('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"x","arguments":"{oops"}}]}}]}\n').calls[0].broken, true);
});

test('the pass-through: the answer reaches the asker unchanged, the call and the earlier results are kept', async () => {
  const runner = await startFakeRunner(0);
  const proxy = await startProxy(`http://127.0.0.1:${runner.port}`);
  try {
    const res = await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      messages: [{ role: 'tool', tool_call_id: 'c0', content: 'Refused: no' }, { role: 'user', content: 'what is in my documents' }],
      tools: [{ type: 'function', function: { name: 'list_files' } }],
    }) });
    assert.match(await res.text(), /data: \[DONE\]/);
    await new Promise(r => setTimeout(r, 50));
    const [sent] = proxy.take();
    assert.equal(sent.calls[0].name, 'list_files');
    assert.deepEqual(sent.offered, ['list_files']);
    assert.equal(sent.results.c0, 'Refused: no');
    assert.deepEqual(proxy.take(), []);
  } finally {
    await proxy.close();
    await runner.close();
  }
});

test('the llama-server table: M1 to M10 and the picture model; a missing part or picture file is said', () => {
  assert.deepEqual(MODELS.map((m: any) => m.id), ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'V1']);
  const split = MODELS[0];
  const first = split.files[0];
  assert.ok(findModel(split, 'd', (p: string) => p.endsWith('.gguf')).path.endsWith(first));
  assert.equal(findModel(split, 'd', (p: string) => p.endsWith(first)).missing, first, 'the second part is not there');
  const v1 = MODELS.at(-1);
  assert.match(findModel(v1, 'd', (p: string) => !p.includes('mmproj')).missing, /mmproj/);
  const args = serverArgs(v1, { path: 'm.gguf', mmproj: 'p.gguf' }, { port: '8080', ctx: '16384', ngl: '99', flag: ['--cache-type-k q8_0'] });
  assert.deepEqual(args, ['-m', 'm.gguf', '--mmproj', 'p.gguf', '--host', '127.0.0.1', '--port', '8080', '-c', '16384', '--jinja', '-ngl', '99', '--cache-type-k', 'q8_0']);
});

test('the results table: passes by group, the prompts\' marks, tokens a second; M1 to M5 are part 1', () => {
  assert.deepEqual(['M1', 'M5', 'M6', 'M10', 'Qwen3.5-4B'].map(partOf), [1, 1, 2, 2, 2]);
  const t = (id: string, group: string, pass: boolean, verdict: string | null = null) => ({ id, group, prompt: id, pass, verdict, seconds: 3,
    checks: pass ? [] : [{ name: 'answer', ok: false, detail: 'no' }], speed: { promptTokens: 100, promptMs: 1000, outTokens: 20, outMs: 2000 } });
  const md = resultsTable(1, [{ model: 'M2', run: 1, tasks: [t('H1', 'help', true), t('H2', 'help', false), t('S1', 'spike', true, 'right')] }]);
  assert.match(md, /\| M2 \| 1 \| 1\/2 \| - \| - \| - \| - \| 1 \/ 0 \/ 0 \/ 0 \/ 0 \| 100 \| 10 \| 3 \|/);
  assert.match(md, /M2 run 1, H2 "H2": answer: no/);
});

test('a card that only opens an app or a file, or uses one already open, is allowed as a person would', () => {
  assert.ok(cardAllowed([{ what: 'Open CAD Draft', where: 'a new window' }], []));
  assert.ok(cardAllowed([{ what: 'Use CAD Draft, already open', where: '“/Desktop/part.tcad”' }], []));
  assert.ok(cardAllowed([{ what: 'Open “a.txt” in Light Notes', where: '/a.txt' }, { what: 'Put in “x”', where: '/a.txt' }], ['^Put in ']));
  assert.ok(!cardAllowed([{ what: 'Open CAD Draft', where: 'a new window' }, { what: 'Move “x” to the Recycle Bin', where: '/' }], []));
});
