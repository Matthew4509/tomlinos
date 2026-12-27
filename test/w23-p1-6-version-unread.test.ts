// W23-P1-6 (memo D7): a VERSION file that is not x.y.z (empty, a word, "0.5", two lines) went to version_compare as it
// was, so releases could look newer or older wrongly and "Up to date" could show for good. It now reads as unknown, is
// said so in plain words, and the newest signed release can still be installed. Through PHP; nothing reaches the internet.
// Run: node --test test/w23-p1-6-version-unread.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(priv: string, code: string): string {
  const r = spawnSync(PHP, [...extFlags('sodium'), '-r', `require 'server/lib/updater.php'; $priv = getenv('PRIV'); ${code}`],
    { cwd: root, env: { ...process.env, PRIV: priv.replace(/\\/g, '/') }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

test('W23-P1-6: a VERSION of "", "abc", "0.5" or two lines reads as unknown, says so, and lets the newest release install', { skip: noPhp }, () => {
  const priv = mkdtempSync(join(tmpdir(), 'tomlinos-d7-'));
  try {
    const cases: Array<[string, string]> = [
      ['', 'is empty'],
      ['abc', 'holds "abc"'],
      ['0.5', 'holds "0.5"'],
      ['0.5.0\n0.4.0', 'holds "0.5.0 0.4.0"'],
    ];
    for (const [text, held] of cases) {
      writeFileSync(join(priv, 'VERSION'), text);
      const out = JSON.parse(php(priv, `$c = update_current_version($priv); echo json_encode([update_version_words($c), update_can_install($c, '0.5.0'), update_can_install($c, '0.1.0')]);`));
      assert.equal(out[0], `The version running here could not be read (its VERSION file ${held}; a version looks like 0.3.1).`, JSON.stringify(text));
      assert.deepEqual(out.slice(1), [true, true], 'the newest signed release can still be installed');
    }
    writeFileSync(join(priv, 'VERSION'), '0.5.0\n');
    assert.equal(php(priv, `$c = update_current_version($priv); echo json_encode([update_version_words($c), update_can_install($c, '0.5.0'), update_can_install($c, '0.5.1')]);`), '[null,false,true]', 'a good VERSION compares as before');
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
});

test('W23-P1-6: the update check and install use the rule, and the shelf shows the words in place of the version', () => {
  const api = readFileSync(join(root, 'server/api/update.php'), 'utf8');
  assert.match(api, /\$out\['newer'\] = update_can_install\(\$current, \$r\['version'\]\);/);
  assert.match(api, /if \(!update_can_install\(update_current_version\(\), \$r\['version'\]\)\) \{/);
  assert.match(api, /\$out\['unread'\] = \$unread;/);
  const shelf = readFileSync(join(root, 'src/apps/appmanager.ts'), 'utf8');
  assert.match(shelf, /h\('p', \{\}, unread \|\| `This TOMLIN OS is version \$\{c\.current\}\.`\)/);
  assert.match(shelf, /Installing puts \$\{l\.version\} on/);
});
