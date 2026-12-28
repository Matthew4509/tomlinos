// The release tools publish only what a commit holds, and a signed note can't be replayed on the day it was made:
//   - the packager refuses a working tree with changes or new files (or ignored files in a folder it ships), unless
//     told --allow-dirty, which stamps the zip "dirty", and the signer never signs a "dirty" zip;
//   - publishing an app commits only the app's own files and the catalogue, whatever else is staged;
//   - a release note and the app store's catalogue carry the full time they were made, and a note made earlier the
//     same day is refused once a later one has been seen (System update and the app store);
//   - fetch-model keeps a pinned file already here only when its SHA-256 matches the pin, not just its size.
// Needs git; the replay checks need PHP with sodium (PHP_BIN, or php on the PATH).
// Run: node --test test/review-release-tools.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { buildCommit } from '../tools/package.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { checkBuild, releaseNote } from '../tools/release.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { appProblems, cataloguePayload, publishSteps } from '../tools/store-publish.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { keptAlready } from '../tools/fetch-model.mjs';
// @ts-expect-error: plain JavaScript tools, no type declarations
import { writeZip } from '../tools/zip.mjs';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

/** A throw-away repository with one commit, as the packager would see it. */
function repo(): { dir: string; head: string } {
  const dir = tempDir('tomlinos-review-tools-git-');
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(dir, 'server', 'lib'), { recursive: true });
  writeFileSync(join(dir, 'server', 'lib', 'a.php'), '<?php\n');
  writeFileSync(join(dir, '.gitignore'), 'server/lib/*.local.php\nscratch/\n');
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  return { dir, head: git('rev-parse', 'HEAD') };
}

test('the packager stamps HEAD only for a clean tree, and refuses changes, new files and ignored files it would ship', () => {
  const { dir, head } = repo();
  assert.equal(buildCommit(dir, false), head, 'a clean tree is stamped with its commit');

  // An ignored file outside every folder that ships is no change to what ships.
  mkdirSync(join(dir, 'scratch'));
  writeFileSync(join(dir, 'scratch', 'notes.txt'), 'x');
  assert.equal(buildCommit(dir, false), head);

  writeFileSync(join(dir, 'server', 'lib', 'a.php'), '<?php // half done\n');
  assert.throws(() => buildCommit(dir, false), /server\/lib\/a\.php[\s\S]*Nothing was packed/);
  execFileSync('git', ['-C', dir, 'checkout', '--', '.']);

  writeFileSync(join(dir, 'server', 'lib', 'new.php'), '<?php\n');
  assert.throws(() => buildCommit(dir, false), /server\/lib\/new\.php/, 'an untracked file in the tree');
  execFileSync('git', ['-C', dir, 'clean', '-fq']);

  // Ignored, but inside a folder the packager copies whole: it would ship.
  writeFileSync(join(dir, 'server', 'lib', 'secret.local.php'), '<?php\n');
  assert.throws(() => buildCommit(dir, false), /server\/lib\/secret\.local\.php/, 'an ignored file in a shipped folder');

  // --allow-dirty packs anyway, for a local look only: the stamp is "dirty", never a commit.
  assert.equal(buildCommit(dir, true), 'dirty');
});

test('the signer never signs a zip packed from a tree with changes', () => {
  const dir = tempDir('tomlinos-review-tools-zip-');
  mkdirSync(join(dir, 'stage', 'public_html'), { recursive: true });
  writeFileSync(join(dir, 'stage', 'public_html', 'version.json'), JSON.stringify({ version: '1.2.3', commit: 'dirty' }));
  writeZip(join(dir, 'stage'), join(dir, 'out.zip'));
  assert.throws(() => checkBuild(readFileSync(join(dir, 'out.zip')), '1.2.3', 'a'.repeat(40)), /packed from changes no commit holds[\s\S]*cannot be signed/);
});

