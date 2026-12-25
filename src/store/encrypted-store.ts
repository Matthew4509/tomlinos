// The server store with the person's own encryption in front of it (see src/auth/vault.ts). With encryption on, every
// record is sealed in this browser before it is sent, and opened here when it comes back: the server holds only
// ciphertext, and cannot even see file or folder names (folders are records too). With encryption off, records pass
// through as they are. While encryption is being turned on or off, both kinds are read and the new kind is written.
//
// Once encryption is fully on, a record that arrives NOT sealed is refused: it can only have been put there by someone
// other than this person's browser.
import { isSealed, keyId, seal, unseal, type VaultState } from '../auth/vault.ts';
import type { ServerStore } from './server-store.ts';
import { StoreConflict, StoreError, type ChargeRule, type ReadWatch, type Store, type StoreOp, type StoreRecord } from './store.ts';

const BATCH_BYTES = 8 * 1024 * 1024;
const BATCH_RECORDS = 50;
/** Said when this page's file key is not the account's current one (and when the server refuses a save for that). */
export const OLD_KEY =
  'Encryption of your files was turned off and on again in another window or on another device, so this page still has the old file key, and nothing was saved or changed. Reload the page (sign in again if asked), then try again.';

/** SHA-256 of some bytes, in hex: how a page names exact bytes to the server. */
async function fingerprint(data: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource)), b => b.toString(16).padStart(2, '0')).join('');
}

export class EncryptedStore implements Store {
  readonly label: string;
  readonly inner: ServerStore;
  /** The file key, or null while encryption is off (or before it is opened). */
  fileKey: CryptoKey | null = null;
  state: VaultState = 'off';
  /**
   * The public id of the account's current file key, as the server last said (null: not known, a key made before ids
   * were kept). A key with another id is an old one: encryption was turned off and on again elsewhere since this page
   * opened it. Nothing is sealed with it, and the server refuses it too.
   */
  keyId: string | null = null;
  /** Set when this page's key was dropped as an old one: the person is then told why, and to reload. */
  keyDropped = false;
  /**
   * After migrate() while turning off: the records that start with the seal marker though this page has just decrypted
   * them (record key => SHA-256 of their bytes). They are plain files whose own words start so, and the server, which
   * holds no key, cannot tell: "off" goes to it with this list. Only a file this page itself opened gets on it: a file
   * that merely fails to open may be sealed with a key this page does not have, and the real key must outlive it.
   */
  plainLookalikes: Record<string, string> = {};
  /** The same, kept between runs of migrate(), so a later run knows the file for what it is. */
  private readonly decrypted = new Map<string, string>();
  /**
   * Asks the server for the account's encryption now (and opens the key this browser kept). Called before a record that
   * does not fit this page's idea of it is refused: encryption may have been switched in another tab or on another device.
   */
  recheck: (() => Promise<void>) | null = null;

  constructor(inner: ServerStore) {
    this.inner = inner;
    this.label = inner.label;
  }

  private get sealing(): boolean {
    return this.state === 'on' || this.state === 'migrating-on';
  }

  private needKey(): CryptoKey {
    if (!this.fileKey) throw new StoreError(this.keyDropped ? OLD_KEY : 'Your files are encrypted, and this page does not have their key. Sign out and sign in again to open them.');
    return this.fileKey;
  }

  /** Whether a key is the account's current one, as far as this page knows (any key, while no id is known). */
  async current(fileKey: CryptoKey): Promise<boolean> {
    return !this.keyId || (await keyId(fileKey)) === this.keyId;
  }

  /**
   * The key to seal with now: the account's current one, after catching up once if this page's is older. Null when,
   * caught up, the files are not being sealed any more (turned off elsewhere).
   */
  private async sealingKey(): Promise<CryptoKey | null> {
    let fileKey = this.needKey();
    if (!(await this.current(fileKey)) && this.recheck) {
      await this.recheck();
      if (!this.sealing) return null;
      fileKey = this.needKey();
    }
    if (!(await this.current(fileKey))) throw new StoreError(OLD_KEY);
    return fileKey;
  }

  /**
   * Opens a sealed record. One that does not open with this page's key is not called tampering at once: encryption may
   * have been turned off and on again in another window or on another device, so this page holds the old key. The page
   * catches up once (which takes the new key if this browser kept it) and tries again; an old key is said to be one.
   */
  private async open(key: string, data: Uint8Array): Promise<Uint8Array | null> {
    try {
      return await unseal(this.needKey(), key, data);
    } catch (error) {
      if (error instanceof StoreError) throw error;
    }
    const tried = this.fileKey;
    if (this.recheck) {
      await this.recheck();
      // Turned off meanwhile: a record that starts with the seal marker is a plain file that happens to start so.
      if (this.state === 'off') return null;
      const now = this.needKey();
      if (now !== tried) {
        try {
          return await unseal(now, key, data);
        } catch {
          // Falls through to the words below.
        }
      }
    }
    if (this.fileKey && !(await this.current(this.fileKey))) throw new StoreError(OLD_KEY);
    throw new StoreError('A file could not be opened: it does not match your file key, so it was changed or moved on the server. It was not shown. Tell the owner of this desktop.');
  }

  chargeRule(): Promise<ChargeRule> {
    return this.inner.chargeRule();
  }

  async get(key: string, watch?: ReadWatch): Promise<StoreRecord | null> {
    const record = await this.inner.get(key, watch);
    return record ? this.opened(key, record) : null;
  }

  /** A version held still current is 'same': the copy the caller holds was opened when it was read. */
  async getIfChanged(key: string, version: string): Promise<StoreRecord | null | 'same'> {
    const record = await this.inner.getIfChanged(key, version);
    return record === 'same' || record === null ? record : this.opened(key, record);
  }

