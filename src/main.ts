// Entry point: choose where files are kept (the desktop's server, or this browser for a copy opened with no server).
// On the server, ask who is signed in first: nobody set up yet shows the owner's setup, nobody signed in shows the
// sign-in screen, a locked session shows the lock. Encrypted files are opened (password, a key this browser kept, or
// the recovery key after a reset). Then start the desktop. If that fails, say so plainly with a Reload button; never
// loop or erase.
import { AuthApi, type AuthStatus, type PublicUser } from './auth/api.ts';
import { forgetMemoryPasswords } from './apps/mail/account.ts';
import { FilesVault } from './auth/files.ts';
import { chooseEncryption, confirmDecryptScreen, encryptionOffScreen, openFilesScreen, showRecoveryKey, signIn, unlockFirst } from './auth/gate.ts';
import { forgetKeys, markLockPending, pendingLock, markSignOutPending, retrySignOutWhenOnline, signOutPending } from './auth/vault.ts';
import { h } from './core/dom.ts';
import { OTHER_PERSON, answerUser, onOtherPerson, setPageUser } from './net/fetchjson.ts';
import { fitAboveKeyboard } from './core/keyboard.ts';
import { pageVersion } from './core/local.ts';
import { startDesktop } from './shell/shell.ts';
import type { Account, Shell } from './shell/types.ts';
import { BrowserStore } from './store/browser-store.ts';
import { EncryptedStore } from './store/encrypted-store.ts';
import { ServerStore } from './store/server-store.ts';
import type { Store } from './store/store.ts';

/** Only a path on this same site is accepted, so a config file cannot point the desktop at another host. */
const samePath = (value: unknown): value is string => typeof value === 'string' && /^\/[A-Za-z0-9._\/-]*$/.test(value) && !value.includes('//') && !value.includes('..');

/** storage.json could not be read, or says nothing this desktop knows: the start stops with these words. */
class ConfigProblem extends Error {}

/**
 * Where the files are kept, as storage.json says (every build writes one: "server" on a server, "browser" for a copy kept
 * in this browser). A file that cannot be read or says neither stops the start with the reason: guessing "browser" would
 * open an empty desktop on a server whose files are only out of reach, and new work would stay in this browser.
 */
