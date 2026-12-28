// The built-in AI engine, the tool run and the Assistant after the consultant audit (CA21-CA32): the loop detector
// leaves code alone, a <think> tag inside an answer stays, a failed engine import is tried again, Stop reaches a
// question still waiting its turn, three starts at once behave, a cut message says so, and a runner's answer cut at
// the length limit says so. A stand-in engine takes the graphics chip's place (Node has none). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IN_ANOTHER_TAB, loadWebllm, OnDevice, repeatCut, setEngineParts, setImporter, trimHistory, visibleText, type LoadableModel } from '../src/apps/assistant/engine.ts';
import { ToolAgent } from '../src/apps/aichat/toolrun.ts';
import type { ServiceApi } from '../src/net/service.ts';
import type { Agent } from '../src/apps/aichat/agent.ts';
import type { ToolHost } from '../src/ai/tools/types.ts';

// ---- Text helpers ----

test('CA28: only a <think> block that opens the reply is hidden; a tag mentioned later stays', () => {
  assert.equal(visibleText('<think>\nlet me see\n</think>\n\nThe answer is 4.'), 'The answer is 4.');
  assert.equal(visibleText('  \n<think>still thinking'), '', 'an open block at the start: nothing shown yet');
  const told = 'Qwen writes a <think> block first, then the answer.';
  assert.equal(visibleText(told), told);
  assert.equal(visibleText('Use <think>...</think> tags like this.'), 'Use <think>...</think> tags like this.');
  assert.equal(visibleText('<think>a</think>Then <think> is a tag.'), 'Then <think> is a tag.');
});

test('CA27: code with repeated lines in a fence is not taken for a loop', () => {
  const fn = (name: string) => `function ${name}() {\n  const element = document.getElementById('box');\n  element.style.color = 'blue';\n}`;
  const code = `Here are three functions.\n\n\`\`\`js\n${fn('a')}\n\n${fn('b')}\n\n${fn('c')}\n\`\`\`\n\nEach one turns the box blue.`;
  assert.equal(repeatCut(code), null);
  assert.equal(repeatCut(code.slice(0, code.lastIndexOf('```'))), null, 'nor while the fence is still being written');
  // Outside a fence, a dot inside a word does not end a sentence.
  const line = 'Call document.getElementById with the id of the box you want';
  assert.equal(repeatCut(`${line} first, then ${line} again, and ${line} at the end.`), null);
});

test('CA27: a real loop is still cut, after code too, and a chorus between verses still is not (D6)', () => {
  const s = 'Astronauts live there for six months at a time. ';
  assert.equal(repeatCut(`Intro here. ${s}${s}${s}`), `Intro here. ${s}`.trimEnd());
  const p = 'The ISS is a collaborative space station under the United Nations. It is the largest space station.';
  const before = 'Some code first.\n\n```\nx = 1\n```';
  assert.equal(repeatCut(`${before}\n\n${p}\n\n${p}\n\nThe`), `${before}\n\n${p}`);
  const chorus = 'Oh the rain comes down on the rice fields tonight\nand we dance in the yard till the morning light';
  assert.equal(repeatCut(`Verse one about the farm and the mango tree\n\n${chorus}\n\nVerse two about the jeepney into town\n\n${chorus}\n\nEnd`), null);
});

test('CA32: trimHistory says when the newest message was cut, and only then', () => {
  const cut = trimHistory([{ role: 'user', content: 'word '.repeat(5000) }], 10000);
  assert.equal(cut.cut, true);
  assert.ok(cut[1].content.length <= 10000);
  const whole = trimHistory([{ role: 'user', content: 'short' }], 10000);
  assert.equal(whole.cut, undefined);
  const older = trimHistory([{ role: 'user', content: 'x'.repeat(9000) }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'next' }], 5000);
  assert.equal(older.cut, undefined, 'older turns left out is not a cut message');
});

// ---- CA29: the engine library ----

test('CA29: a failed import of the engine library is tried again at the next start', async () => {
  let tries = 0;
  setImporter(async () => {
    tries++;
    if (tries === 1) throw new TypeError('Failed to fetch dynamically imported module');
    return { ok: true };
  });
  await assert.rejects(loadWebllm(), /Failed to fetch/);
  assert.deepEqual(await loadWebllm(), { ok: true });
  assert.deepEqual(await loadWebllm(), { ok: true });
  assert.equal(tries, 2, 'a good import is kept');
  setImporter(null);
});

// ---- The engine, with a stand-in ----

