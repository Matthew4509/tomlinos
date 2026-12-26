// The app store's server side (server/lib/appstore.php) on a throw-away data folder and web root, through PHP; the
// app zips come from a folder (DESKTOP_APPSTORE_DIR), and nothing reaches the internet.
// W22-P1-1: a list of apps that could not be read for a moment read as "no apps here", so every open store app closed
// as "deleted from this server". W22-P1-3: a list of the wrong shape was not taken as damaged, and the next change
// wrote it back holding only that change. W22-P2-1: a leftover <id>.old came back after the app was deleted.
// W22-P2-2: a title of only spaces gave a tile with no name. W22-P2-8: two files whose names differ only in capitals
// were both taken. W22-P2-10: a catalogue starting with a byte-order mark was "not signed by TOMLIN OS".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';
type Server = { base: string; data: string; web: string; zips: string };

function server(): Server {
  const base = mkdtempSync(join(tmpdir(), 'tomlinos-w22-'));
  const s = { base, data: join(base, 'data'), web: join(base, 'web'), zips: join(base, 'zips') };
  for (const d of [s.data, s.web, s.zips]) mkdirSync(d, { recursive: true });
  return s;
}
function appZip(s: Server, id: string, files: Record<string, string>): Record<string, unknown> {
  const path = join(s.zips, `${id}.zip`);
  const r = spawnSync(PHP, [...extFlags('zip'), '-r', `$z = new ZipArchive(); $z->open(getenv('ZIP'), ZipArchive::CREATE | ZipArchive::OVERWRITE); foreach (json_decode(getenv('F'), true) as $n => $b) { $z->addFromString($n, $b); } $z->close();`],
    { env: { ...process.env, ZIP: path, F: JSON.stringify(files) }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const sha = createHash('sha256').update(readFileSync(path)).digest('hex');
  return { id, title: id, icon: 'app', kind: 'games', version: '1.0', size: [640, 480], sha256: sha, zips: [`https://example.com/${id}.zip`] };
}
function store(s: Server, code: string, env: Record<string, string> = {}): string {
  const r = spawnSync(PHP, [...extFlags('zip', 'openssl', 'sodium'), '-d', `error_log=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-r', `require 'server/lib/appstore.php'; $data = getenv('DATA'); $web = getenv('WEB'); try { ${code} } catch (RuntimeException $e) { echo 'ERR ', get_class($e), ' ', $e->getMessage(); }`],
    { cwd: root, env: { ...process.env, DATA: s.data, WEB: s.web, DESKTOP_APPSTORE_DIR: s.zips, ...env }, encoding: 'utf8' });
  return (r.stdout + r.stderr).trim();
}
const download = (app: Record<string, unknown>) => `echo appstore_download(json_decode(${JSON.stringify(JSON.stringify(app))}, true), $data, $web)['id'];`;
const here = (s: Server) => store(s, 'echo json_encode(array_keys(appstore_here($data, $web)));');

test('W22-P1-1: a list of apps that cannot be read just now is not "no apps here"', { skip: noPhp }, () => {
  const s = server();
  try {
    assert.equal(store(s, download(appZip(s, 'alpha', { 'index.html': 'A' }))), 'alpha');
    const list = join(s.data, 'appstore.json');
    const saved = readFileSync(list);
    rmSync(list);
    mkdirSync(list); // there, but not readable as a file
    assert.match(here(s), /^ERR JsonFileUnreadable /, 'answered 503 "try again", not an empty list');
    rmSync(list, { recursive: true });
    // Damaged (cut short): the apps whose folders are there are still listed, by their id.
    writeFileSync(list, saved.subarray(0, 10));
    assert.equal(here(s), '["alpha"]');
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('W22-P1-3: a list of the wrong shape is set aside as damaged, and the next change keeps the other apps', { skip: noPhp }, () => {
  for (const shape of ['[1,2]', '{"alpha":"text","beta":"text"}']) {
    const s = server();
    try {
      assert.equal(store(s, download(appZip(s, 'alpha', { 'index.html': 'A' }))), 'alpha');
      assert.equal(store(s, download(appZip(s, 'beta', { 'index.html': 'B' }))), 'beta');
      writeFileSync(join(s.data, 'appstore.json'), shape);
      assert.equal(here(s), '["alpha","beta"]', `read as damaged (${shape})`);
      assert.equal(store(s, `appstore_delete('beta', $data, $web); echo 'ok';`), 'ok');
      assert.equal(here(s), '["alpha"]', `alpha kept after the delete (${shape})`);
      assert.equal(readdirSync(s.data).filter(n => n.startsWith('appstore.damaged')).length, 1, 'the damaged list was kept aside');
    } finally {
      rmSync(s.base, { recursive: true, force: true });
    }
  }
});

test('W22-P2-1: a leftover <id>.old does not come back after the app is deleted', { skip: noPhp }, () => {
  const s = server();
  try {
    assert.equal(store(s, download(appZip(s, 'alpha', { 'index.html': 'A' }))), 'alpha');
    mkdirSync(join(s.web, 'apps', 'alpha.old'));
    writeFileSync(join(s.web, 'apps', 'alpha.old', 'index.html'), 'old copy');
    assert.equal(store(s, `appstore_delete('alpha', $data, $web); echo 'ok';`), 'ok');
    assert.equal(here(s), '[]');
    assert.ok(!existsSync(join(s.web, 'apps', 'alpha')), 'the old copy was put back in apps/alpha');
    assert.ok(!existsSync(join(s.web, 'apps', 'alpha.old')), 'the old copy is still there');
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('W22-P2-2: a catalogue title of only spaces is shown as the app\'s id', { skip: noPhp }, () => {
  const s = server();
  try {
    const out = store(s, `echo appstore_clean_app(['id' => 'alpha', 'title' => '   ', 'version' => '1.0', 'sha256' => str_repeat('a', 64), 'zips' => ['https://example.com/a.zip']])['title'];`);
    assert.equal(out, 'alpha');
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('W22-P2-8: an app zip with two files whose names differ only in capitals is refused, with nothing left behind', { skip: noPhp }, () => {
  const s = server();
  try {
    const out = store(s, download(appZip(s, 'clash', { 'index.html': 'one', 'INDEX.HTML': 'two' })));
    assert.match(out, /^ERR RuntimeException "clash" holds two files whose names differ only in capital letters \((index\.html and INDEX\.HTML|INDEX\.HTML and index\.html)\)\. Nothing was changed\.$/);
    assert.deepEqual(readdirSync(join(s.web, 'apps')).filter(n => n !== '.htaccess'), []);
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

test('W22-P2-10: a signed catalogue file that starts with a byte-order mark is read; a missing one is said to be missing', { skip: noPhp }, () => {
  const s = server();
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64');
    const catalogue = JSON.stringify({ made: 1, apps: [appZip(s, 'alpha', { 'index.html': 'A' })] });
    const signed = JSON.stringify({ catalogue: Buffer.from(catalogue).toString('base64'), sig: sign(null, Buffer.from(catalogue), privateKey).toString('base64') });
    const ask = `echo json_encode(array_column(appstore_catalogue([]), 'id'));`;
    assert.match(store(s, ask, { DESKTOP_APPSTORE_KEY: pub }), /^ERR RuntimeException The app store's test folder has no catalogue\.json/);
    writeFileSync(join(s.zips, 'catalogue.json'), '\uFEFF' + signed);
    assert.equal(store(s, ask, { DESKTOP_APPSTORE_KEY: pub }), '["alpha"]');
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

// W22-P2-3: deleting an app that is not on the list answered "done", removed a folder put in apps/ by hand, and used up
// the owner's code. It is refused before the code is used, and the folder is left alone.
test('W22-P2-3: deleting an app that is not on this server is refused, the code is not used, and a hand-made folder stays', { skip: noPhp }, () => {
  const s = server();
  try {
    mkdirSync(join(s.web, 'apps', 'zzz'), { recursive: true });
    writeFileSync(join(s.web, 'apps', 'zzz', 'index.html'), 'by hand');
    writeFileSync(join(s.data, 'appstore.json'), '{}');
    const out = store(s, `try { appstore_delete('zzz', $data, $web, static function () { echo 'SPENT '; }); echo 'ok'; } catch (RuntimeException $e) { echo 'ERR ', $e->getCode(), ' ', $e->getMessage(); }`);
    assert.equal(out, 'ERR 404 There is no app by that name on this server. Nothing was changed.');
    assert.ok(existsSync(join(s.web, 'apps', 'zzz', 'index.html')), 'the hand-made folder was removed');
    assert.match(store(s, `try { appstore_delete('explorer', $data, $web, static function () { echo 'SPENT '; }); } catch (RuntimeException $e) { echo 'ERR ', $e->getCode(); }`), /^ERR 404$/);
    // A listed app is still deleted, and its code used once.
    assert.equal(store(s, download(appZip(s, 'alpha', { 'index.html': 'A' }))), 'alpha');
    assert.equal(store(s, `appstore_delete('alpha', $data, $web, static function () { echo 'SPENT '; }); echo 'ok';`), 'SPENT ok');
    assert.equal(here(s), '[]');
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});

// W22-P2-11: the owner's two-step or recovery code was used up before the app's folder was moved, so a folder in use
// ("Nothing was changed") still cost a code. The folder is moved first now; only then is the code used.
test('W22-P2-11: a delete or update refused because the folder is in use does not use up the code', { skip: noPhp || (process.platform !== 'win32' && 'a folder with an open file can be moved here') }, () => {
  const s = server();
  try {
    assert.equal(store(s, download(appZip(s, 'alpha', { 'index.html': 'A' }))), 'alpha');
    const hold = `$held = fopen("$web/apps/alpha/index.html", 'r');`;
    const del = store(s, `${hold} appstore_delete('alpha', $data, $web, static function () { echo 'SPENT '; }); echo 'ok';`);
    assert.match(del, /^ERR RuntimeException The app could not be deleted \(its folder is in use\)\. Nothing was changed, and your code was not used\./);
    assert.equal(here(s), '["alpha"]');
    const newer = { ...appZip(s, 'alpha', { 'index.html': 'A2' }), version: '1.1' };
    const up = store(s, `${hold} echo appstore_download(json_decode(${JSON.stringify(JSON.stringify(newer))}, true), $data, $web, static function () { echo 'SPENT '; })['version'];`);
    assert.match(up, /^ERR RuntimeException The old copy of "alpha" could not be moved aside \(it is in use\)\. Nothing was changed, and your code was not used\./);
    assert.equal(readFileSync(join(s.web, 'apps', 'alpha', 'index.html'), 'utf8'), 'A');
    // Nothing held: each change uses its code once.
    assert.equal(store(s, `echo appstore_download(json_decode(${JSON.stringify(JSON.stringify(newer))}, true), $data, $web, static function () { echo 'SPENT '; })['version'];`), 'SPENT 1.1');
    // A code that turns out used meanwhile: the folders go back as they were.
    const refused = store(s, `appstore_delete('alpha', $data, $web, static function () { throw new RuntimeException('code used', 403); });`);
    assert.equal(refused, 'ERR RuntimeException code used');
    assert.equal(readFileSync(join(s.web, 'apps', 'alpha', 'index.html'), 'utf8'), 'A2');
    assert.equal(here(s), '["alpha"]');
  } finally {
    rmSync(s.base, { recursive: true, force: true });
  }
});
