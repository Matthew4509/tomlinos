// The time limit of a streamed answer (AiAnswerLines, server/lib/aiturn.php): it starts again at every line and every
// pulse, so a slow model on a processor that is still answering is not cut off at a fixed 300 seconds (on Windows the
// limit is clock time). Skips without PHP. Run: node --test test/aiturn-timelimit.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const skip = !hasPhp && 'no PHP';

test('AiAnswerLines: a pulse and a line each start the 300-second limit again', { skip }, () => {
  const dir = tempDir('tomlinos-limit-');
  const file = join(dir, 't.php');
  const out = join(dir, 'seen.json');
  writeFileSync(file, `<?php
require ${JSON.stringify(join(root, 'server/lib/http.php'))};
require ${JSON.stringify(join(root, 'server/lib/auth.php'))};
require ${JSON.stringify(join(root, 'server/lib/localrunner.php'))};
require ${JSON.stringify(join(root, 'server/lib/aiturn.php'))};
$l = new AiAnswerLines();
$seen = [ini_get('max_execution_time')];
set_time_limit(7);
$l->pulse();
$seen[] = ini_get('max_execution_time');
set_time_limit(7);
$l->emit(['text' => 'a']);
$seen[] = ini_get('max_execution_time');
file_put_contents(${JSON.stringify(out)}, json_encode($seen));`);
  execFileSync(PHP, [...extFlags('openssl', 'curl', 'mbstring'), '-d', 'opcache.enable=0', file], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), ['300', '300', '300']);
});
