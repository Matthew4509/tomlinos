// Starts llama-server for one of the test models, waits for it, and stops it again (only the process it started).
// Nothing is downloaded: a model whose file is not there is said and skipped.
//   node tools/testkit/models.mjs --list
//   node tools/testkit/models.mjs --llama C:\llama\llama-server.exe M7                 starts M7; Ctrl+C stops it
//   node tools/testkit/models.mjs --llama C:\llama\llama-server.exe --test M1 M2 M3    each in turn, with the tests
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT } from './desk.mjs';

export const DEFAULT_DIR = 'D:\\TOMLIN\\models\\chat';

// `files`: the first name found is used (a split model is named by its first part). `moe`: how many layers' experts
// stay in RAM (--n-cpu-moe), a first guess for a 12 GB card: lower it on a bigger card, raise it when the card is full.
export const MODELS = [
  { id: 'M1', name: 'Qwen4 35B-A3B (needs llama.cpp b12977 or later)', files: ['Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf'], moe: 32 },
  { id: 'M2', name: 'Qwen3.6 35B-A3B', files: ['Qwen3.6-35B-A3B-UD-Q3_K_XL.gguf'], moe: 20 },
  { id: 'M3', name: 'GLM-4.7 Flash', files: ['GLM-4.7-Flash-UD-Q4_K_XL.gguf'], moe: 22 },
  { id: 'M4', name: 'Qwen3-Coder 30B-A3B', files: ['Qwen3-Coder-30B-A3B-Instruct-UD-Q4_K_XL.gguf'], moe: 22 },
  { id: 'M5', name: 'Gemma 4 26B-A4B', files: ['gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf'], moe: 16 },
  { id: 'M6', name: 'Qwen3 30B-A3B 2507', files: ['Qwen3-30B-A3B-Instruct-2507-UD-Q3_K_XL.gguf'], moe: 12 },
  { id: 'M7', name: 'gpt-oss 20B', files: ['gpt-oss-20b-UD-Q4_K_XL.gguf', 'gpt-oss-20b-MXFP4.gguf'], moe: 0 },
  { id: 'M8', name: 'Inkling 2 Mini', files: ['Inkling-2-Mini-UD-Q4_K_XL.gguf'], moe: 20 },
  { id: 'M9', name: 'LFM2.5 24B-A2B', files: ['LFM2.5-24B-A2B-Q4_K_M.gguf'], moe: 12 },
  { id: 'M10', name: 'MiniCPM5 15B-A2.5B', files: ['MiniCPM5-15B-A2.5B-Q4_K_M.gguf'], moe: 0 },
  // Not in the ranking: a model that reads pictures, for the picture checks of phase 9.
  { id: 'V1', name: 'Qwen 3.5 4B with its picture file', files: ['Qwen3.5-4B-Q8_0.gguf'], mmproj: 'mmproj-Qwen3.5-4B-F16.gguf', moe: 0 },
];

/** The model's files in `dir`: { path, mmproj } or { missing: name }. */
export function findModel(model, dir, has = existsSync) {
  for (const name of model.files) {
    const split = /-00001-of-(\d{5})\.gguf$/.exec(name);
    const parts = split ? Array.from({ length: Number(split[1]) }, (_, i) => name.replace('-00001-of-', `-${String(i + 1).padStart(5, '0')}-of-`)) : [name];
    if (!parts.every(p => has(join(dir, p)))) continue;
    if (model.mmproj && !has(join(dir, model.mmproj))) return { missing: model.mmproj };
    return { path: join(dir, name), mmproj: model.mmproj ? join(dir, model.mmproj) : null };
  }
  return { missing: model.files[0] };
}

export function serverArgs(model, found, o) {
  const moe = o['n-cpu-moe'] === undefined ? model.moe : Number(o['n-cpu-moe']);
  return ['-m', found.path, ...(found.mmproj ? ['--mmproj', found.mmproj] : []), '--host', '127.0.0.1', '--port', String(o.port),
    '-c', String(o.ctx), '--jinja', '-ngl', String(o.ngl), ...(moe > 0 ? ['--n-cpu-moe', String(moe)] : []),
    ...(o.threads ? ['-t', String(o.threads)] : []), ...(o.flag ?? []).flatMap(f => f.split(' ').filter(Boolean))];
}

const healthy = async port => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) })).status;
  } catch {
    return 0;
  }
};

/** A program, or a .mjs stand-in run with Node (for testing this file). */
const start = (program, args, stdio) => (program.endsWith('.mjs') ? spawn(process.execPath, [program, ...args], { stdio }) : spawn(program, args, { stdio }));

