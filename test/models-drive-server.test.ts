// The owner's copy of a model from a drive onto this TOMLIN OS (server/lib/models.php models_put_piece, used by
// api/models.php op=driveput): which file and where it goes come from the save plan (the pins), never the request;
// pieces only in order and only up to the pinned size; a finished file is checked against its pin and other bytes are
// thrown away. Skipped without PHP.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const ext = extFlags('openssl', 'curl');
const noPhp = !hasPhp && 'no PHP';
const ID = 'Qwen3.5-0.8B-q4f32_1-MLC';
const LIB = 'Qwen3.5-0.8B-q4f32_1_cs1k-webgpu.wasm';
const config = Buffer.from('{"model_type": "qwen3"}');
const shard = Buffer.alloc(9 * 1024 * 1024 + 5);
for (let i = 0; i < shard.length; i++) shard[i] = i % 249;
const wasm = Buffer.from('\0asm-stand-in-program');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const dir = tempDir('tomlinos-drive-');
const pinsFile = join(dir, 'pins.json');
writeFileSync(pinsFile, JSON.stringify({
  models: { [ID]: { repo: `mlc-ai/${ID}`, rev: 'a'.repeat(40), files: [
    { path: 'mlc-chat-config.json', size: config.length, sha256: sha(config) },
    { path: 'params_shard_0.bin', size: shard.length, sha256: sha(shard) },
  ] } },
  libsCommit: 'b'.repeat(40), libsFolder: 'v0_2_84/base', libs: { [LIB]: { size: wasm.length, sha256: sha(wasm) } },
}));
writeFileSync(join(dir, 'shard.bin'), shard);

function php(body: string): Promise<Record<string, any>> {
  const file = join(dir, `t${Math.random().toString(36).slice(2)}.php`);
  writeFileSync(file, `<?php
require ${JSON.stringify(join(root, 'server/lib/http.php'))};
require ${JSON.stringify(join(root, 'server/lib/outbound.php'))};
require ${JSON.stringify(join(root, 'server/lib/models.php'))};
$m = ${JSON.stringify(join(dir, 'models'))};
$shard = file_get_contents(${JSON.stringify(join(dir, 'shard.bin'))});
function put(string $m, array $f, int $at, string $bytes) {
  try { return models_put_piece($m, '${ID}', $f, $at, $bytes); }
  catch (ModelSourceGone $e) { return ['gone' => (int) $e->getMessage()]; }
  catch (RuntimeException $e) { return ['error' => $e->getMessage()]; }
}
$plan = models_make_plan('${ID}');
$f = $plan['files'][1];
${body}`);
  const env = { ...process.env, DESKTOP_MODELS_TEST_URL: 'http://127.0.0.1:59', DESKTOP_MODELS_TEST_PINS: pinsFile };
  return new Promise((resolve, reject) => execFile(PHP, ['-d', 'opcache.enable=0', ...ext, file], { env, encoding: 'utf8', maxBuffer: 1 << 24 }, (error, out) => {
    if (error) return reject(new Error(`${error.message}\n${out}`));
    try {
      resolve(JSON.parse(out));
    } catch {
      reject(new Error(out));
    }
  }));
}

