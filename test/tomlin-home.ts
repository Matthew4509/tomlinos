// A stand-in for the home PC, for the tests of "Tomlin - connect to local LLM network". It is written from the link's
// spec with Node's own crypto (not WebCrypto, and none of src/apps/tomlin/crypto.ts), so the browser's code is checked
// against a second, separate making of the same bytes. It links with a code, asks the server's door for requests, and
// answers the version 1 doors (hello, unlock, lock, status, chat, stop) the way the real one does.
import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, hkdfSync, pbkdf2Sync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const u = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
const hmac = (key: Uint8Array, words: string): Buffer => createHmac('sha256', key).update(words, 'utf8').digest();

export interface SpecCodeKeys {
  root: Buffer;
  pairId: string;
  macKey: Buffer;
}

/** A code as either end makes one: 16 characters from the 31 allowed. */
export const specNewCode = (): string => Array.from({ length: 16 }, () => '23456789ABCDEFGHJKMNPQRSTUVWXYZ'[randomInt(31)]).join('');
const cleaned = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
/** The joined code: the cleaned web code, then the cleaned home code. */
export const specJoin = (webCode: string, homeCode: string): string => cleaned(webCode) + cleaned(homeCode);

/** `code` is the joined code (specJoin). */
export function specCodeKeys(code: string): SpecCodeKeys {
  const root = pbkdf2Sync(code, 'tomlin remote v1', 100_000, 32, 'sha256');
  return { root, pairId: u(hmac(root, 'pair id')).slice(0, 22), macKey: hmac(root, 'pair mac') };
}

export interface Ask {
  v: number;
  pub: string;
  nonce: string;
  name: string;
  mac: string;
}

const askWords = (a: { pub: string; nonce: string; name: string }) => `tomlin remote pair v1|${a.pub}|${a.nonce}|${a.name}`;
export const specAskMac = (c: SpecCodeKeys, a: { pub: string; nonce: string; name: string }): string => u(hmac(c.macKey, `web|${askWords(a)}`));

export interface SpecKeys {
  toHome: Buffer;
  toWeb: Buffer;
  token: string;
  tokenHash: string;
}

/** The lasting keys from one end's private half (32 raw bytes) and the other end's public half. */
export function specLinkKeys(priv: Uint8Array, otherPub: string, root: Uint8Array, webPub: string, homePub: string): SpecKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(priv));
  const secret = ecdh.computeSecret(Buffer.from(otherPub, 'base64url'));
  const okm = Buffer.from(hkdfSync('sha256', secret, root, `tomlin remote link v1|${webPub}|${homePub}`, 96));
  const token = u(okm.subarray(64, 96));
  return { toHome: okm.subarray(0, 32), toWeb: okm.subarray(32, 64), token, tokenHash: createHash('sha256').update(token, 'utf8').digest('hex') };
}

/** The home PC's answer to an ask, or null when the ask does not prove the code. `priv` fixes the key pair (tests). */
export function specAnswer(c: SpecCodeKeys, ask: Ask, me: { id: string; name: string }, priv?: Uint8Array): { answer: Record<string, unknown>; keys: SpecKeys } | null {
  const mac = Buffer.from(ask.mac, 'base64url');
  const want = hmac(c.macKey, `web|${askWords(ask)}`);
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) return null;
  const ecdh = createECDH('prime256v1');
  if (priv) ecdh.setPrivateKey(Buffer.from(priv));
  else ecdh.generateKeys();
  const pub = u(ecdh.getPublicKey());
  const keys = specLinkKeys(ecdh.getPrivateKey(), ask.pub, c.root, ask.pub, pub);
  const base = { pub, id: me.id, name: me.name, tokenHash: keys.tokenHash };
  return { answer: { v: 1, ...base, mac: u(hmac(c.macKey, `home|${askWords(ask)}|${base.pub}|${base.id}|${base.name}|${base.tokenHash}`)) }, keys };
}

export function specSeal(key: Uint8Array, plain: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  return u(Buffer.concat([iv, c.update(plain, 'utf8'), c.final(), c.getAuthTag()]));
}

