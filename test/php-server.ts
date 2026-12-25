// A PHP test server (php -S) on a free port, for the test files that talk to the real server. The port is chosen by the
// system, not by hand, so test files running side by side (node --test runs files in parallel), or two checkouts
// running their tests at once, never meet on one port. Waits until PHP answers before it returns.
import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { createServer } from 'node:net';
import { PHP } from './php-bin.ts';

// Taken when this file loads, before a test file puts a stand-in in its place.
const realFetch = globalThis.fetch;

export interface PhpServer {
  /** The php -S process (kill it when the file's tests are done). */
  proc: ChildProcess;
  port: number;
  /** http://127.0.0.1:<port> */
  base: string;
}

export interface PhpServerOptions {
  /** The folder served (-t). Default: public. */
  docroot?: string;
  /** The router script, or null for none. Default: server/dev-router.php. */
  router?: string | null;
  /** PHP settings and extension flags given before -S (for example extFlags(...) or ['-d', 'display_errors=0']). */
  args?: string[];
  /** Added to this process's environment. */
  env?: NodeJS.ProcessEnv;
  /** The whole environment instead, as given (for a test that leaves some of this process's variables out). */
  wholeEnv?: NodeJS.ProcessEnv;
  cwd?: string;
  stdio?: StdioOptions;
  /** The address asked until PHP answers (any answer counts). Default: /storage.json. */
  probe?: string;
  /** How it is asked. Default: GET. */
  probeMethod?: string;
  /** How long to wait for the first answer, in milliseconds. Default: 10 seconds. */
  wait?: number;
}

/** A port nothing listens on just now, from the system. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const address = s.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      s.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

/**
 * Starts php -S on a free port and waits for its first answer. A port taken in the moment between choosing it and PHP
 * starting (PHP then ends at once) is tried again on another.
 */
export async function startPhp(options: PhpServerOptions = {}): Promise<PhpServer> {
  const { docroot = 'public', router = 'server/dev-router.php', args = [], env = {}, wholeEnv, cwd, stdio = 'ignore', probe = '/storage.json', probeMethod = 'GET', wait = 10_000 } = options;
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const proc = spawn(PHP, [...args, '-S', `127.0.0.1:${port}`, '-t', docroot, ...(router ? [router] : [])], { env: wholeEnv ?? { ...process.env, ...env }, cwd, stdio });
    let ended = false;
    proc.once('exit', () => { ended = true; });
    proc.once('error', () => { ended = true; });
    const until = Date.now() + wait;
    while (!ended && Date.now() < until) {
      try {
        const res = await realFetch(base + probe, { method: probeMethod });
        await res.body?.cancel();
        return { proc, port, base };
      } catch {
        await new Promise(r => setTimeout(r, 100));
      }
    }
    proc.kill();
    if (!ended) break;
  }
  throw new Error('PHP test server did not start');
}
