// Base64 for every app: bytes to text and back. Built in pieces, as one String.fromCharCode call with a byte per
// argument throws (too many arguments) for a large input. The url-safe form uses - and _ and leaves out the = padding.

export function toBase64(bytes: Uint8Array, urlSafe = false): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const out = btoa(bin);
  return urlSafe ? out.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') : out;
}

/** The bytes of base64 text (url-safe text too when asked); throws as atob does when it is not base64. */
export function fromBase64(text: string, urlSafe = false): Uint8Array<ArrayBuffer> {
  const bin = atob(urlSafe ? text.replaceAll('-', '+').replaceAll('_', '/') : text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