export function specOpen(key: Uint8Array, box: string, aad: string): string | null {
  const raw = Buffer.from(box, 'base64url');
  if (raw.length < 28) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

/** The home PC. `base` is the TOMLIN OS address (http://127.0.0.1:<port>). */
export class StandInHome {
  readonly base: string;
  /** Where "poll" is asked, when not `base`: a second PHP test server on the same data folder, so that a held poll
   *  does not make this PC's own answers queue behind it (each PHP test server answers one call at a time). */
  pollBase: string | null = null;
  name = 'Workshop PC';
  version = '9.9.9';
  id = 'standin-home-01';
  /** The models "loaded" now; none means chat answers with the no-model error. */
  models: { id: string; kind: string }[] = [{ id: 'qwen-test', kind: 'chat' }];
  locked = false;
  /** What a chat answers, piece by piece, and the pause between pieces. */
  reply = ['Hello', ' there', ', from home.'];
  pieceMs = 20;
  keys: SpecKeys | null = null;
  /** This PC's own code, shown on its page for typing into TOMLIN OS; used up by a pair-ask that finds the pair. */
  homeCode = specNewCode();
  /** What its owner chose is asked each time the app is opened, and the PIN or password itself. */
  guard: 'pin' | 'password' | 'none' = 'pin';
  pin = '';
  pinFails = 0;
  paused = false;
  sessions = new Set<string>();
  /** Every door asked, in order, and each chat's body as it arrived. */
  asked: string[] = [];
  chats: Record<string, unknown>[] = [];
  /** The status of the last poll (401 once the link is removed in TOMLIN OS). */
  lastPoll = 0;
  /** How many polls have been answered. */
  polls = 0;
  private running = false;
  private stops = new Map<string, { stopped: boolean }>();

  constructor(base: string) {
    this.base = base;
  }

  async call(op: string, body: unknown): Promise<{ status: number; json: any }> {
    // As the real one calls: JSON, no cookie, none of the page's headers.
    const res = await fetch(`${(op === 'poll' && this.pollBase) || this.base}/api/tomlin.php?op=${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error' });
    return { status: res.status, json: await res.json().catch(() => null) };
  }

  /** This PC's code as its page shows it. */
  get shownCode(): string {
    return this.homeCode.replace(/(.{4})(?=.)/g, '$1-');
  }

  /**
   * The person types TOMLIN OS's code at the home PC and chooses what is asked each time (a PIN, a password, or
   * neither). Resolves with why it failed, or '' when linked.
   */
  async link(webCode: string, guard: 'pin' | 'password' | 'none' = 'pin', secret = ''): Promise<string> {
    const c = specCodeKeys(specJoin(webCode, this.homeCode));
    const asked = await this.call('pair-ask', { v: 1, pairId: c.pairId });
    // No such pair: the two apps do not hold the same two codes yet. This PC keeps its code.
    if (asked.status !== 200) return `pair-ask ${asked.status}`;
    // The pair was found: this PC's code is used up, whatever happens next.
    this.homeCode = specNewCode();
    const made = specAnswer(c, asked.json.ask, { id: this.id, name: this.name });
    if (!made) return 'the ask did not prove the code';
    const sent = await this.call('pair-answer', { v: 1, pairId: c.pairId, answer: made.answer });
    if (sent.status !== 200) return `pair-answer ${sent.status}`;
    this.keys = made.keys;
    this.guard = guard;
    this.pin = guard === 'none' ? '' : secret;
    this.sessions.clear();
    this.pinFails = 0;
    this.paused = false;
    return '';
  }

  /**
   * Starts asking for requests: every `everyMs` whatever "next" says (so the tests are quick), or with `obey` as the
   * real one does: waiting the "next" seconds the server gave (0 to 60; 0 is at once), but a second after a poll that
   * came back with nothing in under a second, or with no "next", so a server that never holds is not asked in a loop.
   */
  start(everyMs = 40, obey = false): void {
    if (this.running) return;
    this.running = true;
    void (async () => {
      while (this.running && this.keys) {
        const from = Date.now();
        const r = await this.call('poll', { v: 1, token: this.keys.token, name: this.name, version: this.version, wait: 20 }).catch(() => null);
        this.lastPoll = r?.status ?? 0;
        if (r?.status === 401) {
          this.keys = null;
          break;
        }
        for (const q of r?.status === 200 ? r.json.requests : []) void this.handle(q);
        this.polls++;
        const next = typeof r?.json?.next === 'number' ? Math.min(60, Math.max(0, r.json.next)) : 1;
        const nothingFast = !(r?.json?.requests?.length > 0) && Date.now() - from < 1000;
        await pause(obey ? Math.max(next, nothingFast ? 1 : 0) * 1000 : everyMs);
      }
      this.running = false;
    })();
  }

  stop(): void {
    this.running = false;
  }

  private async send(id: string, n: number, event: string, data: unknown, done: boolean): Promise<boolean> {
    if (!this.keys) return false;
    const box = specSeal(this.keys.toWeb, JSON.stringify({ event, data }), `answer|${id}|${n}`);
    return (await this.call('answer', { v: 1, token: this.keys.token, id, n, box, done })).status === 200;
  }

  private async handle(q: { id: string; box: string }): Promise<void> {
    const text = this.keys ? specOpen(this.keys.toHome, q.box, 'request') : null;
    if (text === null || q.id !== q.box.slice(0, 16)) return;
    const inner = JSON.parse(text) as { door: string; at: number; body: Record<string, unknown> };
    this.asked.push(inner.door);
    const result = (data: unknown) => this.send(q.id, 0, 'result', data, true);
    const fail = (message: string, code?: string) => this.send(q.id, 0, 'error', code ? { message, code } : { message }, true);
    if (Math.abs(Date.now() - inner.at) > 15 * 60_000) return void (await fail('The clocks on this device and the home PC differ by more than 15 minutes, so the request was refused. Set the clock on both.'));
    if (inner.door === 'hello') return void (await result({ name: this.name, version: this.version, doors: ['hello', 'unlock', 'lock', 'status', 'chat', 'stop'], guard: this.guard }));
    if (inner.door === 'unlock') {
      const what = this.guard === 'password' ? 'password' : 'PIN';
      const pausedWords = `Too many wrong tries at the ${what}. Remote use is paused until it is allowed again at the home PC.`;
      if (this.guard !== 'none' && this.paused) return void (await fail(pausedWords, 'paused'));
      if (this.guard !== 'none' && inner.body.pin !== this.pin) {
        this.pinFails++;
        if (this.pinFails >= 5) {
          this.paused = true;
          this.sessions.clear();
          return void (await fail(pausedWords, 'paused'));
        }
        const left = 5 - this.pinFails;
        return void (await fail(`That ${what} is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`, 'pin'));
      }
      this.pinFails = 0;
      const session = u(randomBytes(16));
      this.sessions.add(session);
      return void (await result({ session, idleMinutes: 15 }));
    }
    if (typeof inner.body.session !== 'string' || !this.sessions.has(inner.body.session)) return void (await fail('Open the home PC again first.', 'pin'));
    if (inner.door === 'lock') {
      this.sessions.delete(inner.body.session);
      return void (await result({ locked: true }));
    }
    if (inner.door === 'status') return void (await result({ name: this.name, version: this.version, locked: this.locked, models: this.locked ? [] : this.models }));
    if (inner.door === 'stop') {
      const chat = this.stops.get(String(inner.body.id));
      if (chat) chat.stopped = true;
      return void (await result({ stopped: !!chat }));
    }
    if (inner.door === 'chat') {
      this.chats.push(inner.body);
      if (this.locked) return void (await fail('TOMLIN is locked on the home PC. Open it there with its PIN first.'));
      if (!this.models.length) return void (await fail('No model is loaded on the home PC. Connect one in TOMLIN there first: nothing loads by itself.'));
      const mine = { stopped: false };
      this.stops.set(q.id, mine);
      let n = 0;
      for (const piece of this.reply) {
        if (mine.stopped) break;
        await this.send(q.id, n++, 'text', { text: piece }, false);
        await pause(this.pieceMs);
      }
      this.stops.delete(q.id);
      return void (await this.send(q.id, n, 'end', mine.stopped ? { stopped: true } : {}, true));
    }
    await fail('This TOMLIN cannot do that yet.');
  }
}
