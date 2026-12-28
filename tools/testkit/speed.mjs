// The built-in models' reading and writing speeds in a real Chrome with its window kept in sight, each median of 3 runs,
// then the chunk sweep (prefill_chunk_size). WebLLM's own figures, read in the page; no code of TOMLIN OS is changed.
// A model not yet in this browser profile is downloaded from Hugging Face the first time (about 0.45, 1.5 and 2.4 GB).
//   node tools/testkit/speed.mjs [--models 0.8b,2b,4b] [--chunks 16,64,128,256,0] [--runs 3] [--label "my PC"]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { AWAKE_ARGS, ROOT, findChrome, startDesktopServer } from './desk.mjs';
import { median } from './lib.mjs';

export const SPEED_MODELS = {
  '0.8b': { name: 'Qwen 3.5 0.8B', id: 'Qwen3.5-0.8B-q4f32_1-MLC', rev: '4ed017713f04c91ffe55a9dca8c7ac853c41314d' },
  '2b': { name: 'Gemma 2 2B', id: 'gemma-2-2b-it-q4f32_1-MLC', rev: '5389274865dee69fc1c0f44af37990d933fb4c47' },
  '4b': { name: 'Qwen 3.5 4B', id: 'Qwen3.5-4B-q4f32_1-MLC', rev: 'ce39652c7b493d59331e40ef9c7a87de5a47abe3' },
};

/** Runs in the page: one model at one chunk size, `runs` long reads and writes. */
async function measure({ id, rev, chunk, runs }) {
  const gemma = id.startsWith('gemma');
  const over = { context_window_size: 4096, ...(gemma ? {} : { max_history_size: 1 }), ...(chunk ? { prefill_chunk_size: chunk } : {}) };
  const libs = 'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/025bcaf3780fa8254f5e5efd3bfea0a5397248f4/web-llm-models/v0_2_84/base/';
  const webllm = await import(new URL('vendor/webllm.js', location.href).href);
  const t0 = performance.now();
  const engine = await webllm.CreateMLCEngine(id, { appConfig: { model_list: [{ model: `https://huggingface.co/mlc-ai/${id}/resolve/${rev}/`,
    model_id: id, model_lib: `${libs}${id.replace('-MLC', '')}_cs1k-webgpu.wasm`, overrides: over }] } }, over);
  const loadSeconds = (performance.now() - t0) / 1000;
  const long = 'The library opens at nine and closes at five, except on Fridays when it stays open late. '.repeat(60) + '\nSay OK.';
  const write = 'Write about 200 words on why people bake their own bread. Plain sentences.';
  let hidden = false;
  const ask = async (text, max) => {
    await engine.resetChat();
    const r = await engine.chat.completions.create({ messages: [{ role: 'user', content: text }], max_tokens: max, temperature: 0, seed: 42,
      ...(gemma ? {} : { extra_body: { enable_thinking: false } }) });
    hidden ||= document.visibilityState !== 'visible';
    const u = r.usage;
    return { read: u.extra.prefill_tokens_per_s, firstWord: u.extra.time_to_first_token_s, write: u.extra.decode_tokens_per_s };
  };
  try {
    await ask(write, 20); // warm-up, not counted
    const reads = [];
    const writes = [];
    for (let i = 0; i < runs; i++) {
      reads.push(await ask(long, 8));
      writes.push(await ask(write, 256));
    }
    return { loadSeconds, hidden, read: reads.map(r => r.read), firstWord: reads.map(r => r.firstWord), write: writes.map(r => r.write) };
  } finally {
    await engine.unload().catch(() => {});
  }
}

const round = n => (n === null || n === undefined ? '-' : n >= 100 ? Math.round(n) : +n.toFixed(1));
const all = list => list.map(round).join(' / ');

