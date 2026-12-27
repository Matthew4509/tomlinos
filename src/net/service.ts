// The page's side of the desktop's smaller server APIs (mail.php, models.php and the like), which sit beside auth.php. The same
// rules as the accounts API: this site only, the desktop's own header, the session cookie (HttpOnly; no script sees
// it), and the server's words when it refuses; all of it in fetchjson.ts.
import { desktopFetch, fetchJson, refusalOf, sendBytesJson } from './fetchjson.ts';

export class ServiceApi {
  private base: string;

  /** `authPath` is the accounts API's address ("/api/auth.php"); `name` is the service ("mail"). */
  constructor(authPath: string, name: string) {
    if (!/^[a-z]+$/.test(name) || !/^\/[\w/-]*auth\.php$/.test(authPath)) throw new Error('Bad service address');
    this.base = authPath.replace(/auth\.php$/, `${name}.php`);
  }

  call<T>(op: string, options: { query?: Record<string, string>; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
    const q = new URLSearchParams({ op, ...(options.query ?? {}) });
    return fetchJson<T>(`${this.base}?${q}`, { body: options.body, signal: options.signal });
  }

  /** A POST of raw bytes (a piece of a file), with its details in the address; the answer is JSON as for `call`. */
  sendBytes<T>(op: string, query: Record<string, string>, bytes: Blob, signal?: AbortSignal): Promise<T> {
    return sendBytesJson<T>(`${this.base}?${new URLSearchParams({ op, ...query })}`, bytes, signal);
  }

  /**
   * A POST whose answer arrives as lines of JSON while the server writes it (ai.php's chat). Each line goes to `onLine`
   * as it comes. A refusal before anything is written arrives as a normal error answer and throws like `call`. A line
   * that is not a JSON object (a server fault's web page in the middle of the answer) is passed over, never thrown on, so
   * the lines that came stay; how many were passed over is returned.
   */
  async stream(op: string, body: unknown, onLine: (line: Record<string, unknown>) => void, signal?: AbortSignal): Promise<{ unreadable: number }> {
    const res = await desktopFetch(`${this.base}?${new URLSearchParams({ op })}`, { body, signal });
    if (!res.ok || !res.body || !/ndjson/.test(res.headers.get('Content-Type') ?? '')) throw await refusalOf(res);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    let unreadable = 0;
    const take = (text: string) => {
      const line = text.trim();
      if (!line) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) onLine(parsed as Record<string, unknown>);
      else unreadable++;
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += value;
      let nl: number;
      while ((nl = rest.indexOf('\n')) >= 0) {
        take(rest.slice(0, nl));
        rest = rest.slice(nl + 1);
      }
    }
    take(rest);
    return { unreadable };
  }
}