async function chooseStore(): Promise<{ store: Store; auth: string | null }> {
  const unread = (why: string) => new ConfigProblem(`The desktop could not find out where your files are kept: ${why}. No desktop was opened, so nothing was saved in the wrong place.`);
  let config: { backend?: unknown; api?: unknown; auth?: unknown } | null;
  try {
    const res = await fetch('storage.json', { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) throw unread(`its settings file (storage.json) answered ${res.status}`);
    config = await res.json().catch(() => {
      throw unread('its settings file (storage.json) is damaged');
    });
  } catch (error) {
    throw error instanceof ConfigProblem ? error : unread("the desktop's server could not be reached");
  }
  if (config?.backend === 'server' && samePath(config.api)) {
    return { store: new ServerStore(config.api), auth: samePath(config.auth) ? config.auth : null };
  }
  if (config?.backend === 'browser') return { store: await BrowserStore.open(), auth: null };
  throw unread('its settings file (storage.json) names no place this desktop knows');
}

function fatal(root: HTMLElement, error: unknown): void {
  console.error(error);
  const reason = error instanceof Error && error.message ? error.message : 'An unknown fault stopped the desktop starting.';
  const button = h('button', { type: 'button', class: 'btn primary' }, 'Reload');
  button.addEventListener('click', () => location.reload());
  root.replaceChildren(
    h(
      'main',
      { class: 'fatal', role: 'alert' },
      h('h1', {}, 'The desktop could not start'),
      h('p', {}, reason),
      h('p', {}, 'Your files were not changed. Check the connection, then reload.'),
      button,
    ),
  );
  button.focus();
}

async function boot(root: HTMLElement): Promise<void> {
  const chosen = await chooseStore();
  if (!chosen.auth || !(chosen.store instanceof ServerStore)) {
    await startDesktop(root, chosen.store, null);
    return;
  }
  const server = chosen.store;
  const store = new EncryptedStore(server);
  const api = new AuthApi(chosen.auth);
  // A Sign out that did not reach the server (the connection dropped): finished before anything is shown, and while it
  // still does not get through, nobody is let in on the old session.
  // Still waiting: tried again when the browser is back online, until someone signs in here (then stopped).
  let stopRetry = () => {};
  if (await signOutPending()) await api.logout().then(() => markSignOutPending(false), () => { stopRetry = retrySignOutWhenOnline(() => api.logout()); });
  let status: AuthStatus = await api.status();
  if (status.signedIn && (await signOutPending())) status = { signedIn: false, front: status.front };
  document.getElementById('boot')?.remove();
  if (!status.signedIn) await forgetKeys();
  // The screen was locked while the server could not be reached, and the page reloaded before the lock got through:
  // the server locks the session now, before anything is shown, with the look it was locked with.
  const pending = status.signedIn && !status.locked && status.user ? await pendingLock(status.user.id) : null;
  if (pending) {
    status = await api.lock(pending.look);
    await markLockPending(status.user!.id, false);
  }
  if (status.signedIn && status.locked) {
    status = await unlockFirst(root, api, status);
    // Signed out from the lock (Sign out, or too many wrong tries): the last person's kept file key goes too.
    if (!status.signedIn) await forgetKeys();
  }
  if (!status.signedIn) status = await signIn(root, api, status);
  stopRetry();
  await markSignOutPending(false);
  let user = status.user as PublicUser;
  // From here on every request names this person, and the server refuses any once the session is someone else's.
  setPageUser(user.id);
  // Every change in My account hands its answer's person here: an answer without one is refused, not taken as done.
  const files = new FilesVault(api, store, () => user, next => (user = answerUser(next)));
  // Every unlocked signed-in answer carries the wrapped file key; if one ever does not while the account says it is
  // encrypted, ask again rather than treat the files as plain. A locked answer carries no key (the server keeps it from
  // a locked screen), so the page keeps what it has until the unlock answers with the key.
  const keysOf = async (s: AuthStatus) => {
    const now = s.vaultKeys === undefined && s.user && s.user.vault !== 'off' ? await api.status() : s;
    return now.locked ? files.keys : now.vaultKeys;
  };
  files.apply(await keysOf(status));

  // First set-up: the owner's recovery key, and encryption if they chose it. Shown once, before the desktop.
  if (status.adopted !== undefined && status.password) {
    const intro = 'If you forget your password, this key lets you choose a new one yourself (Forgot your password? on the sign-in screen).';
    if (status.encrypt) {
      const key = await files.turnOn(status.password, '');
      await showRecoveryKey(root, key, `${intro} Your files are encrypted: your password or this key opens them. If you lose both, nobody can open them.`);
    } else {
      await showRecoveryKey(root, await files.makeRecoveryKey(status.password, ''), intro);
    }
  }
  let firstRunNote = '';
  if (status.adopted === undefined && status.password && !user.admin && !user.recoveryKey && user.vault === 'off') {
    // Someone the owner added, signing in for the first time: the owner's set-up choice (encrypted unless they
    // untick it) and their recovery key. After this they have a recovery key, so it is asked once.
    const intro = 'If you forget your password, this key lets you choose a new one yourself (Forgot your password? on the sign-in screen).';
    try {
      if (await chooseEncryption(root, user.display)) {
        const key = await files.turnOn(status.password, '');
        await showRecoveryKey(root, key, `${intro} Your files are encrypted: your password or this key opens them. If you lose both, nobody can open them.`);
      } else {
        await showRecoveryKey(root, await files.makeRecoveryKey(status.password, ''), intro);
      }
    } catch (error) {
      firstRunNote = `Your files could not be set up just now (${error instanceof Error ? error.message : 'unknown error'}), so they are not encrypted yet. Go to My account > Your files to encrypt them, and Sign-in options for a recovery key.`;
    }
  }
  const leave = async () => {
    await api.logout().catch(() => markSignOutPending(true));
    await forgetKeys();
    location.reload();
  };
  /**
   * After the page has taken the server's latest word on encryption (signing in again here, or catching up): a move
   * away from encrypted that this page did not make is asked about before anything carries on, since that word is only
   * the server's people file. False when the person signed out (the page is then reloading).
   */
  const vetted = async (was: string, password?: string): Promise<boolean> => {
    // From encrypted straight to off (a turn-off this page never saw start): asked, unless it was started in this browser.
    if ((was === 'on' || was === 'migrating-on') && !files.keys && !(await files.turningOffHere())) {
      if ((await encryptionOffScreen(root, user)) === 'continue') return true;
      await leave();
      return false;
    }
    if (was !== 'migrating-off' && files.keys?.state === 'migrating-off' && files.open && !(await files.turningOffHere())) {
      const how = await confirmDecryptScreen(root, files, user, password, false);
      if (how === 'signout') {
        await leave();
        return false;
      }
      if (how === 'keep') void files.move().catch(() => undefined);
    }
    return true;
  };
  // The encryption state is only the server's word, kept in its people file beside the sealed files. "Off" while this
  // browser still holds the person's file key is asked about first: turned off elsewhere it is expected, but set by hand
  // it would have every new save stored readable.
  if (!files.keys && (await files.keptHere()) && (await encryptionOffScreen(root, user)) === 'signout') {
    await leave();
    return;
  }
  // Opened with the recovery key after a reset by the owner: anything started under the password that was set for
  // this person (decrypting their files, say) is theirs to confirm first, not to carry on quietly.
  let reopened = false;
  if (!(await files.openQuietly(status.password))) {
    const wasStale = !!files.keys?.stale;
    const how = await openFilesScreen(root, files, user, status.password);
    if (how === 'signout') {
      await leave();
      return;
    }
    reopened = how === 'open' && wasStale && !files.keys?.stale;
  }
  // Turning encryption off, found part-way: carried on only once the person says so, before the desktop opens (so
  // nothing is saved readable meanwhile). Whoever can change the server's people file could have started it; one started
  // in this browser with the password carries on (unless the password was reset since).
  if (files.keys?.state === 'migrating-off' && files.open && (reopened || !(await files.turningOffHere())) && (await confirmDecryptScreen(root, files, user, status.password, reopened)) === 'signout') {
    await leave();
    return;
  }
  delete status.password;

  let shell: Shell | null = null;
  let asking: Promise<void> | null = null;
  /** Changes the note of the sign-in screen this page shows after a sign-out, while it shows. */
  let renote: ((text: string) => void) | null = null;
  /** The latest word on the session that came while signing out, before that screen showed. */
  let laterNote: string | null = null;
  const account: Account = {
    api,
    files,
    user: () => user,
    setUser: next => {
      user = answerUser(next);
    },
    // The desktop is hidden while the sign-in screen shows. The same person signing in again carries on where they
    // were (unsaved work included); anyone else gets a fresh page, so no one sees another person's windows.
    signOut: message => {
      // Already signed out here, and the session has changed again since (someone else signed in in another tab): the
      // screen says the latest, not what it said first.
      if (asking && message) {
        if (renote) renote(message);
        else laterNote = message;
      }
      asking ??= (async () => {
        // A sign-out the server did not take (out of reach, or refused) is remembered in this browser and finished on
        // the next load, and this screen shows the sign-in all the same, saying so.
        const unsent = !message && !(await api.logout().then(() => true, () => false));
        const remembered = unsent && (await markSignOutPending(true));
        const stopRetry = remembered ? retrySignOutWhenOnline(() => api.logout()) : () => {};
        shell?.lock.cover();
        let now = await api.status().catch((): AuthStatus => ({ signedIn: false }));
        if (unsent) now = { signedIn: false, front: now.front };
        // Someone else signed in in another tab of this browser (the shared cookie names them now): this page is never
        // shown or used as them. Their session stays, and so does the file key this browser keeps, which is theirs.
        const other = now.signedIn && !!now.user && now.user.id !== user.id;
        // However the session ended (Sign out here or on the lock screen, wrong PINs, signed out elsewhere), the file
        // key this browser kept and the mail passwords in memory go with it, so the next person cannot use them.
        if (!message || !now.signedIn) {
          await forgetKeys();
          forgetMemoryPasswords();
        }
        const said = !unsent ? 'You have signed out.'
          : remembered ? 'You have signed out on this screen, but the server could not be reached to end the session there. It is ended when this browser is back online, or the next time TOMLIN OS is opened here.'
          : 'You have signed out on this screen, but the server could not be reached to end the session there, and this browser could not keep a note to end it later. Sign in and out again once you are connected.';
        const next = now.signedIn && !other ? now
          : await signIn(root, api, other ? { signedIn: false, front: now.front } : now, laterNote ?? (other ? OTHER_PERSON : message ?? said), set => (renote = set));
        laterNote = null;
        renote = null;
        stopRetry();
        await markSignOutPending(false);
        if (next.user?.id === user.id) {
          user = next.user;
          const was = files.keys?.state ?? 'off';
          files.apply(await keysOf(next));
          await files.openQuietly(next.password);
          // Still covered: a change of encryption made elsewhere is asked about before the desktop shows again.
          const stay = await vetted(was, next.password);
          delete next.password;
          if (!stay) return;
          shell?.lock.reset();
          shell?.lock.announceSignIn(user.id);
          if (next.locked) shell?.lock.lockedByServer();
        } else location.reload();
      })().finally(() => (asking = null));
      return asking;
    },
  };
  // The server refused a request because the session is now someone else's: stop, and say so.
  onOtherPerson(() => void account.signOut(OTHER_PERSON));
  server.onAuthLost = (kind, message) => {
    if (kind === 'locked') shell?.lock.lockedByServer();
    else void account.signOut(message);
  };
  // Encryption was switched on or off in another window or on another device, and a save here was refused for it: take
  // the server's word on the state and open the files with the key this browser kept (the other window keeps it), so
  // the next save goes through. Without that key, the next save says to sign in again.
  let catchingUp: Promise<void> | null = null;
  const catchUp = (): Promise<void> => {
    catchingUp ??= (async () => {
      const now = await api.status();
      if (!now.signedIn || now.user?.id !== user.id) return;
      user = now.user;
      const was = files.keys?.state ?? 'off';
      files.apply(await keysOf(now));
      await files.openQuietly();
      if (files.keys?.state !== was && files.keys?.state !== 'on' && files.keys?.state !== 'migrating-on') {
        shell?.lock.cover();
        if (await vetted(was)) shell?.lock.reset();
      }
    })().catch(() => undefined).finally(() => (catchingUp = null));
    return catchingUp;
  };
  server.onVaultChanged = () => void catchUp();
  // A record that does not fit this page's idea of the encryption is checked against the server's word first.
  store.recheck = catchUp;
  shell = await startDesktop(root, store, account);
  // Any tab of this browser still open for someone else stops at once.
  shell.lock.announceSignIn(user.id);
  if (status.adopted) shell.toast('Welcome. The files that were already on this desktop are now yours.');
  if (firstRunNote) shell.toast(firstRunNote);
  else if (!user.recoveryKey) shell.toast('You have no recovery key yet. Make one in My account, so a forgotten password can be recovered.');
  // Encryption being turned on or off was interrupted (or has just been chosen at set-up): carry on in the background.
  if (files.moving) {
    const s = shell;
    s.toast(files.keys?.state === 'migrating-on' ? 'Encrypting your files in the background. You can keep working.' : 'Decrypting your files in the background.');
    files.move().then(
      () => s.toast(files.encrypted ? 'All your files are encrypted.' : 'Your files are no longer encrypted.'),
      error => void s.report('Converting your files stopped', error),
    );
  }
}

fitAboveKeyboard();
// The version this page runs, read before anything else: an update made while it stays open does not change it.
void pageVersion();
const root = document.getElementById('root');
if (root) boot(root).catch(error => fatal(root, error));
