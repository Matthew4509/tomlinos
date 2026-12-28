// The browser's half of the link to a home PC running TOMLIN. Linking starts from two 16-character codes, one this page
// makes and one TOMLIN makes at home, each typed into the other; both ends prove they know the pair and swap fresh P-256
// keys, and the lasting keys come from that swap, never from the codes. Every request and answer is sealed with those keys (AES-256-GCM), so
// the server in between (server/api/tomlin.php) only ever holds sealed boxes.
// The home PC makes the very same bytes with the same WebCrypto calls; test/tomlin-crypto.test.ts holds the two
// together. Plain functions with no page in them, so they run in the tests as they are.

import { fromBase64, toBase64 } from '../../core/base64.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

export const LINK_VERSION = 1;
/** The most letters a request's box may have (the server refuses a larger one). */
export const REQUEST_BOX_MOST = 262_144;

export const b64url = (bytes: Uint8Array): string => toBase64(bytes, true);

/** The bytes, or none when the text is not base64 with - and _. */
export function unb64url(s: unknown): Uint8Array<ArrayBuffer> {
  if (typeof s !== 'string' || !/^[\w-]*$/.test(s) || s.length % 4 === 1) return new Uint8Array();
  try {
    return fromBase64(s, true);
  } catch {
    return new Uint8Array();
  }
}

const hex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');

// ---- The code ----

/** The letters and digits a code is made of: the easily confused ones (0 O 1 I L) are left out. */
export const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** A new 16-character code, every character equally likely. */
export function newCode(): string {
  // 2^32 is not a multiple of 31, so a number from the uneven top is drawn again.
  const top = Math.floor(2 ** 32 / CODE_CHARS.length) * CODE_CHARS.length;
  let out = '';
  while (out.length < 16) {
    for (const x of crypto.getRandomValues(new Uint32Array(16))) if (x < top && out.length < 16) out += CODE_CHARS[x % CODE_CHARS.length];
  }
  return out;
}

/** A code as typed, as its 16 letters and digits, or null when it is not one. */
export function cleanCode(v: unknown): string | null {
  const c = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 16 ? c : null;
}

/** A code as shown: XXXX-XXXX-XXXX-XXXX. */
export const shownCode = (code: string): string => code.replace(/(.{4})(?=.)/g, '$1-');

/** The two codes as one: this desktop's first, then the home PC's (both cleaned, 32 characters, nothing between). */
export const joinCodes = (webCode: string, homeCode: string): string => `${webCode}${homeCode}`;

// ---- What both ends make from the two codes ----

async function hmac(key: Uint8Array<ArrayBuffer>, words: string): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(words)));
}

/** Compared in the same time whatever differs, so a wrong check gives nothing away. */
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export interface CodeKeys {
  root: Uint8Array<ArrayBuffer>;
  pairId: string;
  macKey: Uint8Array<ArrayBuffer>;
}

/** `root`, `pairId` and `macKey` from the two codes joined (joinCodes). */
export async function codeKeys(code: string): Promise<CodeKeys> {
  const k = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const root = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('tomlin remote v1'), iterations: 100_000 }, k, 256));
  return { root, pairId: b64url(await hmac(root, 'pair id')).slice(0, 22), macKey: await hmac(root, 'pair mac') };
}

// ---- Linking ----

export interface LinkAsk {
  v: number;
  pub: string;
  nonce: string;
  name: string;
  mac: string;
}

/** Both keys of a link, and the home PC's pass to its mailbox (the browser keeps only the pass's hash). */
export interface LinkKeys {
  toHome: Uint8Array<ArrayBuffer>;
  toWeb: Uint8Array<ArrayBuffer>;
  token: string;
  tokenHash: string;
}

/**
 * Half a letter (a lone surrogate, left by the cut at 60 or there already): JSON writes it as \udXXX, which the server's
 * PHP refuses, so linking would be turned away. Taken out, as TOMLIN does with its own names.
 */
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
/** A name as either end may show it: 1 to 60 characters, no bar (it would break the signed words), no control characters. */
export const cleanName = (v: unknown): string =>
  String(v ?? '').replace(LONE_HALF, ' ').replace(/[|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(LONE_HALF, '').trim();
const isName = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 60 && cleanName(v) === v;
const isPub = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{87}$/.test(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{8,40}$/.test(v);

const askWords = (a: Pick<LinkAsk, 'pub' | 'nonce' | 'name'>) => `tomlin remote pair v1|${a.pub}|${a.nonce}|${a.name}`;
const answerWords = (ask: LinkAsk, a: { pub: string; id: string; name: string; tokenHash: string }) => `home|${askWords(ask)}|${a.pub}|${a.id}|${a.name}|${a.tokenHash}`;

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

/** The lasting keys: ECDH, then HKDF-SHA-256 salted with `root` and naming both public halves, 96 bytes. */
export async function linkKeys(priv: CryptoKey, otherPub: string, root: Uint8Array<ArrayBuffer>, webPub: string, homePub: string): Promise<LinkKeys> {
  const other = await crypto.subtle.importKey('raw', unb64url(otherPub), ECDH, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, priv, 256);
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const okm = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: root, info: enc.encode(`tomlin remote link v1|${webPub}|${homePub}`) }, base, 768));
  const token = b64url(okm.subarray(64, 96));
  const tokenHash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(token))));
  return { toHome: okm.slice(0, 32), toWeb: okm.slice(32, 64), token, tokenHash };
}

