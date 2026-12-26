// A zip checker for the tests, in Node alone (this PC has no Python), written from the zip format (PKWARE APPNOTE) and
// sharing no code with the app's own zip reader or writer, so it checks them rather than agreeing with them. As
// Python's zipfile.testzip does, it reads every entry and checks its bytes against its CRC-32; it also checks what
// testzip takes on trust: the end record, that the central list and each local header agree on the name, sizes, CRC and
// method, that the entries fill the file with nothing overlapping, and that a name that is not plain ASCII is marked UTF-8.
import { crc32, inflateRawSync } from 'node:zlib';

export interface CheckedZip {
  /** The entry names, in the order the central list gives them. */
  names: string[];
  /** An entry's bytes, unpacked and checked. */
  read(name: string): Uint8Array;
}

/** Reads a zip as an unzip program would, throwing an Error that says what is wrong at the first fault. */
export function checkZip(zip: Uint8Array): CheckedZip {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const fail = (why: string): never => {
    throw new Error(`not a valid zip: ${why}`);
  };
  // The end record: its signature, within the last 64 KB + 22 bytes (it may carry a comment).
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === zip.length) {
      end = i;
      break;
    }
  }
  if (end < 0) fail('no end-of-archive record');
  const count = view.getUint16(end + 10, true);
  if (view.getUint16(end + 8, true) !== count) fail('the entry counts in the end record disagree');
  const listSize = view.getUint32(end + 12, true);
  const listAt = view.getUint32(end + 16, true);
  if (listAt + listSize !== end) fail('the central list does not end where the end record starts');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries = new Map<string, Uint8Array>();
  const names: string[] = [];
  const spans: Array<[number, number]> = [];
  let at = listAt;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) fail(`central entry ${n + 1} has no signature`);
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const rawName = zip.subarray(at + 46, at + 46 + nameLen);
    if (flags & 1) fail('an entry is encrypted');
    if (rawName.some(b => b > 0x7f) && !(flags & 0x800)) fail('a name that is not plain ASCII is not marked UTF-8');
    let name = '';
    try {
      name = decoder.decode(rawName);
    } catch {
      fail('a name is not UTF-8');
    }
    if (entries.has(name)) fail(`"${name}" is in the zip twice`);
    // The local header must say the same as the central entry.
    if (view.getUint32(local, true) !== 0x04034b50) fail(`"${name}" has no local header where the list says`);
    const localFlags = view.getUint16(local + 6, true);
    if (view.getUint16(local + 8, true) !== method) fail(`"${name}": the local header gives another method`);
    const localNameLen = view.getUint16(local + 26, true);
    const localExtraLen = view.getUint16(local + 28, true);
    if (Buffer.compare(zip.subarray(local + 30, local + 30 + localNameLen), rawName) !== 0) fail(`"${name}": the local header gives another name`);
    // With bit 3 the sizes and CRC follow the data instead; otherwise the local header must carry them.
    if (!(localFlags & 8) && (view.getUint32(local + 14, true) !== crc || view.getUint32(local + 18, true) !== packed || view.getUint32(local + 22, true) !== size)) {
      fail(`"${name}": the local header gives other sizes or another CRC`);
    }
    const dataAt = local + 30 + localNameLen + localExtraLen;
    if (dataAt + packed > listAt) fail(`"${name}" runs into the central list`);
    spans.push([local, dataAt + packed]);
    const data = zip.subarray(dataAt, dataAt + packed);
    let bytes: Uint8Array;
    if (method === 0) bytes = data;
    else if (method === 8) bytes = new Uint8Array(inflateRawSync(data));
    else bytes = fail(`"${name}" uses packing method ${method}`);
    if (bytes.length !== size) fail(`"${name}" unpacks to ${bytes.length} bytes, not the ${size} its entry gives`);
    if ((crc32(bytes) >>> 0) !== crc) fail(`"${name}": its bytes do not match its CRC-32`);
    if (name.endsWith('/') && size) fail(`the folder "${name}" holds bytes`);
    entries.set(name, bytes);
    names.push(name);
    at += 46 + nameLen + extraLen + commentLen;
  }
  if (at !== end) fail('the central list is not the size the end record gives');
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) fail('two entries overlap');
  return {
    names,
    read(name) {
      const bytes = entries.get(name);
      if (!bytes) throw new Error(`"${name}" is not in the zip`);
      return bytes;
    },
  };
}
