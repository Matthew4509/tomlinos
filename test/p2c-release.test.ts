// The release tools' own checks, run without building, packing or signing anything: the signer refuses a zip that is
// not this version built from the commit checked out, and commits only the feed file; the packager refuses a hidden-apps
// list it cannot read, and leaves out a hidden app's code as well as its stand-alone page (but never a file that the
// desktop loads at start).
// Run: node --test test/p2c-release.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.ts';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { checkBuild, releaseSteps, zipFile } from '../tools/release.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { isLeftOut, leftOutPaths, readHiddenApps, staticImportsOfLeftOut } from '../tools/package.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { writeZip } from '../tools/zip.mjs';

const root = join(import.meta.dirname, '..');
const HEAD = 'a'.repeat(40);

function zipWith(versionJson: string | null): Buffer {
  const dir = tempDir('tomlinos-p2c-zip-');
  const stage = join(dir, 'stage');
  mkdirSync(join(stage, 'public_html'), { recursive: true });
  mkdirSync(join(stage, 'tomlinos'), { recursive: true });
  writeFileSync(join(stage, 'tomlinos', 'VERSION'), '1.2.3\n');
  if (versionJson !== null) writeFileSync(join(stage, 'public_html', 'version.json'), versionJson);
  const file = join(dir, 'out.zip');
  writeZip(stage, file);
  return readFileSync(file);
}

test('the signer reads a file back out of a zip the packager wrote', () => {
  const zip = zipWith(JSON.stringify({ version: '1.2.3', commit: HEAD }));
  assert.deepEqual(JSON.parse(String(zipFile(zip, 'public_html/version.json'))), { version: '1.2.3', commit: HEAD });
  assert.equal(String(zipFile(zip, 'tomlinos/VERSION')), '1.2.3\n');
  assert.equal(zipFile(zip, 'nothing.txt'), null);
});

test('the signer refuses a zip of another version, one built from another commit, or one that does not say', () => {
  assert.doesNotThrow(() => checkBuild(zipWith(JSON.stringify({ version: '1.2.3', commit: HEAD })), '1.2.3', HEAD));
  assert.throws(() => checkBuild(zipWith(JSON.stringify({ version: '1.2.2', commit: HEAD })), '1.2.3', HEAD), /version 1\.2\.2, not 1\.2\.3/);
  assert.throws(() => checkBuild(zipWith(JSON.stringify({ version: '1.2.3', commit: 'b'.repeat(40) })), '1.2.3', HEAD), /built from commit bbbbbbb/);
  assert.throws(() => checkBuild(zipWith(JSON.stringify({ version: '1.2.3' })), '1.2.3', HEAD), /does not say which commit/);
  assert.throws(() => checkBuild(zipWith(null), '1.2.3', HEAD), /no public_html\/version\.json/);
});

test('the release commit takes only releases/latest.json, whatever else is staged', () => {
  const steps = releaseSteps({ dir: root, version: '1.2.3', notes: 'Fixes', zip: 'x.zip', head: HEAD }) as Array<[string, string[]]>;
  const commit = steps.find(([cmd, a]) => cmd === 'git' && a.includes('commit'));
  assert.ok(commit, 'there is a commit step');
  const args = commit[1];
  const dashes = args.indexOf('--');
  assert.ok(dashes > 0, `the commit names its file after "--": ${args.join(' ')}`);
  assert.deepEqual(args.slice(dashes + 1), ['releases/latest.json']);
});

test('the packager writes the commit into version.json, which the signer checks', () => {
  const source = readFileSync(join(root, 'tools', 'package.mjs'), 'utf8');
  assert.match(source, /version\.json'\), JSON\.stringify\(\{ version, commit/);
});

test('the packager refuses a hidden-apps list it cannot read, instead of shipping every hidden app', () => {
  assert.deepEqual(readHiddenApps("export const HIDDEN_APPS: readonly string[] = ['printer', 'planetziods'];"), ['printer', 'planetziods']);
  assert.deepEqual(readHiddenApps('export const HIDDEN_APPS: readonly string[] = [];'), []);
  assert.throws(() => readHiddenApps('export const HIDDEN_APPS = new Set(["planetziods"]);'), /HIDDEN_APPS/);
  assert.throws(() => readHiddenApps('// nothing here'), /HIDDEN_APPS/);
  // The list as it is today reads.
  assert.ok(readHiddenApps(readFileSync(join(root, 'src', 'release.ts'), 'utf8')).includes('planetziods'));
});

test('a hidden game\'s code stays out of public_html, as well as its page; the Office Printer\'s code is kept', () => {
  const out = leftOutPaths(['printer', 'planetziods']);
  assert.equal(isLeftOut('app/apps/planetziods.js', out), true);
  assert.equal(isLeftOut('app/apps/planetziods/engine.js', out), true);
  assert.equal(isLeftOut('app/apps/planetziods', out), true);
  assert.equal(isLeftOut('office-printer/index.html', out), true, 'the Office Printer\'s stand-alone page stays out as before');
  // The shell loads the Office Printer's print messages at start (shell.ts and keys.ts import printer/entry.js).
  assert.equal(isLeftOut('app/apps/printer/entry.js', out), false);
  assert.equal(isLeftOut('app/apps/printer.js', out), false);
  assert.equal(isLeftOut('app/apps/planetziodsx.js', out), false);
  assert.equal(isLeftOut('app/apps/catalog.js', out), false);
});

test('a file that ships and loads a left-out file at start is found; one opened later (import()) is not', () => {
  const out = leftOutPaths(['planetziods']);
  const files = [
    { path: 'app/apps/catalog.js', text: "planetziods: () => import('./planetziods.js').then(m => m.planetziodsApp),\n" },
    { path: 'app/shell/shell.js', text: "import { startPrinterMessages } from '../apps/printer/entry.js';\n" },
    { path: 'app/shell/bad.js', text: "import {\n  newGame,\n} from '../apps/planetziods/engine.js';\n" },
    { path: 'app/shell/side.js', text: "import '../apps/planetziods.js';\n" },
  ];
  assert.deepEqual(staticImportsOfLeftOut(files, out), ['app/shell/bad.js -> app/apps/planetziods/engine.js', 'app/shell/side.js -> app/apps/planetziods.js']);
});

test('T-tools-10: the live .htaccess and INSTALL.txt come from tools/templates, with the generated header list and the version filled in', async () => {
  const { fromTemplate } = await import('../tools/package.mjs');
  const block = '<IfModule mod_headers.c>\n  Header always set X-Test "1"\n</IfModule>\n';
  const htaccess = fromTemplate('htaccess.txt', { headers: block });
  assert.ok(htaccess.includes(`</IfModule>\n${block}\n# Store apps run in a sandboxed frame`), 'the headers sit after the rewrite rules');
  assert.match(htaccess, /^# TOMLIN OS live server\./);
  assert.match(htaccess, /RewriteRule \^models\/ api\/modelfile\.php \[L\]/);
  assert.doesNotMatch(htaccess, /\r|\{\{/);
  const install = fromTemplate('INSTALL.txt', { version: '1.2.3' });
  assert.match(install, /^TOMLIN OS 1\.2\.3\n\n1\. In cPanel File Manager/);
  assert.throws(() => fromTemplate('INSTALL.txt', {}), /does not fill/);
  const source = readFileSync(join(root, 'tools', 'package.mjs'), 'utf8');
  assert.match(source, /fromTemplate\('htaccess\.txt', \{ headers: htaccess \}\)/);
});