const stop = child => new Promise(done => {
  if (child.exitCode !== null || child.signalCode !== null) return done(null);
  child.once('exit', done);
  child.kill();
});

const running = new Set();
const interrupted = new AbortController();

async function serve(model, found, o, logDir) {
  if (await healthy(o.port)) throw new Error(`Something already answers on port ${o.port}. Stop it, or give --port.`);
  mkdirSync(logDir, { recursive: true });
  const log = join(logDir, `llama-${model.id}.log`);
  const fd = openSync(log, 'w');
  const child = start(o.llama, serverArgs(model, found, o), ['ignore', fd, fd]);
  closeSync(fd);
  running.add(child);
  let failed = null;
  child.on('error', e => (failed = e.message));
  const until = Date.now() + Number(o['load-timeout']) * 1000;
  console.log(`${model.id} ${model.name}: loading...`);
  while (Date.now() < until && !interrupted.signal.aborted) {
    if (failed || child.exitCode !== null) break;
    if ((await healthy(o.port)) === 200) return child;
    await new Promise(r => setTimeout(r, 1000));
  }
  await stop(child);
  running.delete(child);
  throw new Error(`${model.id} did not start${failed ? ` (${failed})` : ''}. See ${log}`);
}

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      llama: { type: 'string' }, 'models-dir': { type: 'string', default: DEFAULT_DIR }, port: { type: 'string', default: '8080' },
      ctx: { type: 'string', default: '16384' }, ngl: { type: 'string', default: '99' }, 'n-cpu-moe': { type: 'string' }, threads: { type: 'string' },
      flag: { type: 'string', multiple: true }, 'load-timeout': { type: 'string', default: '900' }, list: { type: 'boolean' }, test: { type: 'boolean' },
      runs: { type: 'string' }, only: { type: 'string' }, task: { type: 'string' }, resume: { type: 'boolean' }, questions: { type: 'string' }, php: { type: 'string' },
      chrome: { type: 'string' }, out: { type: 'string' }, headless: { type: 'boolean' }, timeout: { type: 'string' },
    },
  });
  const dir = resolve(o['models-dir']);
  if (o.list || !positionals.length) {
    for (const m of MODELS) {
      const f = findModel(m, dir);
      console.log(`${m.id.padEnd(4)} ${m.name}: ${f.path ?? `MISSING ${f.missing}`}`);
    }
    return;
  }
  if (!o.llama) throw new Error('Give --llama with the full path to llama-server.exe.');
  const chosen = positionals.map(id => {
    const m = MODELS.find(m => m.id === id.toUpperCase());
    if (!m) throw new Error(`There is no model ${id}. See --list.`);
    return m;
  });
  if (chosen.length > 1 && !o.test) throw new Error('Start one model at a time, or add --test.');
  const outDir = resolve(o.out ?? join(ROOT, 'TESTS-2026-MOE'));
  const end = () => {
    interrupted.abort();
    for (const c of running) c.kill();
  };
  process.on('SIGINT', end);
  process.on('SIGTERM', end);
  process.on('exit', () => running.forEach(c => c.kill()));
  const skipped = [];
  for (const model of chosen) {
    if (interrupted.signal.aborted) break;
    const found = findModel(model, dir);
    if (!found.path) {
      console.log(`${model.id} skipped: ${found.missing} is not in ${dir}. Nothing is downloaded.`);
      skipped.push(model.id);
      continue;
    }
    let server;
    try {
      server = await serve(model, found, o, outDir);
    } catch (error) {
      console.log(error.message);
      skipped.push(model.id);
      continue;
    }
    if (o.test) {
      const pass = ['runs', 'only', 'task', 'questions', 'php', 'chrome', 'out', 'timeout'].flatMap(k => (o[k] ? [`--${k}`, o[k]] : []));
      const flags = ['resume', 'headless'].flatMap(k => (o[k] ? [`--${k}`] : []));
      const run = spawn(process.execPath, [join(ROOT, 'tools', 'testkit', 'run.mjs'), '--runner', `http://127.0.0.1:${o.port}`, '--model-label', model.id, ...pass, ...flags], { stdio: 'inherit', cwd: ROOT });
      running.add(run);
      const code = await new Promise(done => run.on('exit', done));
      running.delete(run);
      if (code !== 0) skipped.push(model.id);
    } else {
      console.log(`${model.id} is ready at http://127.0.0.1:${o.port}. Ctrl+C stops it.`);
      await new Promise(done => {
        server.once('exit', done);
        interrupted.signal.addEventListener('abort', done, { once: true });
      });
    }
    await stop(server);
    running.delete(server);
    console.log(`${model.id} stopped.`);
  }
  if (skipped.length) {
    console.log(`Not done: ${skipped.join(', ')}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