test('publishing an app commits only its own files and the catalogue, whatever else is staged', () => {
  const steps = publishSteps({ dir: root, id: 'chess', tag: 'app-chess-1.0', zipPath: 'x.zip', title: 'Chess', version: '1.0', notes: 'New' }) as Array<[string, string[]]>;
  const commit = steps.find(([cmd, a]) => cmd === 'git' && a.includes('commit'));
  assert.ok(commit, 'there is a commit step');
  const args = commit[1];
  const dashes = args.indexOf('--');
  assert.ok(dashes > 0, `the commit names its files after "--": ${args.join(' ')}`);
  assert.deepEqual(args.slice(dashes + 1).sort(), ['appstore-src/chess', 'appstore-src/chess.app.json', 'appstore/catalogue.json']);
  // The push comes after the commit, and nothing else commits.
  assert.equal(steps.filter(([cmd, a]) => cmd === 'git' && a.includes('commit')).length, 1);
});

test('a release note and the app store catalogue carry the full time they were made, not only the day', () => {
  const now = new Date('2026-12-25T09:30:15.250Z');
  const note = releaseNote({ version: '1.2.3', notes: 'Fixes', name: 'tomlinos-1.2.3.zip', bytes: Buffer.from('zip'), now });
  assert.equal(note.date, '2026-12-25T09:30:15.250Z');
  assert.equal(note.zip, 'https://github.com/Matthew4509/tomlinos/releases/download/v1.2.3/tomlinos-1.2.3.zip');
  assert.equal(note.sha256, createHash('sha256').update('zip').digest('hex'));
  assert.equal(note.bytes, 3);
  assert.equal(cataloguePayload([], now).made, '2026-12-25T09:30:15.250Z');
});

function signedNote(code: string): string {
  return `$kp = sodium_crypto_sign_keypair(); $pk = base64_encode(sodium_crypto_sign_publickey($kp));
$note = function (string $v, string $date) use ($kp) { $p = json_encode(['version' => $v, 'date' => $date, 'notes' => '', 'zip' => 'https://x.test/r.zip', 'sha256' => str_repeat('a', 64), 'bytes' => 1]);
  return ['release' => base64_encode($p), 'sig' => base64_encode(sodium_crypto_sign_detached($p, sodium_crypto_sign_secretkey($kp)))]; };
$try = function (array $n) use ($pk) { try { return update_read_release($n, $pk, getenv('PRIV'))['version']; } catch (RuntimeException $e) { return 'ERR ' . $e->getMessage(); } };
${code}`;
}