  /** A record as read from the server, opened when it is sealed. */
  private async opened(key: string, record: StoreRecord): Promise<StoreRecord> {
    if (isSealed(record.data)) {
      // Sealed, and this page has no key: encryption may have been turned on elsewhere. Catch up once before refusing.
      if (!this.fileKey && this.recheck) await this.recheck();
      // Encryption is off (and the server, asked just now, agrees): a plain file that happens to start with the seal
      // marker is just that, a plain file.
      if (this.state === 'off') return record;
      const data = await this.open(key, record.data);
      return data === null ? record : { version: record.version, data };
    }
    if (this.state === 'on') {
      // Encryption may have been turned off elsewhere since this page heard: catch up once before calling it tampering.
      if (this.recheck) await this.recheck();
      if (this.state !== 'on') return record;
      throw new StoreError('A file arrived from the server unencrypted although all your files are encrypted, so it was not opened: it may have been put there by someone else. Tell the owner of this desktop.');
    }
    return record;
  }

  async commit(ops: StoreOp[]): Promise<Record<string, string>> {
    if (!this.sealing) return this.inner.commit(ops, false);
    // Sealing with no key: this page caught up to an encryption switch before the key reached it. Catch up once more.
    if (!this.fileKey && this.recheck) await this.recheck();
    if (!this.sealing) return this.inner.commit(ops, false);
    const fileKey = await this.sealingKey();
    if (!fileKey) return this.inner.commit(ops, false);
    const sealed: StoreOp[] = [];
    for (const o of ops) sealed.push(o.op === 'put' ? { ...o, data: await seal(fileKey, o.key, o.data) } : o);
    return this.inner.commit(sealed, true, await keyId(fileKey));
  }

  /**
   * Rewrites every record into the kind the current state wants (sealed while turning on, plain while turning off). Safe
   * to stop and run again; a record changed meanwhile in another window is read again and redone.
   */
  async migrate(progress: (done: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    const keys = await this.inner.keys();
    const want = this.sealing;
    // Sealing: with the account's current key only, named to the server with every batch.
    const sealWith = want ? await this.sealingKey() : null;
    if (want && !sealWith) throw new StoreError('Encryption of your files was switched off in another window or on another device meanwhile. Reload My account to see where things stand.');
    const id = sealWith ? await keyId(sealWith) : undefined;
    this.plainLookalikes = {};
    let done = 0;
    let batch: Array<{ key: string; version: string; data: Uint8Array }> = [];
    let bytes = 0;

    const convert = async (key: string, data: Uint8Array): Promise<Uint8Array> => {
      if (sealWith) return seal(sealWith, key, data);
      const plain = await unseal(this.needKey(), key, data);
      if (isSealed(plain)) {
        this.plainLookalikes[key] = await fingerprint(plain);
        this.decrypted.set(key, this.plainLookalikes[key]);
      }
      return plain;
    };
    const flush = async () => {
      if (!batch.length) return;
      const ops: StoreOp[] = [];
      for (const r of batch) ops.push({ op: 'put', key: r.key, expect: r.version, data: await convert(r.key, r.data) });
      try {
        await this.inner.commit(ops, want, id);
      } catch (error) {
        if (!(error instanceof StoreConflict)) throw error;
        // Someone changed one of these meanwhile: redo them one at a time from what is there now.
        for (const r of batch) await this.one(r.key, want, convert, id);
      }
      done += batch.length;
      progress(done, keys.length);
      batch = [];
      bytes = 0;
    };

    for (const key of keys) {
      if (signal?.aborted) throw new StoreError('Stopped. Your files are safe: some are encrypted and some not yet, and both open. Carry on from My account.');
      const r = await this.inner.get(key);
      if (!r || (await this.converted(key, r.data, want))) {
        done++;
        continue;
      }
      batch.push({ key, version: r.version, data: r.data });
      bytes += r.data.length;
      if (batch.length >= BATCH_RECORDS || bytes >= BATCH_BYTES) await flush();
    }
    await flush();
    progress(keys.length, keys.length);
  }

  /**
   * Is this record already the kind wanted? While turning on, a record that starts with the seal marker but does not
   * open with the file key is a plain file that happens to start so (nothing else has sealed anything yet): it still
   * needs sealing, or it would be "encrypted" without ever opening again. While turning off, such a record is plain only
   * if this page decrypted those very bytes; anything else stops the change, with the key kept (it may be the wrong key,
   * or a damaged file, and turning off destroys the key).
   */
  private async converted(key: string, data: Uint8Array, want: boolean): Promise<boolean> {
    if (!isSealed(data)) return !want;
    const fileKey = this.needKey();
    try {
      await unseal(fileKey, key, data);
      return want;
    } catch {
      if (want) return false;
      const print = await fingerprint(data);
      if (this.decrypted.get(key) !== print) throw new StoreError('A file could not be opened with your key, so turning encryption off has stopped and the key is kept. Your files are safe: some are encrypted and some not yet. Sign out and sign in again, then carry on from My account. If this comes back, tell the owner of this desktop.');
      this.plainLookalikes[key] = print;
      return true;
    }
  }

  private async one(key: string, want: boolean, convert: (key: string, data: Uint8Array) => Promise<Uint8Array>, id: string | undefined): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = await this.inner.get(key);
      if (!r || (await this.converted(key, r.data, want))) return;
      try {
        await this.inner.commit([{ op: 'put', key, expect: r.version, data: await convert(key, r.data) }], want, id);
        return;
      } catch (error) {
        if (!(error instanceof StoreConflict)) throw error;
      }
    }
    throw new StoreError('One file kept changing while it was being converted. Close other windows and devices, then carry on from My account.');
  }
}
