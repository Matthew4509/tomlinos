// Everything about opening, encrypting and recovering one person's files, in one place, used by the start-up screens
// and My account. It holds the file key for the page (in the encrypting store) and never sends it anywhere: the server
// gets only wraps it cannot open, and a proof made from the recovery key.
import { Bus } from '../core/bus.ts';
import type { EncryptedStore } from '../store/encrypted-store.ts';
import { AuthFailure, type AuthApi, type PublicUser, type WrapBody } from './api.ts';
import {
  forgetKeyOf, keepKey, keyId, lockDown, markTurningOff, newFileKey, newRecoveryKey, recoveryParts, restoreKey, turningOffHere, unwrapWithPassword,
  unwrapWithRecovery, wrapWithPassword, wrapWithRecovery, type VaultKeys,
} from './vault.ts';

// Every new wrap of the file key, and every start of a move, names the key it was made from (its public id, keyId in
// vault.ts): the server takes it only from the account's current key, so a tab or device left open while encryption was
// turned off and on again elsewhere can never replace the wraps that open the files.

export class FilesVault {
  keys: VaultKeys | null = null;
  /** While files are being encrypted or decrypted: how far it has got. */
  progress: { done: number; total: number } | null = null;
  /** Told when the state or the progress changes (My account listens). */
  readonly changed = new Bus<void>();
  private running: Promise<void> | null = null;
  private api: AuthApi;
  private store: EncryptedStore;
  private user: () => PublicUser;
  private setUser: (u: PublicUser) => void;

  constructor(api: AuthApi, store: EncryptedStore, user: () => PublicUser, setUser: (u: PublicUser) => void) {
    this.api = api;
    this.store = store;
    this.user = user;
    this.setUser = setUser;
  }

  /** Takes the server's latest word on encryption (after sign-in or a change). */
  apply(keys: VaultKeys | null | undefined): void {
    this.keys = keys ?? null;
    this.store.state = this.keys?.state ?? 'off';
    this.store.keyId = this.keys?.keyId ?? null;
    if (!this.keys) this.store.fileKey = null;
    this.changed.emit();
  }

  get encrypted(): boolean {
    return this.keys !== null;
  }

  /** Has this page got the key it needs (always true with encryption off)? */
  get open(): boolean {
    return !this.keys || this.store.fileKey !== null;
  }

  get moving(): boolean {
    return this.keys?.state === 'migrating-on' || this.keys?.state === 'migrating-off';
  }

  private async use(fileKey: CryptoKey): Promise<void> {
    const daily = await lockDown(fileKey);
    this.store.fileKey = daily;
    this.store.keyDropped = false;
    await keepKey(this.user().id, daily);
  }

  /** The public id of the key this page holds, to name it to the server (nothing when it holds none). */
  private async heldKeyId(): Promise<{ keyId?: string }> {
    return this.store.fileKey ? { keyId: await keyId(this.store.fileKey) } : {};
  }

  /** Whether a key is the account's current file key (any key, for one made before ids were kept). */
  private current(fileKey: CryptoKey): Promise<boolean> {
    return this.store.current(fileKey);
  }

  /** Whether this browser still holds this person's file key (kept when their files were last opened here). */
  async keptHere(): Promise<boolean> {
    return (await restoreKey(this.user().id)) !== null;
  }

  /** Opens the files without asking: with the password just typed, or the key this browser kept. */
  async openQuietly(password?: string): Promise<boolean> {
    if (!this.keys) {
      // Only this person's key: the note that they turned encryption off in this browser stays for other tabs.
      await forgetKeyOf(this.user().id);
      return true;
    }
    if (password && !this.keys.stale) {
      try {
        await this.use(await unwrapWithPassword(this.keys, password));
        return true;
      } catch {
        // Not opened by this password (reset elsewhere): fall through.
      }
    }
    // The key this browser kept, only if it is still the account's: kept before encryption was turned off and on again
    // elsewhere, it is an old key, and the password is asked as on a device that never had one.
    const kept = await restoreKey(this.user().id);
    if (kept && (await this.current(kept))) {
      this.store.fileKey = kept;
      this.store.keyDropped = false;
      return true;
    }
    // The key this page already holds, likewise: an old one is dropped, so nothing more is sealed with it.
    if (this.store.fileKey && !(await this.current(this.store.fileKey))) {
      this.store.fileKey = null;
      this.store.keyDropped = true;
    }
    return false;
  }

  async openWithPassword(password: string): Promise<void> {
    if (!this.keys) return;
    try {
      await this.use(await unwrapWithPassword(this.keys, password));
    } catch {
      throw new Error('That password does not open your files. Type the password you signed in with. If it was reset by the owner, use your recovery key instead.');
    }
  }

  /** After a reset by the owner: the recovery key opens the files, and they are re-wrapped for the current password. */
  async openWithRecovery(recoveryKey: string, password: string): Promise<void> {
    if (!this.keys) return;
    const parts = await recoveryParts(recoveryKey);
    let fileKey: CryptoKey;
    try {
      fileKey = await unwrapWithRecovery(this.keys.wrapRk, parts.kek, true);
    } catch {
      throw new Error('That recovery key does not open your files. Check it letter by letter (dashes and capitals do not matter).');
    }
    const r = await this.api.vaultRewrap(parts.auth, { ...(await wrapWithPassword(fileKey, password)), keyId: await keyId(fileKey) });
    this.setUser(r.user);
    this.apply(r.vaultKeys);
    await this.use(fileKey);
  }

