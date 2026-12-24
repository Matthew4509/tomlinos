// Builds src/apps/assistant/modellibs.ts: which WebGPU program (the "model library" MLC compiles, one per kind of model)
// runs which models. A model found on Hugging Face (assistant/hfsearch.ts) can start in TOMLIN OS only when its
// mlc-chat-config.json describes the same kind of model as one of WebLLM's own programs: the same architecture, sizes
// and compression. Fine-tunes of a model keep its sizes, so they run on its program. Only the MLC team's programs are
// ever used (from their GitHub folder, the one WebLLM uses); a model's own repository supplies weights, never code.
//   node tools/model-libs.mjs       reads the WebLLM this TOMLIN OS ships (public/vendor/webllm.js) and asks Hugging Face
//                                   for each of its models' configs (about 150 small files), then writes the table
//   node tools/model-libs.mjs --rekey gemma3,phi-msft
//                                   works the keys out again for the programs of those kinds only (one small file each)
//                                   and keeps everything else in the table, the pinned programs and checksums included
// Run it again after updating WebLLM, and with --rekey after the key rule (src/apps/assistant/libkey.ts) changes.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { libKey } from '../src/apps/assistant/libkey.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const js = readFileSync(join(root, 'public', 'vendor', 'webllm.js'), 'utf8');
const base = /var p="(v0_2_\d+\/base)",v="(https:\/\/raw\.githubusercontent\.com\/mlc-ai\/binary-mlc-llm-libs\/main\/web-llm-models\/)"/.exec(js);
if (!base) {
  console.error('Could not find the program folder in public/vendor/webllm.js (did WebLLM change its layout?).');
  process.exit(1);
}
const libBase = base[2] + base[1] + '/';
const entries = [...js.matchAll(/model:"https:\/\/huggingface\.co\/([^"]+?)\/?",model_id:"([^"]+)",model_lib:v\+p\+"\/([^"]+\.wasm)",vram_required_MB:([\d.]+)/g)]
  .map(m => ({ repo: m[1], id: m[2], lib: m[3], vram: Math.round(Number(m[4])) }))
  // One entry per program: the "-1k" twins (listed first) share their program with the full one.
  .filter(e => /q4f(16|32)_1-MLC$/.test(e.id))
  .filter((e, i, all) => all.findIndex(x => x.lib === e.lib) === i);
const LIBS_TS = join(root, 'src', 'apps', 'assistant', 'modellibs.ts');

async function configOf(repo) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`https://huggingface.co/${repo}/resolve/main/mlc-chat-config.json`);
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
    } catch {
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
  return null;
}

const rekey = process.argv.indexOf('--rekey');
if (rekey >= 0) {
  const kinds = new Set((process.argv[rekey + 1] ?? '').split(',').filter(Boolean));
  if (!kinds.size) {
    console.error('Name the kinds of model to work out again, such as: --rekey gemma3,phi-msft');
    process.exit(1);
  }
  const text = readFileSync(LIBS_TS, 'utf8');
  const at = text.indexOf('export const MODEL_LIBS: ModelLib[] = ');
  const start = text.indexOf('= [', at) + 2;
  const end = text.lastIndexOf('];');
  const table = JSON.parse(text.slice(start, end + 1));
  let changed = 0;
  for (const row of table.filter(r => kinds.has(r.type))) {
    const e = entries.find(x => x.id === row.base);
    const config = e ? await configOf(e.repo) : null;
    const key = config ? libKey(config) : null;
    if (!key) {
      console.error(`  ${row.base}: its config could not be read or gives no sizes; the table is left as it was.`);
      process.exit(1);
    }
    if (key !== row.key) {
      console.log(`  ${row.base}: ${row.key} -> ${key}`);
      row.key = key;
      changed++;
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  const keys = table.map(r => r.key);
  const twice = keys.find((k, i) => keys.indexOf(k) !== i);
  if (twice) {
    console.error(`Two programs would have the key ${twice}; the table is left as it was.`);
    process.exit(1);
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  writeFileSync(LIBS_TS, text.slice(0, start) + JSON.stringify(table, null, 1).replace(/\n/g, eol) + text.slice(end + 1));
  console.log(`${changed} key${changed === 1 ? '' : 's'} changed in src/apps/assistant/modellibs.ts.`);
  process.exit(0);
}

console.log(`${entries.length} programs in WebLLM's list; asking Hugging Face for their configs...`);

const rows = [];
for (const e of entries) {
  const config = await configOf(e.repo);
  if (!config) {
    console.log(`  skipped ${e.id} (no config)`);
    continue;
  }
  const key = libKey(config);
  if (!key) {
    console.log(`  skipped ${e.id} (its config gives no sizes to pair models by)`);
    continue;
  }
  rows.push({ key, lib: libBase + e.lib, vram: e.vram, base: e.id, type: config.model_type, quant: config.quantization });
  process.stdout.write(`\r  ${rows.length}/${entries.length}`);
  await new Promise(r => setTimeout(r, 150));
}
// Two programs for one key: the first (WebLLM's own order) is kept.
const seen = new Set();
const table = rows.filter(r => !seen.has(r.key) && seen.add(r.key));
const out = [
  '// Written by tools/model-libs.mjs from the WebLLM this TOMLIN OS ships, then pinned by tools/pin-models.mjs --keep; do not edit by hand.',
  '// Which of the MLC team\'s WebGPU programs runs which kind of model: key = architecture|compression|sizes.',
  'export interface ModelLib { key: string; lib: string; vram: number; base: string; type: string; quant: string }',
  `export const MODEL_LIBS: ModelLib[] = ${JSON.stringify(table, null, 1)};`,
  '',
].join('\n');
writeFileSync(LIBS_TS, out);
console.log(`\nWrote ${table.length} programs to src/apps/assistant/modellibs.ts. Now pin them: node tools/pin-models.mjs --keep`);
