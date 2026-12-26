// The store kept on this desktop's own server (server/api/store.php). It never keeps a copy in the browser, and it
// never falls back to the browser if the server cannot be reached: the person is told instead.
import { desktopHeaders, noticeOtherPerson } from '../net/fetchjson.ts';
import { collapseOps, StoreConflict, StoreError, type ChargeRule, type ReadWatch, type Store, type StoreOp, type StoreRecord } from './store.ts';

const OP_PUT = 1;
const OP_DEL = 2;
const OP_CHECK = 3;
const text = new TextEncoder();

/** The commit body server/lib/store.php parses: see store_parse_commit there. Little-endian lengths. */
export function encodeCommit(ops: StoreOp[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  const push = (bytes: Uint8Array) => {
    parts.push(bytes);
    size += bytes.length;
  };
  for (const o of collapseOps(ops).values()) {
    const key = text.encode(o.key);
    const expect = text.encode(o.expect);
    const head = new Uint8Array(1 + 2 + key.length + 1 + expect.length + (o.op === 'put' ? 4 : 0));
    const view = new DataView(head.buffer);
    let at = 0;
    view.setUint8(at, o.op === 'put' ? OP_PUT : o.op === 'del' ? OP_DEL : OP_CHECK);
    view.setUint16((at += 1), key.length, true);
    head.set(key, (at += 2));
    view.setUint8((at += key.length), expect.length);
    head.set(expect, (at += 1));
    at += expect.length;
    if (o.op === 'put') view.setUint32(at, o.data.length, true);
    push(head);
    if (o.op === 'put') push(o.data);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    body.set(p, at);
    at += p.length;
  }
  return body;
}

/** Said when a 200 answer did not come from the store (a proxy, a network sign-in page, a captive portal). */
const NOT_THE_STORE =
  "The answer did not come from this desktop's server (a network sign-in page or a proxy may be in the way), so it could not be read just now. Nothing was changed. Try again; if it keeps happening, check the connection.";

/** Said when fewer bytes of a file arrived than the server sent (the connection was cut part-way). */
export const CUT_SHORT = 'The file arrived cut short (the connection broke part-way), so it was not opened. Nothing was changed. Try again.';

function mediaType(res: Response): string {
  return (res.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Whether a 200 answer to a read is really the store's: store.php always sends its blob as octet-stream with the
 * record's version in X-Store-Version. Anything else (an HTML page from a proxy or a captive portal) is never taken as
 * the file's bytes, or an app could open that page as the file and save it over the real one.
 */
function isStoreRecord(res: Response): boolean {
  return mediaType(res) === 'application/octet-stream' && !!res.headers.get('X-Store-Version');
}

/** The store's own "not there" when asked with absent=empty: octet-stream, X-Store-Absent: 1 and no version. */
function isStoreAbsent(res: Response): boolean {
  return mediaType(res) === 'application/octet-stream' && res.headers.get('X-Store-Absent') === '1' && !res.headers.get('X-Store-Version');
}

/**
 * A record's bytes. With someone listening, they are read as they come and each piece is told (the whole size from
 * Content-Length, unless the answer was compressed on the way, when that is not the size of what is read).
 */
async function bodyBytes(res: Response, watch?: ReadWatch): Promise<Uint8Array> {
  const progress = watch?.progress;
  if (!progress || !res.body) return new Uint8Array(await res.arrayBuffer());
  const length = Number(res.headers.get('Content-Length'));
  const packed = (res.headers.get('Content-Encoding') ?? 'identity').toLowerCase() !== 'identity';
  const total = !packed && Number.isSafeInteger(length) && length > 0 ? length : null;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  progress(0, total);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    progress(got, total !== null && got <= total ? total : null);
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(got);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The JSON of a 200 answer, or the plain "not the store" error when it is not JSON (an HTML page, say). */
async function storeJson(res: Response, message = NOT_THE_STORE): Promise<Record<string, unknown>> {
  if (mediaType(res) === 'application/json') {
    try {
      const body = await res.json();
      if (body && typeof body === 'object') return body as Record<string, unknown>;
    } catch {
      // Falls through to the plain message.
    }
  }
  throw new StoreError(message);
}

const SAVE_NOT_CONFIRMED =
  "The answer did not come from this desktop's server (a network sign-in page or a proxy may be in the way), so this may not have been saved. Save again; if it keeps happening, check the connection.";
/** A save that got no answer at all (refused, cut off, or its reply lost on the way back): it may still have landed. */
const SAVE_UNHEARD =
  "The desktop's server could not be reached, or its answer was lost on the way, so this may not have been saved. Check the connection, then save again.";

async function serverMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (body && typeof body.error === 'string') return body.error;
  } catch {
    // Not JSON: fall through to the general message.
  }
  return `The desktop's server answered with an error (${res.status}). Try again; if it keeps happening, the server needs looking at.`;
}

export class ServerStore implements Store {
  readonly label = "this desktop's server";
  /** Told when the server says the person is signed out (401) or the screen is locked (423), so the page can ask. */
  onAuthLost: ((kind: 'signin' | 'locked', message: string) => void) | null = null;
  /** Told when a save was refused because encryption was switched on or off elsewhere, so the page can catch up. */
  onVaultChanged: (() => void) | null = null;
  private api: string;

  constructor(api: string) {
    this.api = api;
  }

  /**
   * `unheard`: the words when no answer comes back. A read changes nothing either way; a save may have been taken by
   * the server before the answer was lost, so it must not say "Nothing was changed".
   */
  private async send(url: string, init: RequestInit, unheard = "The desktop's server could not be reached. Check the connection, then try again. Nothing was changed."): Promise<Response> {
    try {
      const res = await fetch(url, {
        ...init,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { ...desktopHeaders(), ...(init.headers ?? {}) },
      });
      noticeOtherPerson(res);
      return res;
    } catch (error) {
      // Stopped on purpose (the read's own signal): that, not "could not be reached".
      if (init.signal?.aborted) throw error;
      throw new StoreError(unheard);
    }
  }

  private async failure(res: Response): Promise<StoreError> {
    const message = await serverMessage(res);
    if (res.status === 401 || res.status === 423) this.onAuthLost?.(res.status === 423 ? 'locked' : 'signin', message);
    return new StoreError(message, res.status);
  }

  async get(key: string, watch?: ReadWatch): Promise<StoreRecord | null> {
    // absent=empty: "not there" comes back as a 200 the store marks, not a 404, which the browser would print as an
    // error in the console (the top folder of a new account is read before it is made, at every first start).
    // Only that marked answer means "not there". A 404 is not: the store never sends one when asked this way, so it
    // comes from something else (a host's "not found" page while its files are swapped in an update, a proxy), and
    // taken as "not there" it would let a settings file start again from empty over the person's real one.
    return this.recordOf(await this.send(`${this.api}?key=${encodeURIComponent(key)}&absent=empty`, { method: 'GET', signal: watch?.signal }), watch);
  }

  /** As get, sending the version held: the server answers 304, with no body, when the record still has it. */
  async getIfChanged(key: string, version: string): Promise<StoreRecord | null | 'same'> {
    const res = await this.send(`${this.api}?key=${encodeURIComponent(key)}&absent=empty`, { method: 'GET', headers: { 'If-None-Match': version } });
    if (res.status === 304) return 'same';
    return this.recordOf(res);
  }

  private async recordOf(res: Response, watch?: ReadWatch): Promise<StoreRecord | null> {
    if (!res.ok) throw await this.failure(res);
    if (isStoreAbsent(res)) {
      await res.arrayBuffer().catch(() => undefined);
      return null;
    }
    if (!isStoreRecord(res)) throw new StoreError(NOT_THE_STORE);
    const version = res.headers.get('X-Store-Version') ?? '';
    const data = await bodyBytes(res, watch);
    // The server says how many bytes it sent (X-Store-Bytes): fewer arrived, so the reply was cut short on the way. Said
    // so, never taken as the file (an encrypted one would read as changed on the server, L7).
    const sent = Number(res.headers.get('X-Store-Bytes') ?? NaN);
    if (Number.isSafeInteger(sent) && sent !== data.length) throw new StoreError(CUT_SHORT);
    return { version, data };
  }

  /** What one record counts against the storage limit, as the server reckons it (store.php op=charge). */
  async chargeRule(): Promise<ChargeRule> {
    const res = await this.send(`${this.api}?op=charge`, { method: 'GET' });
    if (!res.ok) throw await this.failure(res);
    const { min, stamp } = await storeJson(res);
    const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
    if (!whole(min) || !whole(stamp)) throw new StoreError(NOT_THE_STORE);
    return { min, stamp };
  }

  /** Every key in the signed-in person's store (to rewrite each record when encryption is turned on or off). */
  async keys(): Promise<string[]> {
    const res = await this.send(`${this.api}?op=keys`, { method: 'GET' });
    if (!res.ok) throw await this.failure(res);
    const keys = (await storeJson(res)).keys;
    return Array.isArray(keys) ? keys.filter((k: unknown): k is string => typeof k === 'string') : [];
  }

  /**
   * `sealed`: whether this page sealed what it sends (the encrypting store says). The server refuses the commit if the
   * account's encryption has moved on since this page last heard (switched in another window or on another device).
   * `keyId`: with sealed records, the public id of the file key they were sealed with; the server takes only the
   * account's current key (encryption may have been turned off and on again elsewhere, with a new key).
   */
  async commit(ops: StoreOp[], sealed?: boolean, keyId?: string): Promise<Record<string, string>> {
    if (!ops.length) return {};
    const res = await this.send(`${this.api}?op=commit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(sealed === undefined ? {} : { 'X-Store-Sealed': sealed ? '1' : '0' }),
        ...(keyId === undefined ? {} : { 'X-Store-Key': keyId }),
      },
      body: encodeCommit(ops) as BodyInit,
    }, SAVE_UNHEARD);
    if (res.status === 409) {
      let body: { keys?: string[]; vault?: boolean; error?: string } = {};
      try {
        body = await res.json();
      } catch {
        // The keys only speed up the retry; without them every cached record is re-read.
      }
      if (body.vault) {
        this.onVaultChanged?.();
        throw new StoreError(body.error ?? 'Encryption of your files was switched on or off elsewhere, so this was not saved. Save again in a moment.', 409);
      }
      throw new StoreConflict(body.keys ?? []);
    }
    if (!res.ok) throw await this.failure(res);
    // The server answers every record it wrote with its new version. An answer without them (a proxy's or host's own
    // JSON page, "{}") did not come from the store, so nothing is taken as saved.
    const versions = (await storeJson(res, SAVE_NOT_CONFIRMED)).versions;
    if (!versions || typeof versions !== 'object' || Array.isArray(versions)) throw new StoreError(SAVE_NOT_CONFIRMED);
    const got = versions as Record<string, unknown>;
    if (ops.some(o => o.op === 'put' && typeof got[o.key] !== 'string')) throw new StoreError(SAVE_NOT_CONFIRMED);
    return got as Record<string, string>;
  }
}