export async function runSpeed(o, hooks = {}) {
  const models = o.models.split(',').map(k => {
    const m = SPEED_MODELS[k.trim().toLowerCase()];
    if (!m) throw new Error(`Unknown model ${k}. They are ${Object.keys(SPEED_MODELS).join(', ')}.`);
    return m;
  });
  const chunks = o.chunks.split(',').map(Number);
  const runs = Math.max(1, Number(o.runs) || 3);
  const outDir = resolve(o.out ?? join(ROOT, 'TESTS-2026-MOE'));
  mkdirSync(outDir, { recursive: true });
  const server = await startDesktopServer({ php: o.php, port: Number(o.port) });
  let context;
  try {
    context = await chromium.launchPersistentContext(join(outDir, 'chrome-profile'), {
      executablePath: findChrome(o.chrome), headless: !!o.headless, args: [...AWAKE_ARGS, '--window-size=1100,800'], viewport: { width: 1000, height: 650 } });
    await hooks.prepare?.(context);
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(server.url);
    await page.bringToFront();
    const gpu = await page.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter();
      return a ? { name: [a.info?.vendor, a.info?.architecture, a.info?.description].filter(Boolean).join(' '), f16: a.features.has('shader-f16') } : null;
    });
    if (!gpu) throw new Error('This browser has no WebGPU here, so the built-in models cannot run.');
    // What the app itself uses: 16 on a card without shader-f16, else the model's own.
    const appChunk = gpu.f16 ? 0 : 16;
    const lines = [`# Browser speeds: ${o.label}`, '', `Graphics: ${gpu.name || 'not named'}; shader-f16 ${gpu.f16 ? 'yes' : 'no'}; Chrome ${context.browser()?.version() ?? ''}; ${runs} runs each.`,
      'Tokens a second. "own" is the model\'s own chunk size.', '',
      '## The app\'s settings', '', '| Model | Chunk | Load s | Read, each run | Write, each run | Median read | Median write | First word s | Notes |', '|---|---|---|---|---|---|---|---|---|'];
    const sweep = ['', '## Chunk sweep (median read / write)', '', `| Model | ${chunks.map(c => c || 'own').join(' | ')} |`, `|---|${chunks.map(() => '---').join('|')}|`];
    const file = join(outDir, `SPEED-${o.label.replace(/[^A-Za-z0-9._-]+/g, '-')}.md`);
    const save = () => writeFileSync(file, [...lines, ...sweep, ''].join('\n'));
    for (const m of models) {
      const got = new Map();
      const run = async chunk => {
        if (!got.has(chunk)) {
          console.log(`${m.name}, chunk ${chunk || 'own'}...`);
          await page.bringToFront();
          got.set(chunk, await page.evaluate(measure, { id: m.id, rev: m.rev, chunk, runs }).catch(e => ({ error: String(e.message).split('\n')[0].slice(0, 160) })));
        }
        return got.get(chunk);
      };
      const r = await run(appChunk);
      lines.push(r.error ? `| ${m.name} | ${appChunk || 'own'} | - | - | - | - | - | - | ${r.error} |`
        : `| ${m.name} | ${appChunk || 'own'} | ${round(r.loadSeconds)} | ${all(r.read)} | ${all(r.write)} | ${round(median(r.read))} | ${round(median(r.write))} | ${round(median(r.firstWord))} | ${r.hidden ? 'the window was hidden: run again' : ''} |`);
      save();
      const cells = [];
      let lost = false;
      for (const chunk of chunks) {
        const s = lost ? null : await run(chunk);
        cells.push(!s ? 'not run' : s.error ? 'failed' : `${round(median(s.read))} / ${round(median(s.write))}${s.hidden ? ' (hidden)' : ''}`);
        if (s?.error && /lost|disposed|DEVICE/i.test(s.error)) {
          lost = true;
          await page.reload();
        }
      }
      sweep.push(`| ${m.name} | ${cells.join(' | ')} |`);
      save();
    }
    return file;
  } finally {
    await context?.close().catch(() => {});
    server.stop();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: {
      models: { type: 'string', default: '0.8b,2b,4b' }, chunks: { type: 'string', default: '16,64,128,256,0' }, runs: { type: 'string', default: '3' },
      label: { type: 'string', default: 'this-PC' }, out: { type: 'string' }, php: { type: 'string' }, chrome: { type: 'string' },
      port: { type: 'string', default: '3180' }, headless: { type: 'boolean' },
    },
  });
  runSpeed(values).then(file => console.log(`Kept in ${file}`), error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