test('a drive\'s file is taken in order, up to its pinned size, checked against its pin, and given its name', { skip: noPhp }, async () => {
  const P = 'MODEL_DRIVE_PIECE_BYTES';
  const r = await php(`
$steps = [];
$steps[] = put($m, $f, 5, substr($shard, 0, 10));          // not where the file ends: refused, says what is held
$steps[] = put($m, $f, 0, substr($shard, 0, ${P} + 1));     // a piece too big
$steps[] = put($m, $f, 0, substr($shard, 0, ${P}));
$steps[] = put($m, $f, 0, substr($shard, 0, ${P}));         // the same piece again (its answer was lost): refused, held named
$steps[] = put($m, $f, ${P}, substr($shard, ${P}, ${P}));
$steps[] = put($m, $f, 2 * ${P}, substr($shard, 2 * ${P}) . 'xx'); // past the pinned end
$steps[] = put($m, $f, 2 * ${P}, substr($shard, 2 * ${P}));
$steps[] = put($m, $f, 0, '');                              // already there, the pinned bytes: done
echo json_encode(['steps' => $steps, 'part' => is_file(models_target($m, '${ID}', $f) . '.part'), 'whole' => hash_file('sha256', models_target($m, '${ID}', $f)), 'target' => models_target($m, '${ID}', $f)]);`);
  const piece = 4 * 1024 * 1024;
  assert.deepEqual(r.steps[0], { gone: 0 });
  assert.match(r.steps[1].error, /past the end|goes past/);
  assert.deepEqual(r.steps[2], { have: piece, done: false });
  assert.deepEqual(r.steps[3], { gone: piece });
  assert.deepEqual(r.steps[4], { have: 2 * piece, done: false });
  assert.match(r.steps[5].error, /past the end/);
  assert.deepEqual(r.steps[6], { have: shard.length, done: true });
  assert.deepEqual(r.steps[7], { have: shard.length, done: true });
  assert.equal(r.part, false, 'no part file left');
  assert.equal(r.whole, sha(shard));
  assert.ok(r.target.replaceAll('\\', '/').endsWith(`models/${ID}/resolve/main/params_shard_0.bin`), 'where the plan says, as WebLLM asks for it');
});

test('other bytes than the pinned file are thrown away, and the program goes in libs/ only as pinned', { skip: noPhp }, async () => {
  const r = await php(`
@unlink(models_target($m, '${ID}', $f));
$bad = $shard; $bad[100] = chr(ord($bad[100]) ^ 1);
$steps = [];
$at = 0;
while ($at < strlen($bad)) { $s = put($m, $f, $at, substr($bad, $at, MODEL_DRIVE_PIECE_BYTES)); $steps[] = $s; if (!isset($s['have'])) break; $at = $s['have']; }
$lib = $plan['files'][2];
$l1 = put($m, $lib, 0, "\\0asm-stand-in-progrxm");
$l2 = put($m, $lib, 0, "\\0asm-stand-in-program");
echo json_encode(['last' => end($steps), 'left' => is_file(models_target($m, '${ID}', $f)) || is_file(models_target($m, '${ID}', $f) . '.part'), 'l1' => $l1, 'l2' => $l2, 'lib' => models_target($m, '${ID}', $lib), 'kinds' => array_column($plan['files'], 'kind')]);`);
  assert.match(r.last.error, /not the pinned version, so it was thrown away/);
  assert.equal(r.left, false, 'nothing of it kept');
  assert.match(r.l1.error, /not the pinned version/);
  assert.deepEqual(r.l2, { have: wasm.length, done: true });
  assert.ok(r.lib.replaceAll('\\', '/').endsWith(`models/libs/${LIB}`));
  assert.ok(readFileSync(r.lib).equals(wasm));
  assert.deepEqual(r.kinds, ['model', 'model', 'lib']);
  assert.ok(!existsSync(join(dir, 'models', '..', 'evil')));
});

test('op=driveput takes the file from the plan by kind and path, never a path from the request; owner only; 4 MB pieces', () => {
  const api = readFileSync(join(root, 'server/api/models.php'), 'utf8');
  const put = api.slice(api.indexOf("case 'POST driveput'"), api.indexOf('default:'));
  assert.match(put, /require_admin\(\$user\)/);
  assert.match(put, /isset\(MODEL_CATALOG\[\$id\]\)/);
  assert.match(put, /\(\$f\['kind'\] \?\? ''\) === \$kind && \(\$f\['path'\] \?\? ''\) === \$path/, 'kind and path only pick a line of the plan');
  assert.match(put, /models_put_piece\(\$dir, \$id, \$f,/, 'the plan\'s own line is what is written');
  assert.match(put, /\$length > MODEL_DRIVE_PIECE_BYTES/);
  assert.doesNotMatch(put, /models_target\(\$dir, \$id, \['/, 'no target made from request text');
  const start = api.slice(api.indexOf("case 'POST drivestart'"), api.indexOf("case 'POST driveput'"));
  assert.match(start, /require_admin\(\$user\)/);
  assert.match(start, /confirm_identity\(\$root, \$user, \$body, false\)/, 'the owner\'s password to start');
  assert.match(start, /disk_free_space/);
});