/** The browser's first message. `priv` is kept (in memory only) for reading the home PC's answer. */
export async function webAsk(c: CodeKeys, name: string): Promise<{ ask: LinkAsk; priv: CryptoKey }> {
  // Not extractable: only the public half is ever exported (a public key always can be), and the private half lives in
  // memory for this one linking, never stored, so no key kept by an older version depends on it.
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const pub = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const base = { pub, nonce: b64url(crypto.getRandomValues(new Uint8Array(16))), name: cleanName(name) || 'TOMLIN OS' };
  return { ask: { v: LINK_VERSION, ...base, mac: b64url(await hmac(c.macKey, `web|${askWords(base)}`)) }, priv: pair.privateKey };
}

/** The home PC's answer did not prove it knows the code (or is the wrong shape): the link is refused. */
export class LinkRefused extends Error {}

/** Checks the home PC's answer and works out the link's keys. Throws LinkRefused when it does not prove the code. */
export async function webFinish(c: CodeKeys, ask: LinkAsk, priv: CryptoKey, raw: unknown): Promise<{ keys: LinkKeys; id: string; name: string }> {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (!isPub(r.pub) || !isId(r.id) || !isName(r.name) || typeof r.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(r.tokenHash)) throw new LinkRefused('The home PC\'s answer is not the right shape.');
  const a = { pub: r.pub, id: r.id, name: r.name, tokenHash: r.tokenHash };
  if (!same(unb64url(r.mac), await hmac(c.macKey, answerWords(ask, a)))) throw new LinkRefused('The home PC\'s answer did not prove it knows the code.');
  let keys: LinkKeys;
  try {
    keys = await linkKeys(priv, a.pub, c.root, ask.pub, a.pub);
  } catch {
    throw new LinkRefused('The home PC\'s answer carries a key that cannot be used.');
  }
  if (keys.tokenHash !== a.tokenHash) throw new LinkRefused('The home PC\'s answer names a pass that is not this link\'s.');
  return { keys, id: a.id, name: a.name };
}

// ---- Sealing ----

/** AES-256-GCM: a fresh 12-byte nonce, the sealed text, the 16-byte check. `aad` ties it to where it belongs. */
export async function sealBox(key: Uint8Array<ArrayBuffer>, plain: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, k, enc.encode(plain)));
  const out = new Uint8Array(12 + body.length);
  out.set(iv);
  out.set(body, 12);
  return b64url(out);
}

/** The text, or null when it was changed on the way, sealed with another key, or meant for somewhere else. */
export async function openBox(key: Uint8Array<ArrayBuffer>, box: unknown, aad: string): Promise<string | null> {
  const raw = unb64url(box);
  if (raw.length < 28) return null;
  try {
    const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: enc.encode(aad) }, k, raw.subarray(12)));
  } catch {
    return null;
  }
}

/** A request's id: the first 16 letters of its box (its nonce), which its answers are tied to. */
export const requestIdOf = (box: string): string => box.slice(0, 16);

/** A request for one of the home PC's doors, sealed with `toHome`. `now` is this device's clock: the home PC refuses one too far from its own. */
export async function sealRequest(keys: Pick<LinkKeys, 'toHome'>, door: string, body: unknown, now = Date.now()): Promise<{ id: string; box: string }> {
  const box = await sealBox(keys.toHome, JSON.stringify({ door, at: now, body }), 'request');
  return { id: requestIdOf(box), box };
}

export interface AnswerPart {
  event: string;
  data: Record<string, unknown>;
}

/** One part of an answer, opened with `toWeb`: it opens only as part `n` of the answer to request `id`. */
export async function openAnswerPart(keys: Pick<LinkKeys, 'toWeb'>, id: string, n: number, box: unknown): Promise<AnswerPart | null> {
  const text = await openBox(keys.toWeb, box, `answer|${id}|${n}`);
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as { event?: unknown; data?: unknown };
    return typeof v.event === 'string' ? { event: v.event, data: (v.data && typeof v.data === 'object' && !Array.isArray(v.data) ? v.data : {}) as Record<string, unknown> } : null;
  } catch {
    return null;
  }
}