const log: string[] = [];
const tick = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const model = (id: string): LoadableModel => ({ id, lib: `${id}.wasm`, bytes: 1, vram: 1, context: 4096, overrides: {} });
const noProgress = () => undefined;
let held = false;
let answers = 0;
setEngineParts({
  async make(m) {
    log.push(`start ${m.id}`);
    await tick(10);
    if (m.id === 'bad') throw new Error('The model files are damaged.');
    let stopped = false;
    return {
      chat: { completions: { create: async () => {
        const n = ++answers;
        log.push(`answer ${n} begins`);
        stopped = false;
        return (async function* () {
          for (const word of ['Hello', ' there']) {
            if (stopped) break;
            await tick(8);
            yield { choices: [{ delta: { content: word } }] };
          }
          yield { choices: [], usage: { completion_tokens: 2 } };
        })();
      } } },
      interruptGenerate() {
        stopped = true;
      },
      async unload() {
        log.push(`stop ${m.id}`);
      },
    };
  },
  async forget() {},
  async claim() {
    if (held) return null;
    held = true;
    return () => {
      held = false;
    };
  },
});

test('CA30: Stop reaches a question still waiting for another app\'s answer: it is not written', async () => {
  log.length = 0;
  const a = new OnDevice();
  const b = new OnDevice();
  await a.load(model('m1'), noProgress);
  const first = a.ask([{ role: 'user', content: 'hi' }], () => undefined);
  const second = b.ask([{ role: 'user', content: 'hi' }], () => undefined);
  await tick(2);
  b.stop();
  const [ra, rb] = await Promise.all([first, second]);
  assert.equal(ra.text, 'Hello there', 'the other app\'s answer carries on');
  assert.equal(rb.stopped, true);
  assert.equal(rb.text, '');
  assert.equal(log.filter(l => l.endsWith('begins')).length, 1, log.join(' | '));
  // A later question from the same app is not stopped by the earlier Stop.
  const again = await b.ask([{ role: 'user', content: 'hi' }], () => undefined);
  assert.equal(again.text, 'Hello there');
  assert.equal(again.stopped, false);
  await a.unload();
  await b.unload();
});

test('CA32: an answer to a message that was cut says so (inputCut)', async () => {
  const a = new OnDevice();
  await a.load(model('m1'), noProgress);
  const r = await a.ask(trimHistory([{ role: 'user', content: 'word '.repeat(5000) }]), () => undefined);
  assert.equal(r.inputCut, true);
  const plain = await a.ask(trimHistory([{ role: 'user', content: 'hi' }]), () => undefined);
  assert.equal(plain.inputCut, false);
  await a.unload();
});

test('CA31: a start that fails with two others waiting: both go on, neither is told "another tab"', async () => {
  log.length = 0;
  const a = new OnDevice();
  const b = new OnDevice();
  const c = new OnDevice();
  const results = await Promise.allSettled([a.load(model('bad'), noProgress), b.load(model('m2'), noProgress), c.load(model('m3'), noProgress)]);
  assert.equal(results[0].status, 'rejected');
  for (const r of results.slice(1)) {
    const words = r.status === 'rejected' ? String((r.reason as Error).message) : '';
    assert.notEqual(words, IN_ANOTHER_TAB);
    assert.equal(r.status, 'fulfilled', words);
  }
  assert.ok(OnDevice.running(), 'a model runs');
  await a.unload();
  await b.unload();
  await c.unload();
  assert.equal(held, false, 'the claim is given back');
});

// ---- CA22: the Local runner's tool run ----

test('CA22: a Local runner tool run cut at the length limit says so', async () => {
  const api = {
    async stream(_op: string, _body: unknown, onLine: (line: Record<string, unknown>) => void) {
      onLine({ t: 'The first part of a long answer' });
      onLine({ done: true, model: 'Local runner: m', in: 1, out: 1, cost: 0, stop: 'max_tokens', spent: null, cap: 0, calls: [] });
      return { unreadable: 0 };
    },
    async get() {
      throw new Error('not here');
    },
    async post() {
      throw new Error('not here');
    },
  } as unknown as ServiceApi;
  const host = {
    fs: null, apps: () => [], frontApp: () => null, openedFrom: () => null, openApp: async () => undefined,
    recycle: async () => [], documents: () => [], help: async () => [],
  } as unknown as ToolHost;
  const plain = { id: 'localrunner', maxInput: async () => 10000, ask: async () => { throw new Error('not used'); }, stop() {} } as unknown as Agent;
  const agent = new ToolAgent('localrunner', 'runner', {
    api, ai: new OnDevice(), host, plain, unlocked: async () => undefined,
    view: { step() {}, card: async () => false },
  });
  const r = await agent.ask([{ role: 'user', content: 'Tell me a long story' }], () => undefined, { short: false, soFar: () => '' });
  assert.equal(r.text, 'The first part of a long answer');
  assert.match(r.note ?? '', /length limit/);
});