function runPhp(lib: string, code: string, env: Record<string, string>): string {
  const r = spawnSync(PHP, [...extFlags('sodium', 'openssl'), '-d', 'opcache.enable=0', '-r', `require ${JSON.stringify(join(root, 'server/lib', lib))}; ${code}`], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}

test('System update refuses a note made earlier the same day once a later one was seen', { skip: noPhp }, () => {
  const priv = tempDir('tomlinos-review-tools-priv-');
  const out = JSON.parse(runPhp('updater.php', signedNote(`echo json_encode([
  'old' => $try($note('2.0.0', '2026-12-25')),
  'morning' => $try($note('2.0.1', '2026-12-25T08:00:00.000Z')),
  'evening' => $try($note('2.0.2', '2026-12-25T20:00:00.000Z')),
  'replayMorning' => $try($note('2.0.1', '2026-12-25T08:00:00.000Z')),
  'replayDay' => $try($note('2.0.0', '2026-12-25')),
  'again' => $try($note('2.0.2', '2026-12-25T20:00:00.000Z')),
]);`), { PRIV: priv }));
  assert.equal(out.old, '2.0.0', 'a note dated by day alone (from an older signer) is still read');
  assert.equal(out.morning, '2.0.1', 'a timed note the same day is newer than the day-only one');
  assert.equal(out.evening, '2.0.2');
  assert.match(out.replayMorning, /^ERR .*older than one this server has already seen/, `the morning note replayed after the evening one: ${out.replayMorning}`);
  assert.match(out.replayDay, /^ERR /, 'the day-only note replayed');
  assert.equal(out.again, '2.0.2', 'the newest note again is "Up to date"');
});

test('System update shows the owner the day of a release, not its full time', () => {
  const source = readFileSync(join(root, 'server', 'api', 'update.php'), 'utf8');
  assert.match(source, /'date' => substr\(\$r\['date'\], 0, 10\)/);
});

test('the app store refuses a catalogue made earlier the same day once a later one was seen', { skip: noPhp }, () => {
  const data = tempDir('tomlinos-review-tools-data-');
  const out = JSON.parse(runPhp('appstore.php', `$try = function (string $made) { try { appstore_fresh_enough(['data_dir' => getenv('DATA')], max(0, (int) strtotime($made))); return 'ok'; } catch (RuntimeException $e) { return 'ERR ' . $e->getMessage(); } };
echo json_encode(['evening' => $try('2026-12-25T20:00:00.000Z'), 'morning' => $try('2026-12-25T08:00:00.000Z'), 'again' => $try('2026-12-25T20:00:00.000Z')]);`, { DATA: data }));
  assert.equal(out.evening, 'ok');
  assert.match(out.morning, /^ERR /, `a catalogue made earlier the same day: ${out.morning}`);
  assert.equal(out.again, 'ok');
});

test('fetch-model keeps a pinned file already here only when its SHA-256 matches, not just its size', async () => {
  const dir = tempDir('tomlinos-review-tools-model-');
  const file = join(dir, 'shard.bin');
  const pinned = Buffer.from('the pinned bytes');
  const sha = createHash('sha256').update(pinned).digest('hex');
  assert.equal(await keptAlready(file, pinned.length, sha), false, 'not here yet');
  writeFileSync(file, pinned);
  assert.equal(await keptAlready(file, pinned.length, sha), true, 'the pinned file');
  writeFileSync(file, Buffer.from('an older shard!!'));
  assert.equal((readFileSync(file)).length, pinned.length, 'same size, other bytes');
  assert.equal(await keptAlready(file, pinned.length, sha), false, 'an old shard of the same size after a re-pin is fetched again');
  // Not pinned (a model for testing): the size is all there is to go on.
  assert.equal(await keptAlready(file, pinned.length, undefined), true);
  assert.equal(await keptAlready(file, pinned.length + 1, undefined), false);
  assert.equal(await keptAlready(file, undefined, undefined), true);
});

test('publishing an app refuses files its commit does not hold, dot-files and comments that quote the owner (CC85)', () => {
  const dir = tempDir('tomlinos-review-tools-app-');
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(dir, 'appstore-src', 'demo'), { recursive: true });
  writeFileSync(join(dir, 'appstore-src', 'demo', 'index.html'), '<!doctype html><p>Demo</p>\n');
  writeFileSync(join(dir, 'appstore-src', 'demo.app.json'), '{"title":"Demo","version":"1.0"}\n');
  writeFileSync(join(dir, '.gitignore'), 'notes.txt\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  assert.deepEqual(appProblems(dir, 'demo'), [], 'a committed app with plain files ships');

  writeFileSync(join(dir, 'appstore-src', 'demo', 'notes.txt'), 'private notes');
  writeFileSync(join(dir, 'appstore-src', 'demo', 'extra.js'), 'x();\n');
  const found = appProblems(dir, 'demo').join('\n');
  assert.match(found, /appstore-src\/demo\/notes\.txt: not as the last commit holds it \(ignored\)/);
  assert.match(found, /appstore-src\/demo\/extra\.js: not as the last commit holds it \(changed or new\)/);

  rmSync(join(dir, 'appstore-src', 'demo', 'notes.txt'));
  rmSync(join(dir, 'appstore-src', 'demo', 'extra.js'));
  writeFileSync(join(dir, 'appstore-src', 'demo', '.env'), 'KEY=1\n');
  writeFileSync(join(dir, 'appstore-src', 'demo', 'app.js'), '// he asked for this line\nrun();\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'two');
  const committed = appProblems(dir, 'demo').join('\n');
  assert.match(committed, /appstore-src\/demo\/\.env: a name that starts with a dot never ships/, 'even a committed dot-file');
  assert.match(committed, /appstore-src\/demo\/app\.js:1: what he said or asked/);
});
