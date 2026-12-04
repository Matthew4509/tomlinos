// The one way the page asks its own server for JSON (auth.php, mail.php, models.php and the rest): this site only, the
// desktop's own header (which another site cannot send), the session cookie (HttpOnly; no script sees it), and the
// server's words when it refuses. A 200 that is not the server's JSON is never taken as success.

/** A refusal from the server, with its words (fault, reason, way out) and whether it means "signed out" or "locked". */
export class AuthFailure extends Error {
  readonly status: number;
  readonly data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
  get signedOut(): boolean {
    return this.data.auth === 'signin';
  }
  get locked(): boolean {
    return this.data.auth === 'locked';
  }
}

export const UNREACHABLE = "The desktop's server could not be reached. Check the connection, then try again.";
export const UNREADABLE = "The server's answer could not be read. Try again; if it keeps happening, the server needs looking at.";
const errorWords = (status: number) => `The server answered with an error (${status}). Try again; if it keeps happening, the server needs looking at.`;

export interface FetchJsonOptions {
  /** Sent as JSON with POST; without it the request is a GET. */
  body?: unknown;
  signal?: AbortSignal;
}

/** Sends the request. A network failure becomes an `AuthFailure` (status 0); a stop by `signal` stays an AbortError. */
export async function desktopFetch(url: string, options: FetchJsonOptions = {}): Promise<Response> {
  const post = options.body !== undefined;
  try {
    return await fetch(url, {
      method: post ? 'POST' : 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'X-Desktop-Store': '1', ...(post ? { 'Content-Type': 'application/json' } : {}) },
      body: post ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new AuthFailure(0, UNREACHABLE, {});
  }
}

/** Reads an answer's body: `data` is the JSON object ({} for an empty body), `readable` false when it was not JSON. */
async function readBody(res: Response): Promise<{ data: Record<string, unknown>; readable: boolean }> {
  try {
    const text = await res.text();
    if (!text.trim()) return { data: {}, readable: true };
    const parsed: unknown = JSON.parse(text);
    return { data: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}, readable: true };
  } catch {
    return { data: {}, readable: false };
  }
}

/** The refusal for an answer that is not a plain JSON success: the server's words when it gave some. */
export async function refusalOf(res: Response): Promise<AuthFailure> {
  const { data } = await readBody(res);
  return new AuthFailure(res.status, typeof data.error === 'string' ? data.error : errorWords(res.status), data);
}

/**
 * The server's JSON answer. Throws an `AuthFailure` for a refusal (with the server's words), and for a 200 that is not
 * the server's JSON (a web page from a proxy, a PHP notice before the answer): what was asked may or may not have happened.
 */
export async function answerOf<T>(res: Response): Promise<T> {
  const { data, readable } = await readBody(res);
  if (!res.ok) throw new AuthFailure(res.status, typeof data.error === 'string' ? data.error : errorWords(res.status), data);
  if (!readable) throw new AuthFailure(res.status, UNREADABLE, {});
  return data as T;
}

export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  return answerOf<T>(await desktopFetch(url, options));
}
