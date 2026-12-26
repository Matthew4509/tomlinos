// W26-P1-3: while another program held the compressed book list (books-cache/gutenberg.json.gz), the library index
// answered 200 with the gzip headers and an empty body, so the Reader said "Unexpected end of JSON input". Now the list
// is read whole before anything is sent: the plain list goes out when the compressed one cannot be read, and 503 with
// Retry-After when neither can. A held file is played here by a stream wrapper that refuses to open the files named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PHP, hasPhp } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
const noPhp = !hasPhp && 'no PHP';

/** Serves "index" with the files whose names end in one of `held` refusing to open; prints the code, then the body's length and start. */
function serve(dir: string, held: string[]): string {
  const code = `
    class Held {
      public $context; private $h;
      static function real(string $p): string { return substr($p, 7); }
      static function held(string $p): bool { foreach (json_decode(getenv('HELD')) as $end) if (str_ends_with($p, $end)) return true; return false; }
      function stream_open($p, $mode, $o, &$opened) { if (self::held($p)) return false; $this->h = fopen(self::real($p), $mode); return (bool) $this->h; }
      function stream_read($n) { return fread($this->h, $n); }
      function stream_write($d) { return fwrite($this->h, $d); }
      function stream_eof() { return feof($this->h); }
      function stream_stat() { return fstat($this->h); }
      function stream_close() { fclose($this->h); }
      function url_stat($p, $f) { return @stat(self::real($p)); }
    }
    stream_wrapper_register('held', 'Held');
    $_SERVER['HTTP_ACCEPT_ENCODING'] = 'gzip';
    ob_start();
    gutenberg_serve('index', 'held://' . getenv('DIR') . '/books', 'held://' . getenv('DIR') . '/cache');
    $body = ob_get_clean();
    echo http_response_code() ?: 200, ' ', strlen($body), ' ', substr($body, 0, 40);`;
  const r = spawnSync(PHP, ['-d', `error_log=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-r', `require_once 'server/lib/gutenberg.php'; ${code}`],
    { cwd: root, env: { ...process.env, DIR: dir.replace(/\\/g, '/'), HELD: JSON.stringify(held) }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function setUp(): string {
  const d = mkdtempSync(join(tmpdir(), 'tomlinos-gutenberg-'));
  mkdirSync(join(d, 'books'));
  mkdirSync(join(d, 'cache'));
  const list = JSON.stringify([{ id: 1, title: 'A book' }]);
  writeFileSync(join(d, 'books', 'gutenberg.json'), list);
  writeFileSync(join(d, 'cache', 'gutenberg.json.gz'), gzipSync(list));
  // The compressed copy is newer than the list, so it is not made again.
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(d, 'cache', 'gutenberg.json.gz'), later, later);
  return d;
}

test('W26-P1-3: a held compressed book list sends the plain list, not an empty answer', { skip: noPhp }, () => {
  const d = setUp();
  try {
    assert.match(serve(d, []), /^200 \d+ /, 'the compressed list is sent when it can be read');
    assert.equal(serve(d, ['gutenberg.json.gz']), '200 27 [{"id":1,"title":"A book"}]');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('W26-P1-3: when neither copy of the book list can be read, the answer is 503 "try again", not 200 and nothing', { skip: noPhp }, () => {
  const d = setUp();
  try {
    assert.match(serve(d, ['gutenberg.json.gz', 'gutenberg.json']), /^503 \d+ The book list is on this server/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
