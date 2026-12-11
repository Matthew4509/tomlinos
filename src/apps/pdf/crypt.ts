// Opening an encrypted PDF whose open password is empty (the usual "permissions only" file: no password to view,
// limits on printing or copying). The standard security handler, revisions 2 to 6: RC4 and AES. Our own code, with
// the browser's AES and SHA-2. A file that needs a real password to open is refused, with a note that says so.

const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

// ---- MD5 (RFC 1321) ------------------------------------------------------------------------------------------------

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(data: Uint8Array): Uint8Array {
  const n = data.length;
  const total = ((n + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[n] = 0x80;
  const bits = n * 8;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, bits >>> 0, true);
  view.setUint32(total - 4, Math.floor(bits / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = view.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const t = d;
      d = c;
      c = b;
      const x = (a + f + K[i] + m[g]) >>> 0;
      const r = S[(i >> 4) * 4 + (i & 3)];
      b = (b + ((x << r) | (x >>> (32 - r)))) >>> 0;
      a = t;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
  return out;
}

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const same = (a: Uint8Array, b: Uint8Array, n: number) => a.length >= n && b.length >= n && a.subarray(0, n).every((v, i) => v === b[i]);

// ---- AES through the browser ---------------------------------------------------------------------------------------

const subtle = () => globalThis.crypto.subtle;

/** AES-CBC with no padding (the browser always pads, so a padding block is made and added, then dropped). */
async function aesNoPad(mode: 'encrypt' | 'decrypt', keyBytes: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await subtle().importKey('raw', keyBytes as BufferSource, 'AES-CBC', false, ['encrypt', 'decrypt']);
  const body = data.subarray(0, data.length - (data.length % 16));
  if (!body.length) return new Uint8Array(0);
  if (mode === 'encrypt') {
    const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: iv as BufferSource }, key, body as BufferSource));
    return out.subarray(0, body.length);
  }
  const last = body.subarray(body.length - 16);
  const padBlock = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: last as BufferSource }, key, new Uint8Array(16).fill(16) as BufferSource)).subarray(0, 16);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, key, cat(body, padBlock) as BufferSource));
}

/** An AES-encrypted string or stream: 16 bytes of starting vector, then the data, padded to whole blocks. */
async function aesData(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < 32) return new Uint8Array(0);
  const plain = await aesNoPad('decrypt', key, data.subarray(0, 16), data.subarray(16));
  const pad = plain[plain.length - 1];
  return pad >= 1 && pad <= 16 && pad <= plain.length ? plain.subarray(0, plain.length - pad) : plain;
}

const sha = async (name: string, data: Uint8Array) => new Uint8Array(await subtle().digest(name, data as BufferSource));

/** The password hash of revision 6 (ISO 32000-2, algorithm 2.B); revision 5 is one SHA-256. */
async function hash2B(r: number, pw: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
  let k = await sha('SHA-256', cat(pw, salt, udata));
  if (r < 6) return k;
  for (let round = 0; ; round++) {
    const one = cat(pw, k, udata);
    const k1 = new Uint8Array(one.length * 64);
    for (let i = 0; i < 64; i++) k1.set(one, i * one.length);
    const e = await aesNoPad('encrypt', k.subarray(0, 16), k.subarray(16, 32), k1);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    k = await sha(['SHA-256', 'SHA-384', 'SHA-512'][sum % 3], e);
    if (round >= 63 && e[e.length - 1] <= round - 32) break;
    if (round > 2000) break;
  }
  return k.subarray(0, 32);
}

// ---- The handler ---------------------------------------------------------------------------------------------------

export interface EncryptInfo {
  filter: string;
  v: number;
  r: number;
  length: number;
  o: Uint8Array;
  u: Uint8Array;
  ue: Uint8Array;
  p: number;
  id0: Uint8Array;
  encryptMetadata: boolean;
  /** How strings and streams are encrypted: 'rc4', 'aes128', 'aes256' or 'none'. */
  strings: string;
  streams: string;
}

export const NEEDS_PASSWORD = 'This PDF needs a password to open. This viewer cannot open password-protected files yet.';
export const UNKNOWN_LOCK = 'This PDF is encrypted in a way this viewer does not know, so it cannot be opened.';

export class Decryptor {
  private readonly key: Uint8Array;
  private readonly info: EncryptInfo;
  private constructor(key: Uint8Array, info: EncryptInfo) {
    this.key = key;
    this.info = info;
  }

  /** The file's key from the empty user password, or null when the file needs a password (or a lock we do not know). */
  static async open(info: EncryptInfo): Promise<Decryptor | null> {
    if (info.filter !== 'Standard') return null;
    if (info.r >= 5) {
      if (info.u.length < 48 || info.ue.length < 32) return null;
      const empty = new Uint8Array(0);
      const check = await hash2B(info.r, empty, info.u.subarray(32, 40), empty);
      if (!same(check, info.u, 32)) return null;
      const inter = await hash2B(info.r, empty, info.u.subarray(40, 48), empty);
      const key = await aesNoPad('decrypt', inter, new Uint8Array(16), info.ue.subarray(0, 32));
      return new Decryptor(key, info);
    }
    if (info.r < 2 || info.r > 4) return null;
    const n = info.r === 2 ? 5 : Math.max(5, Math.min(16, Math.floor(info.length / 8)));
    const p = new Uint8Array(4);
    new DataView(p.buffer).setInt32(0, info.p | 0, true);
    let key = md5(cat(PAD, info.o.subarray(0, 32), p, info.id0, info.r >= 4 && !info.encryptMetadata ? Uint8Array.of(255, 255, 255, 255) : new Uint8Array(0)));
    if (info.r >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, n));
    key = key.slice(0, n);
    if (info.r === 2) {
      if (!same(rc4(key, PAD), info.u, 32)) return null;
    } else {
      let x = rc4(key, md5(cat(PAD, info.id0)));
      for (let i = 1; i <= 19; i++) x = rc4(key.map(b => b ^ i), x);
      if (!same(x, info.u, 16)) return null;
    }
    return new Decryptor(key, info);
  }

  private objectKey(num: number, gen: number, aes: boolean): Uint8Array {
    const extra = Uint8Array.of(num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255);
    const k = md5(cat(this.key, extra, aes ? Uint8Array.of(0x73, 0x41, 0x6c, 0x54) : new Uint8Array(0)));
    return k.subarray(0, Math.min(16, this.key.length + 5));
  }

  private async run(how: string, num: number, gen: number, data: Uint8Array): Promise<Uint8Array> {
    if (how === 'rc4') return rc4(this.objectKey(num, gen, false), data);
    if (how === 'aes128') return aesData(this.objectKey(num, gen, true), data);
    if (how === 'aes256') return aesData(this.key, data);
    return data;
  }

  string(num: number, gen: number, data: Uint8Array): Promise<Uint8Array> {
    return this.run(this.info.strings, num, gen, data);
  }

  stream(num: number, gen: number, data: Uint8Array): Promise<Uint8Array> {
    return this.run(this.info.streams, num, gen, data);
  }
}
