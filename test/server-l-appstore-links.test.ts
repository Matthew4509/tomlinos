// The app store deletes an app's folder (and what a stopped download left) without following a link out of it
// (server/lib/folders.php, used by server/lib/appstore.php and the updater): a link to a folder, inside the app's
// folder or the app's folder itself, is removed itself, never emptied, since the folder it points at may be people's
// data (C35). The links are real ones: a junction on Windows (no special right needed), a symbolic link elsewhere;
// where the host refuses to make one, the test is skipped.
// Needs PHP (PHP_BIN, or php on the PATH); runs it on the command line, no server.
//   node --test test/server-l-appstore-links.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

function php(code: string, data: string, web: string): string {
  const r = spawnSync(PHP, ['-r', `require 'server/lib/appstore.php'; $data = getenv('DATA'); $web = getenv('WEB'); ${code}`],
    { cwd: root, env: { ...process.env, DATA: data, WEB: web }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim();
}

/** A link at $path to the folder $target, or false when this host will not make one. */
function link(target: string, path: string): boolean {
  try {
    symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** A folder of someone's own, outside the app store's folders, with one file in it. */
function theirs(base: string, name: string): string {
  const dir = join(base, name);
  mkdirSync(join(dir, 'photos'), { recursive: true });
  writeFileSync(join(dir, 'photos', 'cat.jpg'), 'precious');
  return dir;
}

/** Puts tetris on the list of apps on this server: an app not on it is refused, its folder left alone (W22-P2-3). */
const onTheList = (data: string) => writeFileSync(join(data, 'appstore.json'), '{"tetris":{"title":"Tetris"}}');

function folders(): { base: string; data: string; web: string; apps: string } {
  const base = tempDir('tomlinos-l-links-');
  const data = join(base, 'data');
  const web = join(base, 'web');
  mkdirSync(data, { recursive: true });
  mkdirSync(join(web, 'apps'), { recursive: true });
  return { base, data, web, apps: join(web, 'apps') };
}

test('C35: deleting an app removes a link inside its folder, never what the link points at', { skip: noPhp }, (t) => {
  const f = folders();
  const keep = theirs(f.base, 'their-data');
  mkdirSync(join(f.apps, 'tetris'));
  writeFileSync(join(f.apps, 'tetris', 'index.html'), 'x');
  if (!link(keep, join(f.apps, 'tetris', 'saves'))) return t.skip('this host will not make a link to a folder');
  onTheList(f.data);
  assert.equal(php(`appstore_delete('tetris', $data, $web); echo 'done';`, f.data, f.web), 'done');
  assert.equal(readFileSync(join(keep, 'photos', 'cat.jpg'), 'utf8'), 'precious', 'the linked folder lost its files');
  assert.equal(existsSync(join(f.apps, 'tetris')), false, "the app's folder is still there");
  assert.equal(existsSync(join(f.apps, 'tetris.deleting')), false, 'the folder set aside to delete is still there');
});

test('C35: an app whose folder is itself a link: the link goes, the folder it points at keeps its files', { skip: noPhp }, (t) => {
  const f = folders();
  const keep = theirs(f.base, 'their-app');
  writeFileSync(join(keep, 'index.html'), 'x');
  if (!link(keep, join(f.apps, 'tetris'))) return t.skip('this host will not make a link to a folder');
  onTheList(f.data);
  assert.equal(php(`appstore_delete('tetris', $data, $web); echo 'done';`, f.data, f.web), 'done');
  assert.equal(readFileSync(join(keep, 'photos', 'cat.jpg'), 'utf8'), 'precious', 'the linked folder lost its files');
  assert.ok(existsSync(join(keep, 'index.html')));
  assert.equal(existsSync(join(f.apps, 'tetris')) || existsSync(join(f.apps, 'tetris.deleting')), false, 'the link is still there');
});

test('C35: tidying a stopped download removes a half-unpacked folder that is a link, not what it points at', { skip: noPhp }, (t) => {
  const f = folders();
  const keep = theirs(f.base, 'their-files');
  if (!link(keep, join(f.apps, 'tetris.new'))) return t.skip('this host will not make a link to a folder');
  assert.equal(php(`appstore_mend($data, $web); echo 'done';`, f.data, f.web), 'done');
  assert.equal(readFileSync(join(keep, 'photos', 'cat.jpg'), 'utf8'), 'precious', 'the linked folder lost its files');
  assert.equal(existsSync(join(f.apps, 'tetris.new')), false, 'the link is still there');
});