  /** A new recovery key (shown once by the caller). With encryption on, the file key is re-wrapped for it. */
  async makeRecoveryKey(password: string, code: string): Promise<string> {
    const key = newRecoveryKey();
    const parts = await recoveryParts(key);
    let wrapRk: string | null = null;
    let id: string | undefined;
    if (this.keys) {
      const fileKey = await unwrapWithPassword(this.keys, password, true).catch(() => {
        throw new Error('That password is not right, so nothing was changed.');
      });
      wrapRk = await wrapWithRecovery(fileKey, parts.kek);
      id = await keyId(fileKey);
    }
    const r = await this.api.recoveryKey(password, code, parts.auth, wrapRk, id);
    this.setUser(r.user);
    return key;
  }

  /** Turns encryption on: a new file key and a new recovery key (returned, to show once). finish() then converts the files. */
  async turnOn(password: string, code: string): Promise<string> {
    // Only from "off". A page still showing "off" while another tab or device turned encryption on (or is turning it off)
    // must not make a second file key: the server keeps the first, and files sealed with the second would never open.
    if (this.keys) throw new Error('Your files are already encrypted, or being encrypted or decrypted, from another window or device. Reload My account to see where things stand.');
    const recovery = newRecoveryKey();
    const parts = await recoveryParts(recovery);
    const fileKey = await newFileKey();
    const wrap = await wrapWithPassword(fileKey, password);
    const wrapRk = await wrapWithRecovery(fileKey, parts.kek);
    // The key is kept in this browser BEFORE the server is told: another tab that hears of the switch the moment after
    // finds it there (told first, that tab could catch up to "encrypted" with no key to seal with).
    await this.use(fileKey);
    let r: { user: PublicUser; vaultKeys: VaultKeys | null };
    try {
      r = await this.api.vault('migrating-on', { password, code, ...wrap, wrapRk, rkAuth: parts.auth, keyId: await keyId(fileKey) });
    } catch (error) {
      // Only this person's key, kept just above, goes: other people's kept keys and waiting locks in this browser stay.
      this.store.fileKey = null;
      await forgetKeyOf(this.user().id);
      throw error;
    }
    // Encrypting again: a turn-off made here earlier is over, so a later one said by the server alone is asked about.
    await markTurningOff(this.user().id, false);
    this.setUser(r.user);
    this.apply(r.vaultKeys);
    return recovery;
  }

  async turnOff(password: string, code: string): Promise<void> {
    if (!this.open) throw new Error('Open your files first (sign in again with your password).');
    // Noted BEFORE the server is told, so another tab that catches up the moment after finds the note already there.
    await markTurningOff(this.user().id, true);
    let r: { user: PublicUser; vaultKeys: VaultKeys | null };
    try {
      r = await this.api.vault('migrating-off', { password, code, ...(await this.heldKeyId()) });
    } catch (error) {
      await markTurningOff(this.user().id, false);
      throw error;
    }
    this.setUser(r.user);
    this.apply(r.vaultKeys);
  }

  /** Whether turning encryption off was started in this browser, with the password (not only said by the server). */
  turningOffHere(): Promise<boolean> {
    return turningOffHere(this.user().id);
  }

  /** Part-way through turning encryption off, the person decides to keep it: back to encrypting, with the same key. */
  async keepEncrypted(password: string, code: string): Promise<void> {
    if (this.keys?.state !== 'migrating-off') return;
    if (!this.open) throw new Error('Open your files first (sign in again with your password).');
    const r = await this.api.vault('migrating-on', { password, code, ...(await this.heldKeyId()) });
    await markTurningOff(this.user().id, false);
    this.setUser(r.user);
    this.apply(r.vaultKeys);
  }

  /**
   * Converts every file to the state being moved to, then tells the server it is done. The server checks every file
   * first; one saved meanwhile by another page in the old kind is converted on another pass (a few at most).
   */
  async finish(progress: (done: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    if (!this.keys || !this.moving) return;
    const target = this.keys.state === 'migrating-on' ? 'on' : 'off';
    let r: { user: PublicUser; vaultKeys: VaultKeys | null };
    for (let pass = 1; ; pass++) {
      await this.store.migrate(progress, signal);
      try {
        r = await this.api.vault(target, target === 'off' ? { plainLookalikes: this.store.plainLookalikes } : {});
        break;
      } catch (error) {
        if (!(error instanceof AuthFailure && error.data.redo) || pass >= 3) throw error;
      }
    }
    this.setUser(r.user);
    this.apply(r.vaultKeys);
    if (target === 'off') {
      // Only the key goes: the note that the turn-off was made here stays (until sign-out or encrypting again), so
      // another tab of this browser that catches up to "off", at any moment, carries on without asking.
      await forgetKeyOf(this.user().id);
    }
  }

  /** Runs finish() once (a second call joins the first), reporting progress to anyone listening. */
  move(): Promise<void> {
    this.running ??= this.finish((done, total) => {
      this.progress = { done, total };
      this.changed.emit();
    }).finally(() => {
      this.running = null;
      this.progress = null;
      this.changed.emit();
    });
    return this.running;
  }

  /** The file key wrapped for a new password (for a password change), or null with encryption off. */
  async wrapForNewPassword(current: string, next: string): Promise<WrapBody | null> {
    if (!this.keys) return null;
    const fileKey = await unwrapWithPassword(this.keys, current, true).catch(() => {
      throw new Error('That password is not right, so nothing was changed.');
    });
    return { ...(await wrapWithPassword(fileKey, next)), keyId: await keyId(fileKey) };
  }

  /** No password and no recovery key: set the locked files aside on the server (kept, not deleted) and start empty. */
  async abandon(password: string, code = ''): Promise<void> {
    const r = await this.api.vaultAbandon(password, code, this.keys?.keyId);
    this.setUser(r.user);
    this.apply(null);
    // Only this person's key: other people's kept keys and waiting locks in this browser stay.
    await forgetKeyOf(this.user().id);
  }
}
