// PHP for the tests that run it directly: PHP_BIN if set, else "php" on the PATH.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PHP = process.env.PHP_BIN ?? 'php';

// Every PHP the tests start (they pass process.env on) also reads test/php-ini, which turns opcache off: test servers
// running side by side on Windows can share and corrupt its memory, and a script then calls the wrong function. Added
// after PHP's own scan folder (the leading separator), so a system PHP keeps the extensions it loads from there.
const testIni = join(dirname(fileURLToPath(import.meta.url)), 'php-ini');
if (!(process.env.PHP_INI_SCAN_DIR ?? '').split(delimiter).includes(testIni)) {
  process.env.PHP_INI_SCAN_DIR = `${process.env.PHP_INI_SCAN_DIR ?? ''}${delimiter}${testIni}`;
}

export const hasPhp = (() => {
  try { return spawnSync(PHP, ['-v'], { stdio: 'ignore' }).status === 0; } catch { return false; }
})();

// Without PHP the PHP tests skip, which reads as a pass: each test file that needs PHP says so in one line when it ends,
// and REQUIRE_PHP=1 (for a release check) makes the run fail instead.
if (!hasPhp) {
  const file = process.argv.find(a => /\.test\.ts$/.test(a));
  const where = file ? `${file.replace(/^.*[\\/](test[\\/])/, '$1')}: ` : '';
  if (process.env.REQUIRE_PHP === '1') {
    throw new Error(`${where}PHP was not found ("${PHP}"; set PHP_BIN or put php on the PATH), and REQUIRE_PHP=1 says the PHP tests must run.`);
  }
  process.on('exit', () => {
    process.stderr.write(`${where}PHP was not found ("${PHP}"), so this file's PHP tests were skipped (see "skipped" in the summary). Set PHP_BIN, or REQUIRE_PHP=1 to fail instead.\n`);
  });
}

// A portable Windows PHP ships openssl, curl and sodium unloaded beside it in ext/; a system PHP already loads them.
// The folder is found from the PHP that actually runs, so "php" found on the PATH works the same as a full PHP_BIN,
// and an extension that PHP already has loaded is left out: naming it again prints "Module is already loaded"
// warnings into the output the tests read.
const phpFacts = (() => {
  try {
    const r = spawnSync(PHP, ['-r', 'echo PHP_BINARY, "\\n", strtolower(implode(",", get_loaded_extensions()));'], { encoding: 'utf8' });
    if (r.status !== 0) return null;
    const [binary = '', loaded = ''] = r.stdout.trim().split(/\r?\n/);
    return { dir: join(dirname(binary), 'ext'), loaded: new Set(loaded.split(',')) };
  } catch { return null; }
})();

export function extFlags(...names: string[]): string[] {
  if (!phpFacts || !existsSync(phpFacts.dir)) return [];
  const wanted = names.filter(n => !phpFacts.loaded.has(n.toLowerCase()) && existsSync(join(phpFacts.dir, `php_${n}.dll`)));
  return wanted.length ? ['-d', `extension_dir=${phpFacts.dir}`, ...wanted.flatMap(n => ['-d', `extension=${n}`])] : [];
}

/**
 * Throws when something already answers on the port a test is about to give its own PHP server. An earlier run's server
 * left behind (with its own data folder and its brakes) otherwise answers instead, and the tests fail for no reason of
 * their own (a 429 where a 409 was expected, then everything after it).
 */
export async function portFree(port: number): Promise<void> {
  const { connect } = await import('node:net');
  const taken = await new Promise<boolean>(resolve => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
  if (taken) throw new Error(`Port ${port} is already in use, so this test's own PHP server cannot start there. An earlier run may have left a php -S behind: find it with  netstat -ano | findstr :${port}  and stop it, then run the tests again.`);
}
