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

/** Said when the server refused a request because this page was opened for someone other than the session's person. */
export const OTHER_PERSON = "You signed in as someone else in another tab. This window was closed to keep your files apart. Unsaved work in it was not saved to the other person's files.";

// The person this page was opened for, named on every request to the desktop's server once someone is signed in. The
// session cookie is shared by every tab of the browser: after another tab signs in as someone else, the server refuses
// this page's requests (server/lib/auth.php auth_refuse_other_person) rather than act for the other person.
let pageUser = '';
let otherPerson: (() => void) | null = null;

/** Names the person this page was opened for ('' before anyone is signed in: nothing is named then). */
export function setPageUser(id: string): void {
  pageUser = id;
}

export function pageUserId(): string {
  return pageUser;
}

/** What the page does once the server says it was opened for someone else (it stops, and says so). */
export function onOtherPerson(handler: (() => void) | null): void {
  otherPerson = handler;
}

/** The headers every request to the desktop's server carries: its own header, and the page's person once known. */
export function desktopHeaders(): Record<string, string> {
  return { 'X-Desktop-Store': '1', ...(pageUser ? { 'X-Desktop-User': pageUser } : {}) };
}

/** Tells the page when an answer is the server's refusal for a page opened for someone else. */
export function noticeOtherPerson(res: Response): void {
  if (res.headers.get('X-Desktop-Refused') === 'other-person') otherPerson?.();
}

export interface FetchJsonOptions {
  /** Sent as JSON with POST; without it the request is a GET. */
  body?: unknown;
  signal?: AbortSignal;
}

/** Sends the request. A network failure becomes an `AuthFailure` (status 0); a stop by `signal` stays an AbortError. */
export async function desktopFetch(url: string, options: FetchJsonOptions = {}): Promise<Response> {
  const post = options.body !== undefined;
  try {
    const res = await fetch(url, {
      method: post ? 'POST' : 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { ...desktopHeaders(), ...(post ? { 'Content-Type': 'application/json' } : {}) },
      body: post ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
    noticeOtherPerson(res);
    return res;
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new AuthFailure(0, UNREACHABLE, {});
  }
}

/**
 * Reads an answer's body: `data` is the JSON object ({} for an empty body), `readable` false when it was not JSON,
 * `empty` true when nothing came at all.
 */
async function readBody(res: Response): Promise<{ data: Record<string, unknown>; readable: boolean; empty?: boolean }> {
  try {
    const text = await res.text();
    if (!text.trim()) return { data: {}, readable: true, empty: true };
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
 * the server's JSON (a web page from a proxy, a PHP notice before the answer, or nothing at all, as the server always
 * writes at least `[]`): what was asked may or may not have happened.
 */
export async function answerOf<T>(res: Response): Promise<T> {
  const { data, readable, empty } = await readBody(res);
  if (!res.ok) throw new AuthFailure(res.status, typeof data.error === 'string' ? data.error : errorWords(res.status), data);
  if (!readable || empty) throw new AuthFailure(res.status, UNREADABLE, {});
  return data as T;
}

/**
 * The person in an answer that should carry one (the `user` of a change made in My account). An answer without one
 * (a stand-in's `{"ok":true}`) is refused like an unreadable answer, so no change is taken as done on its word.
 */
export function answerUser<U extends { id: string }>(user: U | null | undefined): U {
  if (!user || typeof user !== 'object' || typeof user.id !== 'string' || !user.id) throw new AuthFailure(200, UNREADABLE, {});
  return user;
}

/** A POST of raw bytes to this site's API (the desktop's own header, octet-stream); the answer is read as fetchJson's. */
export async function sendBytesJson<T>(url: string, bytes: Blob, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { ...desktopHeaders(), 'Content-Type': 'application/octet-stream' }, body: bytes, signal });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new AuthFailure(0, UNREACHABLE, {});
  }
  noticeOtherPerson(res);
  return answerOf<T>(res);
}

export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  return answerOf<T>(await desktopFetch(url, options));
}

/**
 * The server's own time, as its answer's Date header says (every web server sends one), or null when it cannot be had
 * just now. For rules that must not trust this device's clock, such as the Recycle Bin's automatic clearing.
 */
export async function serverDate(): Promise<string | null> {
  try {
    const res = await fetch('./', { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' });
    return res.headers.get('date');
  } catch {
    return null;
  }
}
