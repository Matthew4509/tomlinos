// The link to a home PC running TOMLIN, at work: links with two one-time codes (one from each end), keeps the link's
// keys in the person's own files, asks for what the home PC wants (a PIN, a password, or nothing) each time the app is
// opened, and carries sealed requests and answers through the server's
// mailbox (server/api/tomlin.php). Everything it reaches is handed in (the server's door, the file the keys are kept
// in, the clock), so it runs in the tests with no page. The sealing is in crypto.ts; the window is ../tomlin.ts.
import { LINK_VERSION, LinkRefused, REQUEST_BOX_MOST, b64url, cleanCode, cleanName, codeKeys, joinCodes, newCode, openAnswerPart, sealRequest, shownCode, unb64url, webAsk, webFinish } from './crypto.ts';
import type { AnswerPart, CodeKeys, LinkAsk } from './crypto.ts';

/** The server's door: one op with its JSON body. A refusal throws an error carrying the HTTP `status`. */
export type Door = (op: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** Where the link's keys are kept: one file in the person's own files (sealed there when their files are encrypted). */
export interface KeyStore {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  remove(): Promise<void>;
}

/** The file: both keys and which home PC they belong to. Never the code, the PIN, or the home PC's pass. */
interface Kept {
  v: 1;
  tokenHash: string;
  toHome: string;
  toWeb: string;
  homeId: string;
  homeName: string;
  made: string;
}

export interface HomeInfo {
  name: string;
  id: string;
  made: string;
  /** When the home PC last asked the server for requests; null when it never has. */
  lastSeen: string | null;
  version: string;
}

/** What the home PC wants typed each time the app is opened: its owner's choice, made there. */
export type Guard = 'pin' | 'password' | 'none';

export interface HomeHello {
  name: string;
  version: string;
  guard: Guard;
}

export interface HomeStatus {
  name: string;
  version: string;
  /** TOMLIN's own app lock is shut at the home PC. */
  locked: boolean;
  models: { id: string; kind: string }[];
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Something the person is told as it is. `code`: 'pin' (the app must be opened again: hello, then unlock), 'unchecked' (the server's list of links was not
 * a list: nothing was changed), 'paused'
 * (too many wrong tries: only the home PC can allow remote use again), 'silent' (the home PC did not answer), 'removed' (the link is gone), 'off' (the server has the link switched off: nothing was changed).
 */
export class HomeSaid extends Error {
  readonly code: string;
  constructor(message: string, code = '') {
    super(message);
    this.code = code;
  }
}

export const NO_ANSWER = 'The home PC did not answer. Check that it is switched on, that TOMLIN is running there, and that "Allow remote connections" is on.';
export const NO_MODEL = 'No model is loaded on the home PC. Connect one in TOMLIN there first: nothing loads by itself.';
const REMOVED = 'The home PC removed this link (or it was removed on another device), so its keys were deleted here too. Connect again to make a new one.';
/** Said instead of REMOVED when the server's link file was found damaged lately: the link could not be proved there. */
const DAMAGED = 'The server\'s record of home PC links was damaged, so this link could not be proved and was ended. Its keys were deleted here too. Pair the home PC again: Connect, then type the new codes at the home PC.';
const NOT_CHECKED = 'The desktop\'s server could not check the link just now. Nothing was changed here. Try again in a moment.';
const NOT_THE_DOOR = 'The desktop\'s server answered with something that is not the link\'s own answer (a web host\'s page, perhaps), so nothing was changed. Try again in a moment.';
const OFF = 'The link to a home PC is switched off on this desktop\'s server. The owner can switch it on in its config.php (tomlin_link).';
const CODE_RAN_OUT = 'The codes ran out before the two were linked. A code lasts 10 minutes and works once: start again with new codes at both ends.';

export interface LinkOptions {
  /** Milliseconds between looks for the home PC's answer to the code (2000), and for answer parts (250). */
  pairEveryMs?: number;
  answerEveryMs?: number;
  /** A request the home PC has not collected after this long counts as not answered (25 s). */
  collectMs?: number;
  /** Once collected, this long with nothing arriving counts as not answered: quick doors (30 s) and a chat (3 minutes). */
  quietMs?: number;
  chatQuietMs?: number;
  /** One call to the server's door with no answer after this long counts as the server not reached (20 s). */
  callMs?: number;
  now?: () => number;
}

/** The most of one answer's text this window takes; past it the answer is cut off and the home PC asked to stop. */
export const ANSWER_TEXT_MOST = 400_000;

const UNREACHED ="The desktop's server could not be reached. Check the connection, then try again.";

const statusOf = (e: unknown): number => (typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : -1);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    if (signal?.aborted) return fail(new DOMException('Stopped', 'AbortError'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      done();
    }, ms);
    const stop = () => {
      clearTimeout(t);
      fail(new DOMException('Stopped', 'AbortError'));
    };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * How long to wait before the next look for answer parts: `every` (250 ms) while parts are arriving, twice that after
 * a quiet second and four times after three, so a wait for a slow answer asks about once a second; after a refusal,
 * slower each time.
 */
export function answerWait(every: number, quietFor: number, faults: number): number {
  if (faults) return Math.min(every * 2 ** faults, every * 64);
  return quietFor > 3000 ? every * 4 : quietFor > 1000 ? every * 2 : every;
}

const utf8 = new TextEncoder();
/**
 * Room for the turns themselves in a request's box: the box is the sealed words in base64 (3 bytes in 4 characters,
 * 28 bytes of sealing), less room for the door, the time, the session and the model's name.
 */
export const CHAT_BYTES_MOST = Math.floor((REQUEST_BOX_MOST * 3) / 4) - 28 - 2_000;
/** What one turn takes in the sealed words: its text as JSON writes it, in UTF-8, and its role. */
const turnBytes = (t: ChatTurn): number => utf8.encode(JSON.stringify(t.content)).length + 32;

/**
 * At most 200 messages and 200,000 characters go to the home PC, and only as much as fits the sealed box (letters
 * that take more than one byte, Chinese for one, fill it sooner): the oldest turns are left out first.
 */
export function fitTurns(turns: ChatTurn[], most = CHAT_BYTES_MOST): ChatTurn[] {
  const out = turns.slice(-200);
  let chars = out.reduce((n, t) => n + t.content.length, 0);
  let bytes = out.reduce((n, t) => n + turnBytes(t), 0);
  while (out.length > 1 && (chars > 200_000 || bytes > most)) {
    const t = out.shift()!;
    chars -= t.content.length;
    bytes -= turnBytes(t);
  }
  return out;
}

/** The server keeps at most this many parts of one answer; past them it takes only the part that ends it. */
const ANSWER_PARTS_MOST = 5000;

const isAbort = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'AbortError';

/** "The codes ran out", naming this device's clock when it is well off the server's (`skew`: server less device). */
function ranOut(skew: number): string {
  if (Math.abs(skew) < 120_000) return CODE_RAN_OUT;
  const minutes = Math.round(Math.abs(skew) / 60_000);
  return `${CODE_RAN_OUT} This device's clock is about ${minutes} minute${minutes === 1 ? '' : 's'} ${skew < 0 ? 'ahead of' : 'behind'} the server's: if the codes keep running out, set this device's clock to the right time.`;
}

/** The links listed that are not the one whose keys are here, with the home PC's name for asking about them. */
function orphansOf(links: Record<string, unknown>[], kept: string | null | undefined): { tokenHash: string; name: string }[] {
  return links
    .filter(l => typeof l.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(l.tokenHash) && l.tokenHash !== kept)
    .map(l => ({ tokenHash: l.tokenHash as string, name: cleanName(l.name) || 'a home PC' }));
}

export class HomeLink {
  private readonly door: Door;
  private readonly store: KeyStore;
  private readonly o: Required<LinkOptions>;
  private kept: Kept | null = null;
  /** Links the server lists for this account whose keys are not in the person's files: removed on Connect, once asked. */
  private orphans: { tokenHash: string; name: string }[] = [];
  /** This desktop's code for linking: memory only, one use, 10 minutes. */
  private web: { code: string; expires: number } | null = null;
  /** A linking under way: what the two codes made and the private half live here only, and are dropped when it ends. */
  private pending: { c: CodeKeys; ask: LinkAsk; priv: CryptoKey; expires: number; skew: number } | null = null;
  /** The opened app at the home PC (a PIN typed right). Memory only. */
  private session: string | null = null;

  constructor(door: Door, store: KeyStore, options: LinkOptions = {}) {
    this.store = store;
    this.o = { pairEveryMs: 2000, answerEveryMs: 250, collectMs: 25_000, quietMs: 30_000, chatQuietMs: 180_000, callMs: 20_000, now: Date.now, ...options };
    // No call to the door is held by the server from this side, so one that is never answered (a dropped connection
    // the browser has not noticed) is ended at the time limit and treated as the server not reached (status 0), which
    // every caller here already knows: looked for again, or said as it is.
    this.door = (op, body) => new Promise((done, fail) => {
      const t = setTimeout(() => fail(Object.assign(new Error(UNREACHED), { status: 0, data: {} })), this.o.callMs);
      door(op, body).then(
        r => { clearTimeout(t); done(r); },
        e => {
          clearTimeout(t);
          // The server has the link switched off (config.php): said as it is, not retried, and no keys are touched.
          const data = (e as { data?: { off?: unknown; error?: unknown } })?.data;
          fail(statusOf(e) === 503 && data?.off === true ? new HomeSaid(OFF, 'off') : e);
        },
      );
    });
  }

  get linked(): boolean {
    return this.kept !== null;
  }

  /** This desktop's code for linking is still good (made, not used, not run out). */
  get hasCode(): boolean {
    return this.web !== null && this.o.now() < this.web.expires;
  }

  get open(): boolean {
    return this.session !== null;
  }

  /** The link's hash, for the tests and for telling links apart. */
  get tokenHash(): string | null {
    return this.kept?.tokenHash ?? null;
  }

  /**
   * Reads the kept keys and asks the server which links this account has. `home` when linked; `note` when a link that
   * was there has gone (the keys are then deleted here too).
   */
  async load(): Promise<{ home: HomeInfo | null; note: string }> {
    this.session = null;
    let kept: Kept | null = null;
    const text = await this.store.read();
    if (text !== null) {
      try {
        // A byte-order mark in front (the file saved again by another editor, or a sync tool) is not part of it.
        const k = JSON.parse(text.replace(/^\ufeff/, '')) as Partial<Kept>;
        if (k.v === 1 && typeof k.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(k.tokenHash) && unb64url(k.toHome).length === 32 && unb64url(k.toWeb).length === 32) {
          kept = { v: 1, tokenHash: k.tokenHash, toHome: k.toHome!, toWeb: k.toWeb!, homeId: String(k.homeId ?? ''), homeName: cleanName(k.homeName) || 'Home PC', made: String(k.made ?? '') };
        }
      } catch {
        // Not a keys file any more: the same as none.
      }
    }
    const answer = await this.door('links', {});
    const listed = answer.links;
    // Only a real list can say a link is gone: a page that is not the door's answer (the host's maintenance page, a
    // filter's page) leaves the keys alone.
    if (!Array.isArray(listed)) throw new HomeSaid(NOT_CHECKED, 'unchecked');
    const links = listed.filter(l => l !== null && typeof l === 'object') as Record<string, unknown>[];
    const mine = kept ? links.find(l => l.tokenHash === kept.tokenHash) : undefined;
    this.orphans = orphansOf(links, kept?.tokenHash);
    if (kept && !mine) {
      await this.forget(kept.tokenHash);
      this.kept = null;
      return { home: null, note: typeof answer.damaged === 'string' ? DAMAGED : REMOVED };
    }
    this.kept = kept;
    if (!kept || !mine) return { home: null, note: text !== null && !kept ? 'The file that held this link\'s keys could not be read, so the link cannot be used. Connect again to make a new one.' : '' };
    return { home: { name: cleanName(mine.name) || kept.homeName, id: kept.homeId, made: String(mine.made ?? kept.made), lastSeen: typeof mine.lastSeen === 'string' ? mine.lastSeen : null, version: String(mine.version ?? '').slice(0, 40) }, note: '' };
  }

  // ---- Linking ----

  /**
   * A new code for this desktop (Connect, and "New code"): the one before it, and any linking opened with it, is no
   * use from now on. `shown` is the code as the person types it into TOMLIN at home. Nothing of it is sent anywhere.
   */
  async newWebCode(options: { replace?: boolean } = {}): Promise<{ shown: string; expires: number }> {
    if (this.kept) throw new HomeSaid('This desktop is linked to a home PC already. Remove that link first.');
    await this.cancelPairing();
    // A link whose keys are gone can never be used again: it gives way to the new one. Looked at again now, not as it
    // was when the window opened: one left by a lost confirm since then goes too, and one linked since in another
    // window (its keys now in the file) is not taken for dead.
    const listed = (await this.door('links', {})).links;
    if (Array.isArray(listed)) {
      let keptNow: unknown = null;
      try {
        const text = await this.store.read();
        keptNow = text === null ? null : (JSON.parse(text.replace(/^\ufeff/, '')) as { tokenHash?: unknown }).tokenHash;
      } catch {
        // Not a keys file: no link's keys.
      }
      const links = listed.filter(l => l !== null && typeof l === 'object') as Record<string, unknown>[];
      if (keptNow && links.some(l => l.tokenHash === keptNow)) throw new HomeSaid('This desktop was linked to a home PC in another window. Close this window and open the app again.');
      this.orphans = orphansOf(links, null);
    }
    // The keys may only be out of sight (the files could not be read just now): a link the server still lists is
    // removed only once the person has said so, since that ends it for every device and at the home PC.
    if (this.orphans.length && !options.replace) {
      const names = [...new Set(this.orphans.map(o => o.name))].join(', ');
      throw new HomeSaid(`The server still lists a link to ${names}, but its keys are not in your files on this desktop: they were deleted, or your files could not be read just now. Connecting anew removes that link, for every device, and the home PC deletes its keys too.`, 'listed');
    }
    for (const { tokenHash } of this.orphans.splice(0)) await this.door('remove', { tokenHash });
    this.web = { code: newCode(), expires: this.o.now() + 600_000 };
    return { shown: shownCode(this.web.code), expires: this.web.expires };
  }

  /**
   * The home PC's code has been typed here: works out what the two codes make, this end's key pair, and opens the
   * linking on the server (replacing one opened with a home code typed before). Then awaitPairing waits for the home PC.
   */
  async startPairing(webName: string, homeCode: string): Promise<void> {
    if (this.kept) throw new HomeSaid('This desktop is linked to a home PC already. Remove that link first.');
    const web = this.web;
    if (!web || this.o.now() >= web.expires) throw new HomeSaid("This desktop's code has run out. Press New code, and type the new one at the home PC.");
    const home = cleanCode(homeCode);
    if (!home) throw new HomeSaid("The home PC's code is 16 letters and digits. TOMLIN shows it as XXXX-XXXX-XXXX-XXXX on its Allow remote connections page.");
    // A wait on a home code typed before stops at its next look.
    this.pending = null;
    const c = await codeKeys(joinCodes(web.code, home));
    const { ask, priv } = await webAsk(c, webName);
    const r = await this.door('open', { v: LINK_VERSION, pairId: c.pairId, ask });
    if (this.web !== web) {
      // Cancelled (or a new code made) while the linking was being opened: it is refused on the server at once, not
      // left there for its ten minutes.
      await this.door('confirm', { pairId: c.pairId, ok: false }).catch(() => undefined);
      throw new DOMException('Stopped', 'AbortError');
    }
    // The ten minutes are counted on this device's clock, from when its code was made; the server counts its own. How
    // far the two clocks are apart is kept only to name the clock if the codes run out.
    const theirs = Date.parse(String(r.expires));
    this.pending = { c, ask, priv, expires: web.expires, skew: Number.isFinite(theirs) ? theirs - (this.o.now() + 600_000) : 0 };
  }

  /**
   * Waits for the home PC's answer (looking every two seconds), checks it, keeps the keys and confirms. Resolves with
   * the home PC's name. Throws HomeSaid when the codes run out or the answer does not prove both codes (the link is
   * then refused on the server too).
   */
  async awaitPairing(signal?: AbortSignal): Promise<{ name: string; id: string }> {
    const p = this.pending;
    if (!p) throw new HomeSaid("There is no code waiting. Type the home PC's code first.");
    const pairId = p.c.pairId;
    let linked = false;
    try {
      for (;;) {
        await sleep(this.o.pairEveryMs, signal);
        if (this.pending !== p) throw new DOMException('Stopped', 'AbortError');
        let answer: unknown;
        try {
          answer = (await this.door('pairing', { pairId })).answer;
        } catch (e) {
          // Only the door's own 404 (its words with it) says the code is gone: a host's "not found" page is a stumble.
          if (statusOf(e) === 404 && typeof (e as { data?: { error?: unknown } }).data?.error === 'string') throw new HomeSaid(ranOut(p.skew));
          // The server could not be reached just now, stumbled (5xx), asked for a pause (429) or has the screen locked
          // (423): looked for again while the code lasts. One stumble in some 300 looks must not spend both codes.
          const s = statusOf(e);
          if ((s === 0 || s === 404 || s === 423 || s === 429 || s >= 500) && this.o.now() < p.expires) continue;
          throw e;
        }
        if (answer === null || answer === undefined) {
          if (this.o.now() > p.expires) throw new HomeSaid(ranOut(p.skew));
          continue;
        }
        let done: Awaited<ReturnType<typeof webFinish>>;
        try {
          done = await webFinish(p.c, p.ask, p.priv, answer);
        } catch (e) {
          await this.door('confirm', { pairId, ok: false }).catch(() => undefined);
          if (e instanceof LinkRefused) throw new HomeSaid(`The link was refused: ${e.message} Nothing was linked. Start again with new codes at both ends, and type each one yourself.`);
          throw e;
        }
        const kept: Kept = { v: 1, tokenHash: done.keys.tokenHash, toHome: b64url(done.keys.toHome), toWeb: b64url(done.keys.toWeb), homeId: done.id, homeName: done.name, made: new Date(this.o.now()).toISOString() };
        try {
          // The keys are kept before the link goes live: a live link whose keys were lost could never be used.
          await this.store.write(JSON.stringify(kept));
        } catch (e) {
          await this.door('confirm', { pairId, ok: false }).catch(() => undefined);
          throw e;
        }
        try {
          await this.door('confirm', { pairId, ok: true });
        } catch (e) {
          // The confirm may have reached the server with only its reply lost: the link is taken off again there, so
          // no live link is left whose keys are not kept here. If that fails too, Connect clears it (newWebCode).
          await this.door('remove', { tokenHash: kept.tokenHash }).catch(() => undefined);
          await this.forget(kept.tokenHash).catch(() => undefined);
          throw e;
        }
        this.kept = kept;
        linked = true;
        return { name: done.name, id: done.id };
      }
    } finally {
      // The code, what was made from it, and the private half are not kept past the linking, however it ended; and a
      // linking that did not end in a link (stopped, run out, refused) is dead on the server too.
      const replaced = this.pending !== null && this.pending !== p;
      if (this.pending === p) {
        this.pending = null;
        // A code works once: after an answer (right or wrong) or running out, this desktop's code is spent too.
        this.web = null;
      }
      if (!linked && !(replaced && this.pending?.c.pairId === pairId)) await this.door('confirm', { pairId, ok: false }).catch(() => undefined);
    }
  }

  /** The window with the code was closed, or Cancel pressed: the code is dead on the server too. */
  async cancelPairing(): Promise<void> {
    const p = this.pending;
    this.pending = null;
    this.web = null;
    if (p) await this.door('confirm', { pairId: p.c.pairId, ok: false }).catch(() => undefined);
  }

  /** Removes the link: the server forgets it (the home PC's next ask is refused), and the keys are deleted here. */
  async remove(): Promise<void> {
    const k = this.kept;
    this.session = null;
    if (!k) return;
    try {
      // Only the door's own "ok" says the link is gone there: anything else (a host's page) leaves the keys here.
      if ((await this.door('remove', { tokenHash: k.tokenHash })).ok !== true) throw new HomeSaid(NOT_THE_DOOR, 'unchecked');
    } catch (e) {
      // Removed already (in another window, or at the home PC): only the keys here are left to go.
      if (!(statusOf(e) === 401 && (e as { data?: { link?: unknown } }).data?.link === 'gone')) throw e;
    }
    await this.forget(k.tokenHash);
    this.kept = null;
  }

  /**
   * Deletes the keys file, but only while it still holds the link with this hash: a window open from before a Remove
   * must not delete the keys of a link made since (in another window).
   */
  private async forget(tokenHash: string): Promise<void> {
    const text = await this.store.read();
    if (text === null) return;
    try {
      if ((JSON.parse(text.replace(/^\ufeff/, '')) as { tokenHash?: unknown }).tokenHash !== tokenHash) return;
    } catch {
      // Not a keys file at all: no link's keys to keep, so it goes.
    }
    await this.store.remove();
  }

  // ---- Requests ----

  /**
   * One sealed request to a door at the home PC, and its answer. Parts before the last go to `onPart` as they arrive;
   * the last ('result' or 'end') is returned. An 'error' part, or no answer in time, throws HomeSaid.
   */
  async request(door: string, body: Record<string, unknown>, options: { onPart?: (part: AnswerPart) => void; onId?: (id: string) => void; signal?: AbortSignal; quietMs?: number } = {}): Promise<AnswerPart> {
    const k = this.kept;
    if (!k) throw new HomeSaid(REMOVED, 'removed');
    const keys = { toHome: unb64url(k.toHome), toWeb: unb64url(k.toWeb) };
    const { id, box } = await sealRequest(keys, door, body, this.o.now());
    if (box.length > REQUEST_BOX_MOST) throw new HomeSaid('That is too long to send to the home PC in one go. Send less, or split it up.', 'toolong');
    const gone = async (e: unknown): Promise<never> => {
      // Only the door's own "no such link" (its mark), and only when its list agrees, means the link was removed: a 401
      // from anything in front of the door, or a list that cannot be read, leaves the keys alone.
      if (statusOf(e) === 401 && (e as { data?: { link?: unknown } }).data?.link === 'gone') {
        let listed: unknown;
        let damaged = false;
        try {
          const answer = await this.door('links', {});
          listed = answer.links;
          damaged = typeof answer.damaged === 'string';
        } catch {
          throw new HomeSaid(NOT_CHECKED, 'unchecked');
        }
        if (!Array.isArray(listed)) throw new HomeSaid(NOT_CHECKED, 'unchecked');
        if (listed.some(l => (l as { tokenHash?: unknown } | null)?.tokenHash === k.tokenHash)) throw new HomeSaid(NOT_CHECKED, 'unchecked');
        // The link was removed (at the home PC, or on another device): its keys are no use any more.
        this.kept = null;
        this.session = null;
        await this.forget(k.tokenHash).catch(() => undefined);
        throw new HomeSaid(damaged ? DAMAGED : REMOVED, 'removed');
      }
      throw e;
    };
    await this.door('ask', { tokenHash: k.tokenHash, id, box }).catch(gone);
    options.onId?.(id);
    const quiet = options.quietMs ?? this.o.quietMs;
    const started = this.o.now();
    let last = started;
    let taken = false;
    let after = -1;
    let faults = 0;
    const every = this.o.answerEveryMs;
    for (;;) {
      await sleep(answerWait(every, this.o.now() - last, faults), options.signal);
      let r: Record<string, unknown>;
      try {
        r = await this.door('answers', { tokenHash: k.tokenHash, id, after });
        // Not the door's answer (a host's page that read as JSON): a stumble of the server's, not the home PC's silence.
        if (!Array.isArray(r.parts) || typeof r.gone !== 'boolean') {
          if (++faults < 8) continue;
          throw new HomeSaid(NOT_THE_DOOR, 'unchecked');
        }
        faults = 0;
      } catch (e) {
        // The server could not be reached, stumbled, or a guard in front of it (a host's flood guard) asked for a
        // pause (429) or refused for now (403): asked again, slower each time, before giving up.
        const s = statusOf(e);
        if ((s === 0 || s >= 500 || s === 429 || s === 403) && ++faults < 8) continue;
        return gone(e);
      }
      const parts = (Array.isArray(r.parts) ? r.parts : []) as { n?: unknown; box?: unknown; done?: unknown }[];
      for (const part of parts.sort((a, b) => Number(a.n) - Number(b.n))) {
        // Only the next part in order: one that overtook another waits for it. Past the server's most parts, the part
        // that ends the answer comes numbered as the home PC counted it (the parts the server refused included).
        let n = after + 1;
        if (part.n !== n) {
          if (!(n >= ANSWER_PARTS_MOST && part.done === true && Number.isSafeInteger(part.n) && (part.n as number) > n)) break;
          n = part.n as number;
        }
        const opened = await openAnswerPart(keys, id, n, part.box);
        if (!opened) throw new HomeSaid('An answer arrived that this link\'s keys could not open, so it was not shown. Try again in a moment.');
        const cut = n !== after + 1;
        after = n;
        last = this.o.now();
        if (opened.event === 'error' && !cut) {
          const code = opened.data.code === 'pin' || opened.data.code === 'paused' ? opened.data.code : '';
          if (code) this.session = null;
          throw new HomeSaid(typeof opened.data.message === 'string' && opened.data.message ? opened.data.message.slice(0, 600) : 'The home PC could not do that.', code);
        }
        if (cut) return { event: 'end', data: { ...opened.data, cut: true } };
        if (part.done === true || opened.event === 'result' || opened.event === 'end') return opened;
        options.onPart?.(opened);
      }
      if (r.gone === true) throw new HomeSaid(NO_ANSWER, 'silent');
      if (r.taken === true && !taken) {
        taken = true;
        last = this.o.now();
      }
      if (taken ? this.o.now() - last > quiet : this.o.now() - started > this.o.collectMs) throw new HomeSaid(NO_ANSWER, 'silent');
    }
  }

  /** Asks the home PC who it is and what it wants typed each time the app is opened. Needs nothing typed. */
  async hello(signal?: AbortSignal): Promise<HomeHello> {
    const d = (await this.request('hello', {}, { signal })).data;
    // A home PC that does not say is asked as for a password: a text box takes whatever was chosen there.
    const guard: Guard = d.guard === 'pin' || d.guard === 'none' ? d.guard : 'password';
    return { name: cleanName(d.name) || 'Home PC', version: String(d.version ?? '').slice(0, 40), guard };
  }

  /**
   * Opens the app at the home PC, which checks what was typed (a PIN or a password, the same field for both; nothing
   * when it asks for neither). Right: the app is open until it is closed, locked, or left idle there.
   */
  async unlock(typed?: string): Promise<void> {
    this.session = null;
    const r = await this.request('unlock', typed === undefined ? {} : { pin: typed });
    if (typeof r.data.session !== 'string' || !r.data.session) throw new HomeSaid('The home PC answered in a way this desktop does not understand. TOMLIN there may need an update.');
    this.session = r.data.session;
  }

  private withSession(body: Record<string, unknown> = {}): Record<string, unknown> {
    if (!this.session) throw new HomeSaid('The home PC has to be opened again first.', 'pin');
    return { session: this.session, ...body };
  }

  /**
   * Shuts the opened app at the home PC. Sent and not waited for: it is called as the window closes. `chatId`: a chat
   * still being answered, which the home PC is asked to stop first (a lock alone does not end a running chat there).
   */
  lock(chatId?: string | null): void {
    const k = this.kept;
    const session = this.session;
    this.session = null;
    if (!k || !session) return;
    const toHome = { toHome: unb64url(k.toHome) };
    const send = (door: string, body: Record<string, unknown>) => sealRequest(toHome, door, body, this.o.now())
      .then(q => this.door('ask', { tokenHash: k.tokenHash, id: q.id, box: q.box }));
    void (chatId ? send('stop', { session, id: chatId }).catch(() => undefined) : Promise.resolve())
      .then(() => send('lock', { session }))
      .catch(() => undefined);
  }

  async status(signal?: AbortSignal): Promise<HomeStatus> {
    const d = (await this.request('status', this.withSession(), { signal })).data;
    const models = (Array.isArray(d.models) ? d.models : []).flatMap(m => {
      const x = m as { id?: unknown; kind?: unknown } | null;
      return typeof x?.id === 'string' ? [{ id: x.id.slice(0, 200), kind: x.kind === 'image' ? 'image' : 'chat' }] : [];
    });
    return { name: cleanName(d.name) || 'Home PC', version: String(d.version ?? '').slice(0, 40), locked: d.locked === true, models };
  }

  /**
   * A chat answered by a model loaded at the home PC. `onText` gets each piece as it arrives; `onId` gets the
   * request's id, which Stop needs. Resolves when the answer ends (`stopped`: it was stopped part-way).
   */
  async chat(turns: ChatTurn[], model: string | null, onText: (text: string) => void, options: { onId?: (id: string) => void; signal?: AbortSignal } = {}): Promise<{ stopped: boolean; cut: boolean }> {
    let fitted = fitTurns(turns);
    // `cut`: the answer passed the most this window takes (or the server's most parts), so it was ended part-way.
    const inner = new AbortController();
    const outer = options.signal;
    const stop = () => inner.abort();
    if (outer?.aborted) inner.abort();
    outer?.addEventListener('abort', stop, { once: true });
    let id = '';
    let shown = 0;
    let cut = false;
    try {
      for (;;) {
        const body = this.withSession({ messages: fitted.map(t => ({ role: t.role, content: t.content })), ...(model ? { model } : {}) });
        try {
          const end = await this.request('chat', body, {
            signal: inner.signal, quietMs: this.o.chatQuietMs,
            onId: x => {
              id = x;
              options.onId?.(x);
            },
            onPart: part => {
              if (cut || part.event !== 'text' || typeof part.data.text !== 'string') return;
              const text = part.data.text.slice(0, ANSWER_TEXT_MOST - shown);
              shown += text.length;
              if (text) onText(text);
              if (shown >= ANSWER_TEXT_MOST) {
                cut = true;
                void this.stopChat(id).catch(() => undefined);
                inner.abort();
              }
            },
          });
          return { stopped: end.data.stopped === true || end.data.cut === true, cut: end.data.cut === true };
        } catch (e) {
          if (cut && isAbort(e) && !outer?.aborted) return { stopped: true, cut: true };
          // The sealed box came out too large after all (a long model name, odd letters): one turn fewer, and again.
          if (e instanceof HomeSaid && e.code === 'toolong' && fitted.length > 1) {
            fitted = fitted.slice(1);
            continue;
          }
          throw e;
        }
      }
    } finally {
      outer?.removeEventListener('abort', stop);
    }
  }

  /** Ends the chat with that request id at the home PC. False: it had ended already. */
  async stopChat(id: string): Promise<boolean> {
    return (await this.request('stop', this.withSession({ id }))).data.stopped === true;
  }
}
