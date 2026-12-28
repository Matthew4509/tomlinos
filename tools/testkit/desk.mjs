// Starting things for the test kit: TOMLIN OS on PHP's own server with a new empty data folder, a real Chrome, and
// the owner's first sign-in. Used by run.mjs and speed.mjs.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function findChrome(given) {
  const tries = [given, process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].filter(Boolean);
  const found = tries.find(p => existsSync(p));
  if (!found) throw new Error('Chrome was not found. Give its full path with --chrome.');
  return found;
}

/** Keeps a page running at full speed when its window is covered or in the background. */
export const AWAKE_ARGS = ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'];

const listening = port => new Promise(resolve => {
  const s = createConnection({ port, host: '127.0.0.1' });
  s.on('connect', () => (s.destroy(), resolve(true)));
  s.on('error', () => resolve(false));
});

/** PHP's flags for this desktop: opcache off, and on a portable Windows PHP the extensions its php.ini leaves off. */
function phpFlags(php) {
  const flags = ['-d', 'opcache.enable=0', '-d', 'display_errors=0', '-d', 'post_max_size=300M', '-d', 'upload_max_filesize=300M'];
  const ask = spawnSync(php, ['-r', 'echo PHP_BINARY;'], { encoding: 'utf8' });
  if (ask.status !== 0) throw new Error(`PHP did not run (${php}). Put php on PATH, or give --php with php.exe's full path.`);
  const dir = dirname(ask.stdout.trim()).replaceAll('\\', '/');
  if (existsSync(join(dir, 'ext/php_openssl.dll'))) {
    flags.push('-d', `extension_dir=${dir}/ext`, '-d', 'extension=openssl', '-d', 'extension=mbstring', '-d', 'extension=curl', '-d', `openssl.cafile=${dir}/extras/cacert.pem`);
  }
  return flags;
}

/** TOMLIN OS on a new empty data folder, removed again by stop(). */
export async function startDesktopServer({ php, port }) {
  if (!existsSync(join(ROOT, 'out', 'index.html'))) {
    console.log('Building TOMLIN OS first...');
    execFileSync(process.execPath, [join(ROOT, 'tools', 'build.mjs')], { cwd: ROOT, stdio: 'inherit' });
  }
  if (await listening(port)) throw new Error(`Port ${port} is in use. Stop what is on it, or give --port.`);
  const bin = php || process.env.PHP_BIN || 'php';
  const data = mkdtempSync(join(tmpdir(), 'tomlinos-testkit-'));
  const child = spawn(bin, [...phpFlags(bin), '-S', `127.0.0.1:${port}`, '-t', 'out', 'server/dev-router.php'], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, DESKTOP_DATA_DIR: data },
  });
  const stop = () => {
    child.kill();
    try {
      rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      console.log(`Note: the test data folder could not be removed: ${data}`);
    }
  };
  for (let i = 0; i < 50 && !(await listening(port)); i++) await new Promise(r => setTimeout(r, 100));
  if (!(await listening(port))) {
    stop();
    throw new Error('The desktop server did not start.');
  }
  return { url: `http://127.0.0.1:${port}`, stop };
}

/**
 * Sets up the owner of a NEW desktop and returns the password made for it. A desktop that is already set up is refused:
 * the kit empties the Desktop, Documents and Pictures folders between tasks, so it never touches one in use.
 */
export async function setUpOwner(page, url) {
  const password = `kit-${randomBytes(12).toString('hex')}`;
  await page.goto(url);
  const first = page.locator('.gate h1', { hasText: 'Set up this desktop' });
  try {
    await first.waitFor({ timeout: 30000 });
  } catch {
    throw new Error(`${url} is not a new desktop (no "Set up this desktop" screen). The kit only runs against a fresh, empty data folder.`);
  }
  await page.getByLabel('Your name').fill('Test Owner');
  await page.locator('.gate input.gate-input').last().fill(password);
  await page.locator('.gate-encrypt').uncheck();
  await page.locator('.gate-go').click();
  await page.locator('.gate h1', { hasText: 'Your recovery key' }).waitFor({ timeout: 30000 });
  await page.locator('.gate .check-row input').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#desktop .item').first().waitFor({ timeout: 30000 });
  return password;
}
