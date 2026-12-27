// Tomlin - connect to local LLM network: see a home PC running TOMLIN from this desktop, and chat with a model loaded
// on it. The home PC only dials out to this TOMLIN OS and collects sealed requests; nothing calls in to it. Linking
// uses two one-time codes, one shown here and typed at the home PC and one shown there and typed here; after that what
// the home PC's owner chose there (a PIN, a password, or neither) is asked for every time this window opens, and the
// home PC checks it. The link's keys live in the person's own files (/System, sealed when their files are encrypted);
// what is typed and the opened session are never kept. The work is in tomlin/link.ts.
import { h, on } from '../core/dom.ts';
import { ServiceApi } from '../net/service.ts';
import { classicBar } from '../shell/menubar.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';
import { helpMenu } from './classic-menus.ts';
import { HomeLink, HomeSaid, type ChatTurn, type Guard, type HomeInfo, type HomeStatus, type KeyStore } from './tomlin/link.ts';
import { changeFile } from '../shell/jsonfile.ts';
import type { FileSystem } from '../fs/fs.ts';

export const KEYS_PATH = '/System/tomlin-link.json';
/** Where TOMLIN (the program for the home PC) is published: its newest release, with the installer and the zip. */
export const TOMLIN_RELEASE = 'https://github.com/Matthew4509/Tomlin/releases/latest';
/** The oldest TOMLIN that can be linked. */
export const TOMLIN_OLDEST = '2.2.2';

/**
 * Where the link's keys are kept: one hidden file in the person's own files. "No file" (null) is told apart from "the
 * files could not be read just now" (thrown): only the first may lead to Connect, which removes a link the server lists.
 */
export function filesKeyStore(fs: FileSystem): KeyStore {
  const named = (list: { name: string }[], name: string) => list.some(e => e.name.toLowerCase() === name);
  return {
    read: async () => {
      // Each folder on the way is listed, so a folder that cannot be read throws instead of looking empty.
      if (!named(await fs.list('/', true), 'system')) return null;
      if (!named(await fs.list('/System', true), 'tomlin-link.json')) return null;
      return fs.readText(KEYS_PATH);
    },
    // Over the copy there now, through the one small-file writer (it makes /System when needed).
    write: text => changeFile(fs, KEYS_PATH, async () => ({ id: (await fs.stat(KEYS_PATH))?.id ?? '', text, result: undefined }), { hidden: true }),
    remove: async () => {
      if (await fs.exists(KEYS_PATH)) await fs.remove([KEYS_PATH]);
    },
  };
}

/** Said each time the window opens while the person's files are not encrypted. */
export const ENCRYPT_FIRST = 'Storing a key in plain text is not safe. With your files not encrypted, this link\'s keys are kept in plain text on this server, and anyone who can read the server\'s files could use them to read everything that passes between this desktop and your home PC, including the PIN or password as it is sent. We strongly recommend encrypting your files first. If you linked before encrypting, remove that link and connect again afterwards: its keys were kept in plain text.';

/** The guide's last words: whether the server could read the link's keys depends on whether the person's files are encrypted. */
export function serverWords(encrypted: boolean | null): string {
  const passes = 'This server only passes sealed boxes between your browser and the home PC.';
  if (encrypted === true) return `${passes} It cannot read them: the link's keys are kept in your files, which are encrypted.`;
  if (encrypted === false) return `${passes} Your files are not encrypted, so the link's keys are kept readable on this server, and whoever runs it could open those boxes. To stop that, turn on Encrypt my files in My account.`;
  return `${passes} It cannot read them while your files are encrypted (My account, Encrypt my files); with that off, the link's keys are kept readable on this server.`;
}

/**
 * What the person needs and how to connect, for someone who has never done it (and, in a fold, how to get TOMLIN for
 * someone who does not have it). Shown before Connect is pressed, and from the Help menu at any time.
 */
export function connectGuide(encrypted: boolean | null = null): HTMLElement {
  const need = (lead: string, rest: string) => h('li', {}, h('b', {}, lead), ' ', rest);
  return h('div', { class: 'tomlin-guide', 'data-guide': '1' },
    h('h3', { class: 'tomlin-sub' }, 'What you need'),
    h('ul', { class: 'tomlin-points', 'data-need': '1' },
      need('A PC at home, left on, with TOMLIN running.', 'A chat model must be loaded there to chat with it: nothing loads by itself.'),
      need(`TOMLIN ${TOMLIN_OLDEST} or newer on that PC.`, 'In it, Settings, Allow remote connections must be switched on.'),
      need('Both apps open side by side, once.', 'Linking takes a code from each, typed into the other.'),
      need('Nothing set up on your modem or router.', 'The home PC only calls out to this TOMLIN OS, the way a browser does, so no port is opened or forwarded and nothing calls in to it.')),
    h('details', { class: 'tomlin-install', 'data-install': '1' },
      h('summary', {}, 'Don\'t have TOMLIN yet? How to install it'),
      h('p', {}, 'TOMLIN runs on 64-bit Windows 11 or 10, on your own PC. Get it from its latest release page: ',
        h('a', { href: TOMLIN_RELEASE, target: '_blank', rel: 'noopener noreferrer', title: 'Opens TOMLIN\'s release page on GitHub in a new browser tab', 'data-release': '1' }, 'TOMLIN, latest release'), '.'),
      h('ol', { class: 'tomlin-points' },
        h('li', {}, 'Easiest: download TOMLIN-Setup-<version>.exe and double-click it.'),
        h('li', {}, 'Or download tomlin-<version>.zip, unzip it, and double-click Install TOMLIN.cmd.'),
        h('li', {}, 'Both carry everything they need. Then, in TOMLIN, hire someone or load a chat model.'))),
    h('h3', { class: 'tomlin-sub' }, 'How to connect'),
    h('ol', { class: 'tomlin-points', 'data-how': '1' },
      h('li', {}, 'In TOMLIN at home, open Settings, Allow remote connections, and switch it on. It shows its code.'),
      h('li', {}, 'Press Connect in this window. It shows its address and its code.'),
      h('li', {}, 'Type the home PC\'s code here, and this address and code there. Both apps need both codes; which is typed first does not matter.'),
      h('li', {}, 'At the home PC, choose what remote connection requires (a PIN, a password, or neither) and press Link.'),
      h('li', {}, 'From then on, open this window anywhere, type the PIN or password, and chat.')),
    h('p', { class: 'hint', 'data-server': '1' }, serverWords(encrypted)));
}

const isAbort = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'AbortError';
const wordsOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');

/** "3 minutes ago", for when the home PC last asked this server for requests. */
export function agoWords(iso: string | null, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return 'has not been seen yet';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 90) return 'was seen just now';
  if (s < 3600) return `was last seen ${Math.round(s / 60)} minutes ago`;
  if (s < 2 * 86400) return `was last seen ${Math.round(s / 3600)} hours ago`;
  return `was last seen ${Math.round(s / 86400)} days ago`;
}

/** "9:05" left of a code's ten minutes. */
export function leftWords(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const tomlinApp: AppDef = {
  ...APPS.tomlin,
  async launch(app) {
    const shell = app.shell;
    app.root.classList.add('tomlin');
    if (!shell.account) {
      app.root.append(h('p', { class: 'pad' }, 'This needs TOMLIN OS running on its server, with you signed in: the server is the mailbox your home PC collects requests from.'));
      return;
    }
    const api = new ServiceApi(shell.account.api.base, 'tomlin');
    const fs = shell.fs;
    const store = filesKeyStore(fs);
    /** Whether the person's files are encrypted, for the guide's words on what the server can read. */
    const encrypted = (): boolean => shell.account?.files.keys?.state === 'on';
    // A call never answered is dropped just after HomeLink's own 20 s limit (ServiceApi turns the time-out into "could
    // not be reached").
    const link = new HomeLink((op, body) => api.call<Record<string, unknown>>(op, { body, signal: AbortSignal.timeout(21_000) }), store);

    // ---- What is on screen ----
    type View = 'loading' | 'connect' | 'code' | 'pin' | 'open';
    let view: View = 'loading';
    let home: HomeInfo | null = null;
    let status: HomeStatus | null = null;
    let busy = false;
    let turns: ChatTurn[] = [];
    /** The chat being answered: its request id (once sent) and the way to stop waiting for it. */
    let answering: { id: string | null; stop: AbortController } | null = null;
    let pairing: AbortController | null = null;

    const note = h('p', { class: 'tomlin-note', role: 'status' });
    const body = h('div', { class: 'tomlin-body' });
    const say = (text: string, bad = false) => {
      note.textContent = text;
      note.classList.toggle('bad', bad);
      note.hidden = !text;
    };

    const bar = classicBar({
      menus: [
        { label: 'File', items: [
          { label: 'Connect a home PC...', icon: 'insert-link', enabled: () => view === 'connect' && !busy, action: () => void connect() },
          { label: 'Lock', icon: 'pause', enabled: () => view === 'open', action: () => lockNow('Locked.') },
          { separator: true },
          { label: 'Close', icon: 'close', action: () => app.close() },
        ] },
        { label: 'Chat', items: [
          { label: 'New chat', icon: 'new', enabled: () => view === 'open' && !answering, action: () => newChat() },
          { label: 'Stop the answer', icon: 'stop', enabled: () => !!answering, action: () => void stopAnswer() },
        ] },
        { label: 'Link', items: [
          { label: 'Refresh', icon: 'refresh', enabled: () => view === 'open' && !busy, action: () => void refresh() },
          { separator: true },
          { label: 'Remove link...', icon: 'delete', danger: true, enabled: () => link.linked && !busy, action: () => void removeLink() },
        ] },
        helpMenu(shell, [{ label: 'What you need and how to connect', icon: 'help', action: () => void showGuide() }], app),
      ],
      tools: [
        { id: 'new', label: 'New chat', icon: 'new', enabled: () => view === 'open' && !answering, action: () => newChat() },
        { id: 'stop', label: 'Stop the answer', icon: 'stop', enabled: () => !!answering, action: () => void stopAnswer() },
        '|',
        { id: 'refresh', label: 'Refresh', icon: 'refresh', enabled: () => view === 'open' && !busy, action: () => void refresh() },
        { id: 'lock', label: 'Lock', icon: 'pause', enabled: () => view === 'open', action: () => lockNow('Locked.') },
        '|',
        { id: 'remove', label: 'Remove link', icon: 'delete', enabled: () => link.linked && !busy, action: () => void removeLink() },
      ],
    }, { layer: shell.menus, signal: app.signal, scope: app.root, doc: () => body.querySelector<HTMLElement>('input, textarea, button') ?? body, label: 'Tomlin menu bar' });
    app.root.append(bar.el, note, body);
    say('');

    const show = (next: View, ...kids: (Node | null)[]) => {
      view = next;
      body.dataset.view = next;
      body.replaceChildren(...kids.filter((k): k is Node => !!k));
      bar.refresh();
    };

    /** The guide again, from the Help menu: there whatever the window is showing, linked or not. */
    async function showGuide(): Promise<void> {
      await shell.dialogs.ask<true>({
        title: 'Remote connection to your home PC',
        text: 'This is a remote connection to a PC at home that runs TOMLIN, to use the models loaded on it from wherever this desktop is opened.',
        body: connectGuide(encrypted()),
        buttons: [{ label: 'Close', value: true, primary: true }],
        cancel: true,
      });
    }

    // ---- Not linked: Connect, then the code ----
    function showConnect(): void {
      const go = h('button', { type: 'button', class: 'btn primary', 'data-act': 'connect' }, 'Connect');
      on(go, 'click', () => void connect(), app.signal);
      show('connect', h('div', { class: 'pad tomlin-page' },
        h('h2', { class: 'tomlin-h' }, 'Remote connection to your home PC'),
        h('p', { 'data-what': '1' }, 'This is a remote connection to a PC at home that runs TOMLIN, to use the models loaded on it from wherever this desktop is opened.'),
        h('div', { class: 'row-buttons' }, go),
        connectGuide(encrypted())));
      go.focus();
    }

    /**
     * Connect, and "New code": this desktop's code and address to type at the home PC, and a box for the home PC's own
     * code. Nothing is sent until the home PC's code is typed: only then can the two codes be joined.
     */
    async function connect(): Promise<void> {
      if (busy || (view !== 'connect' && view !== 'code')) return;
      busy = true;
      bar.refresh();
      say('');
      pairing?.abort();
      const me = shell.account!.user();
      const name = `${me.display || me.name} at ${location.host}`;
      // Where this desktop is opened: what the person types into TOMLIN at home.
      const address = new URL('.', location.href).href.replace(/[?#].*$/, '');
      let started: { shown: string; expires: number };
      try {
        try {
          started = await link.newWebCode();
        } catch (e) {
          // A link the server still lists whose keys are not seen here: removed only if the person says so.
          if (!(e instanceof HomeSaid && e.code === 'listed')) throw e;
          const yes = await shell.dialogs.ask<boolean>({
            title: 'Remove the link the server still has?',
            text: e.message,
            buttons: [{ label: 'Remove it and connect', value: true, danger: true }, { label: 'Keep it', value: false, primary: true }],
            cancel: false,
          });
          if (!yes) {
            say('Nothing was changed. If your files could not be read just now, close this window and open it again.');
            return;
          }
          started = await link.newWebCode({ replace: true });
        }
      } catch (e) {
        say(wordsOf(e), true);
        return;
      } finally {
        busy = false;
        bar.refresh();
      }
      // The window was closed while Connect was at work: nothing is shown, and the code is dead at once.
      if (app.signal.aborted) {
        void link.cancelPairing();
        return;
      }
      // This code's life: New code, Cancel, linking or the window closing ends it.
      const round = new AbortController();
      pairing = round;
      const left = h('span', { class: 'tomlin-left' }, leftWords(started.expires - Date.now()));
      const tick = setInterval(() => (left.textContent = leftWords(started.expires - Date.now())), 1000);
      round.signal.addEventListener('abort', () => clearInterval(tick), { once: true });
      const homeCode = h('input', { type: 'text', class: 'field tomlin-homecode', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 40, placeholder: 'XXXX-XXXX-XXXX-XXXX', 'aria-label': 'The home PC\'s code', 'data-homecode': '1' });
      const go = h('button', { type: 'submit', class: 'btn primary', 'data-act': 'link' }, 'Link');
      const fresh = h('button', { type: 'button', class: 'btn', 'data-act': 'newcode' }, 'New code');
      const cancel = h('button', { type: 'button', class: 'btn', 'data-act': 'cancel' }, 'Cancel');
      const form = h('form', { class: 'tomlin-pinrow' }, homeCode, go);
      const state = h('p', { class: 'tomlin-tries', role: 'status', 'data-linking': '1' });
      /** The wait on the home code typed last; one typed after it takes its place. */
      let wait: AbortController | null = null;
      let waitingFor = '';
      async function linkNow(): Promise<void> {
        const typed = homeCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (round.signal.aborted || (wait && typed === waitingFor)) return;
        wait?.abort();
        const mine = (wait = new AbortController());
        waitingFor = typed;
        round.signal.addEventListener('abort', () => mine.abort(), { once: true });
        state.classList.remove('bad');
        state.textContent = 'Working out the link...';
        try {
          await link.startPairing(name, homeCode.value);
          if (mine.signal.aborted) return;
          state.textContent = 'Waiting for the home PC. Type this desktop\'s address and code there now, if you have not yet.';
          const done = await link.awaitPairing(mine.signal);
          round.abort();
          // Linked and kept. From here nothing may end quietly (the round has ended, so its catch below would): a list
          // that cannot be checked just now only leaves the details from the linking itself, and whatever else goes
          // wrong is said on the next page.
          try {
            const loaded = await link.load().catch(() => ({ home: null }));
            home = loaded.home ?? { name: done.name, id: done.id, made: '', lastSeen: null, version: '' };
            await enter(`Linked to ${done.name}.`);
          } catch (e) {
            if (app.signal.aborted) return;
            await start(`Linked to ${done.name}, but the window could not move on: ${wordsOf(e)}`);
          }
          return;
        } catch (e) {
          if (isAbort(e) || mine.signal.aborted || app.signal.aborted) return;
          if (wait === mine) wait = null;
          // A home code that is not one: typed again, with this desktop's code still good.
          if (e instanceof HomeSaid && link.hasCode) {
            state.classList.add('bad');
            state.textContent = e.message;
            return;
          }
          // Refused, or run out: both codes are spent.
          round.abort();
          await link.cancelPairing();
          showConnect();
          say(wordsOf(e), true);
        }
      }
      on(form, 'submit', (event: SubmitEvent) => {
        event.preventDefault();
        void linkNow();
      }, app.signal);
      on(fresh, 'click', () => void connect(), app.signal);
      on(cancel, 'click', () => {
        round.abort();
        void link.cancelPairing();
        showConnect();
        say('Cancelled. The codes can no longer be used.');
      }, app.signal);
      show('code', h('div', { class: 'pad tomlin-page' },
        h('h2', { class: 'tomlin-h' }, 'Link with two codes'),
        h('p', {}, 'At the home PC, open TOMLIN and go to Settings, Allow remote connections, TOMLIN OS. Type this address and this code there:'),
        h('p', { class: 'tomlin-address', 'data-address': '1' }, address),
        h('p', { class: 'tomlin-code', 'data-code': '1', 'aria-label': `This desktop's code is ${started.shown.split('').join(' ')}` }, started.shown),
        h('p', {}, 'That page shows a code of its own. Type the home PC\'s code here:'),
        form, state,
        h('p', { class: 'hint' }, 'Each code works once, and this one for ', left, ' more. The codes are never sent anywhere, and are forgotten when this window closes. It does not matter which is typed first.'),
        h('div', { class: 'row-buttons' }, fresh, cancel)));
      homeCode.focus();
    }

    // ---- Linked: what the home PC wants typed, every time ----
    /** What the home PC asked for last (its owner's choice, which can change there at any time). */
    let guard: Guard = 'password';
    /** Which opening is the newest: an older one that answers late changes nothing on screen. */
    let turn = 0;
    /** When the home PC was last heard from; nothing when it has not been yet (just linked: it is about to be asked). */
    const homeLine = () => (home?.lastSeen ? `This home PC ${agoWords(home.lastSeen)}${home.version ? ` (TOMLIN ${home.version})` : ''}.` : '');

    /**
     * Opening the app: asks the home PC who it is and what it wants typed ("hello"), then shows that box, or opens at
     * once when it wants nothing. `auto` false (Lock was pressed): even then a button is shown, not an open door.
     */
    async function enter(message = '', bad = false, auto = true): Promise<void> {
      const mine = ++turn;
      status = null;
      show('pin', h('div', { class: 'pad tomlin-page' },
        h('h2', { class: 'tomlin-h' }, home ? home.name : 'Home PC'),
        h('p', { class: 'hint' }, homeLine()),
        h('p', { class: 'tomlin-tries', role: 'status', 'data-tries': '1' }, 'Asking the home PC...')));
      try {
        const hi = await link.hello(app.signal);
        if (mine !== turn) return;
        guard = hi.guard;
        // It answered just now: that is when it was last seen, whatever the server's list said a moment ago.
        if (home) home = { ...home, name: hi.name, version: hi.version || home.version, lastSeen: new Date().toISOString() };
        if (guard === 'none' && auto) {
          await link.unlock();
          if (mine !== turn) return;
          await openHome();
          if (message) say(message, bad);
          return;
        }
        showGuard(message, bad);
      } catch (e) {
        if (mine !== turn || app.signal.aborted || isAbort(e)) return;
        if (e instanceof HomeSaid && e.code === 'removed') return void (await start(e.message));
        if (e instanceof HomeSaid && e.code === 'paused') return showGuard(e.message, true, true);
        const again = h('button', { type: 'button', class: 'btn primary', 'data-act': 'again' }, 'Try again');
        on(again, 'click', () => void enter(), app.signal);
        show('pin', h('div', { class: 'pad tomlin-page' },
          h('h2', { class: 'tomlin-h' }, home ? home.name : 'Home PC'),
          h('p', { class: 'hint' }, homeLine()),
          h('p', { class: 'tomlin-tries bad', role: 'alert', 'data-tries': '1' }, wordsOf(e)),
          h('div', { class: 'row-buttons' }, again)));
        again.focus();
      }
    }

    /** The box the home PC asked for: a number pad for a PIN, a text box for a password, only a button for neither. */
    function showGuard(message = '', bad = false, paused = false): void {
      const mine = ++turn;
      status = null;
      const what = guard === 'pin' ? 'PIN' : 'password';
      const [least, most] = guard === 'pin' ? [6, 12] : [8, 64];
      const box = guard === 'none' ? null : h('input', {
        type: 'password', class: 'field tomlin-pin', autocomplete: 'off', maxlength: most, 'aria-label': guard === 'pin' ? 'PIN' : 'Password', 'data-pin': '1', 'data-guard': guard,
        ...(guard === 'pin' ? { inputmode: 'numeric', pattern: '[0-9]*' } : {}),
      });
      const go = h('button', { type: 'submit', class: 'btn primary', 'data-act': 'unlock' }, 'Open');
      const form = h('form', { class: 'tomlin-pinrow' }, box, go);
      const tries = h('p', { class: `tomlin-tries${bad ? ' bad' : ''}`, role: 'alert', 'data-tries': '1' }, message);
      const ready = () => {
        if (box) go.disabled = box.value.length < least || box.value.length > most;
      };
      // The number pad: the digits, and one key that takes the last digit away. The keyboard works as well.
      let pad: HTMLElement | null = null;
      if (box && guard === 'pin') {
        on(box, 'input', () => {
          const digits = box.value.replace(/\D/g, '').slice(0, most);
          if (digits !== box.value) box.value = digits;
        }, app.signal);
        pad = h('div', { class: 'tomlin-pad', role: 'group', 'aria-label': 'Number pad' },
          ...['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0'].map(k => {
            const key = h('button', { type: 'button', class: 'btn tomlin-key', 'data-key': k, 'aria-label': k === 'back' ? 'Delete the last digit' : k }, k === 'back' ? '⌫' : k);
            on(key, 'click', () => {
              box.value = k === 'back' ? box.value.slice(0, -1) : (box.value + k).slice(0, most);
              ready();
            }, app.signal);
            return key;
          }));
      }
      if (box) on(box, 'input', ready, app.signal);
      ready();
      on(form, 'submit', (event: SubmitEvent) => {
        event.preventDefault();
        void unlock();
      }, app.signal);
      async function unlock(): Promise<void> {
        if (busy || go.disabled) return;
        busy = true;
        go.disabled = true;
        if (box) box.disabled = true;
        for (const key of pad?.querySelectorAll('button') ?? []) key.disabled = true;
        tries.classList.remove('bad');
        tries.textContent = 'Asking the home PC...';
        bar.refresh();
        try {
          await link.unlock(box ? box.value : undefined);
          busy = false;
          if (mine === turn) await openHome();
        } catch (e) {
          busy = false;
          if (app.signal.aborted || mine !== turn) return;
          if (e instanceof HomeSaid && e.code === 'removed') return void (await start(e.message));
          // 'pin': the box again, with how many tries are left. 'paused': only the home PC can allow it again.
          showGuard(wordsOf(e), true, e instanceof HomeSaid && e.code === 'paused');
        }
      }
      const ask = paused
        ? h('p', { 'data-paused': '1' }, 'Remote use is paused. At the home PC, open TOMLIN, Settings, Allow remote connections, and allow it again there. Then come back here.')
        : guard === 'none'
          ? h('p', {}, 'This home PC asks for nothing to open it: that was chosen there.')
          : h('p', {}, `Type the ${what} chosen at the home PC (${guard === 'pin' ? '6 to 12 digits' : '8 to 64 characters'}). It is checked there, and is asked for each time this window opens.`);
      show('pin', h('div', { class: 'pad tomlin-page' },
        h('h2', { class: 'tomlin-h' }, home ? home.name : 'Home PC'),
        h('p', { class: 'hint' }, homeLine()),
        ask, form, pad, tries));
      (box ?? go).focus();
    }

    function lockNow(message: string): void {
      // A chat still being answered is stopped at the home PC too, not only waited for no more here.
      const chat = answering?.id;
      answering?.stop.abort();
      link.lock(chat);
      if (link.linked && view !== 'loading' && view !== 'connect' && view !== 'code') void enter(message, false, false);
    }

    // ---- Open: the home PC and the chat ----
    const log = h('ol', { class: 'tomlin-log', 'aria-label': 'Chat', 'aria-live': 'polite' });
    const facts = h('p', { class: 'tomlin-facts', 'data-facts': '1' });
    const models = h('select', { class: 'field tomlin-model', 'aria-label': 'Model' });
    const text = h('textarea', { class: 'field tomlin-text', rows: 3, 'aria-label': 'Message', placeholder: 'Message the model on your home PC' });
    const send = h('button', { type: 'button', class: 'btn primary', 'data-act': 'send' }, 'Send');
    const stopBtn = h('button', { type: 'button', class: 'btn', 'data-act': 'stop' }, 'Stop');
    on(send, 'click', () => void sendTurn(), app.signal);
    on(stopBtn, 'click', () => void stopAnswer(), app.signal);
    on(text, 'keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void sendTurn();
      }
    }, app.signal);

    function drawStatus(): void {
      if (!status) return;
      const chat = status.models.filter(m => m.kind === 'chat');
      facts.textContent = `${status.name}, TOMLIN ${status.version || '?'}. ${status.locked ? 'TOMLIN is locked there: open it at the home PC with its PIN before chatting.' : chat.length ? `${chat.length === 1 ? 'One model is' : `${chat.length} models are`} loaded.` : 'No model is loaded there: connect one in TOMLIN at the home PC first. Nothing loads by itself.'}`;
      facts.classList.toggle('bad', status.locked || !chat.length);
      const chosen = models.value;
      models.replaceChildren(...(chat.length ? chat.map(m => h('option', { value: m.id }, m.id)) : [h('option', { value: '' }, 'No model loaded')]));
      if (chat.some(m => m.id === chosen)) models.value = chosen;
      models.disabled = !chat.length;
    }

    function bubble(role: 'user' | 'assistant' | 'problem', words: string): HTMLElement {
      const said = h('div', { class: 'tomlin-said' }, words);
      const li = h('li', { class: `tomlin-turn ${role}`, 'data-role': role }, h('div', { class: 'tomlin-who' }, role === 'user' ? 'You' : role === 'assistant' ? 'Home PC' : 'Not answered'), said);
      log.append(li);
      log.scrollTop = log.scrollHeight;
      return said;
    }

    function setAnswering(now: typeof answering): void {
      answering = now;
      send.disabled = !!now;
      stopBtn.disabled = !now;
      bar.refresh();
    }

    function newChat(): void {
      if (answering) return;
      turns = [];
      log.replaceChildren();
      text.focus();
    }

    /** A refusal that means the window has to go back a step: opened again, or the link is gone. True when it did. */
    async function steppedBack(e: unknown): Promise<boolean> {
      if (!(e instanceof HomeSaid)) return false;
      if (e.code === 'pin') {
        // The home PC has shut the session (15 minutes with nothing asked, a restart, a changed choice there): the
        // app is opened again from the start, since what it asks for may have changed too.
        await enter('The home PC asked to be opened again (it does after 15 minutes with nothing asked, or when it restarts).');
        return true;
      }
      if (e.code === 'paused') {
        showGuard(e.message, true, true);
        return true;
      }
      if (e.code === 'removed') {
        await start(e.message);
        return true;
      }
      return false;
    }

    async function refresh(): Promise<void> {
      if (busy || view !== 'open') return;
      busy = true;
      bar.refresh();
      try {
        status = await link.status(app.signal);
        drawStatus();
        say('');
      } catch (e) {
        if (!isAbort(e) && !(await steppedBack(e))) say(wordsOf(e), true);
      } finally {
        busy = false;
        bar.refresh();
      }
    }

    /** The home PC is open. The chat on screen is kept: it may have to be opened again after 15 idle minutes, mid-chat. */
    async function openHome(): Promise<void> {
      facts.textContent = 'Asking the home PC what is loaded...';
      facts.classList.remove('bad');
      models.replaceChildren(h('option', { value: '' }, 'Asking...'));
      models.disabled = true;
      show('open', h('div', { class: 'tomlin-open' },
        h('div', { class: 'tomlin-top' }, facts, h('label', { class: 'tomlin-pick' }, 'Model ', models)),
        log,
        h('div', { class: 'tomlin-compose' }, text, h('div', { class: 'tomlin-sendrow' }, send, stopBtn))));
      setAnswering(null);
      say('');
      text.focus();
      await refresh();
    }

    async function sendTurn(): Promise<void> {
      const words = text.value.trim();
      if (!words || answering || view !== 'open') return;
      text.value = '';
      say('');
      turns.push({ role: 'user', content: words });
      const asked = bubble('user', words).parentElement!;
      const said = bubble('assistant', '');
      said.classList.add('waiting');
      const mine = { id: null as string | null, stop: new AbortController() };
      setAnswering(mine);
      let answer = '';
      // Each piece is added to the text already shown, never the whole answer written again.
      const shown = document.createTextNode('');
      said.append(shown);
      try {
        const end = await link.chat(turns, models.value || null, piece => {
          answer += piece;
          said.classList.remove('waiting');
          shown.appendData(piece);
          log.scrollTop = log.scrollHeight;
        }, { onId: id => (mine.id = id), signal: mine.stop.signal });
        said.classList.remove('waiting');
        if (end.cut) said.parentElement!.append(h('div', { class: 'hint', 'data-cut': '1' }, 'Cut off here: the answer was longer than this window takes, so the home PC was asked to stop.'));
        else if (end.stopped) said.parentElement!.append(h('div', { class: 'hint' }, 'Stopped.'));
        if (answer) turns.push({ role: 'assistant', content: answer });
        else if (!end.stopped) said.textContent = '(The model answered with nothing.)';
      } catch (e) {
        said.classList.remove('waiting');
        if (answer) turns.push({ role: 'assistant', content: answer });
        else {
          // Nothing came back: the message is not part of the chat the model sees next time.
          said.parentElement!.remove();
          turns.pop();
        }
        if (app.signal.aborted) return;
        if (e instanceof HomeSaid && e.code === 'toolong') {
          // Not sent: the message goes back in the box, to be cut down.
          asked.remove();
          if (!text.value) text.value = words;
          say(e.message, true);
        } else if (isAbort(e)) bubble('problem', 'Stopped waiting for the answer.');
        else if (await steppedBack(e)) {
          // The home PC is opened again first: the message waits in the box to be sent again.
          if (!answer) {
            asked.remove();
            text.value = words;
          }
        } else bubble('problem', wordsOf(e));
      } finally {
        if (answering === mine) setAnswering(null);
      }
      if (view === 'open') text.focus();
    }

    async function stopAnswer(): Promise<void> {
      const mine = answering;
      if (!mine) return;
      stopBtn.disabled = true;
      // Not sent yet, or the home PC cannot be asked: stop waiting here.
      if (!mine.id) return mine.stop.abort();
      say('Asking the home PC to stop...');
      try {
        // The home PC ends the answer; its last part ("stopped") then ends the wait in sendTurn.
        if (!(await link.stopChat(mine.id)) && answering === mine) mine.stop.abort();
      } catch {
        if (answering === mine) mine.stop.abort();
      }
      if (note.textContent === 'Asking the home PC to stop...') say('');
    }

    async function removeLink(): Promise<void> {
      if (busy || !link.linked) return;
      const yes = await shell.dialogs.ask<boolean>({
        title: 'Remove this link?',
        text: `${home ? home.name : 'The home PC'} can no longer be reached from this desktop, on any device, and its keys are deleted here. The home PC is told the next time it asks. To use it again, connect with a new code.`,
        buttons: [{ label: 'Remove link', value: true, danger: true }, { label: 'Keep it', value: false, primary: true }],
        cancel: false,
      });
      if (!yes) return;
      busy = true;
      const chat = answering?.id;
      answering?.stop.abort();
      link.lock(chat);
      try {
        await link.remove();
        home = null;
        turns = [];
        log.replaceChildren();
        showConnect();
        say('The link was removed, and its keys deleted from this desktop.');
      } catch (e) {
        say(wordsOf(e), true);
      } finally {
        busy = false;
        bar.refresh();
      }
    }

    // ---- Starting ----
    async function start(message = ''): Promise<void> {
      turns = [];
      log.replaceChildren();
      show('loading', h('p', { class: 'pad' }, 'Looking for your home PC...'));
      try {
        const loaded = await link.load();
        home = loaded.home;
        say(message || loaded.note, !!(message || loaded.note));
        if (home) await enter();
        else showConnect();
      } catch (e) {
        if (app.signal.aborted) return;
        const again = h('button', { type: 'button', class: 'btn' }, 'Try again');
        on(again, 'click', () => void start(), app.signal);
        show('loading', h('div', { class: 'pad' }, h('p', {}, wordsOf(e)), h('div', { class: 'row-buttons' }, again)));
      }
    }

    // The window closing ends everything it held: a code is dead, the opened session is shut at the home PC.
    app.signal.addEventListener('abort', () => {
      pairing?.abort();
      void link.cancelPairing();
      const chat = answering?.id;
      answering?.stop.abort();
      link.lock(chat);
    });
    // The screen locking is the app closing, as far as the home PC goes: the PIN is asked for again afterwards.
    // Only a real lock: a screensaver that does not ask for the PIN, or its Preview, leaves the home PC open. Read a
    // moment later, once the screensaver is drawn and knows whether it locks.
    const unsubscribe = shell.lockChanged.on(locked => {
      if (!locked) return;
      queueMicrotask(() => {
        if (app.signal.aborted || !shell.lock.locks) return;
        // Digits typed and not sent are not left in the box behind the lock screen.
        for (const box of body.querySelectorAll<HTMLInputElement>('input[data-pin]')) box.value = '';
        if (view === 'open') lockNow('The screen was locked.');
      });
    });
    app.signal.addEventListener('abort', unsubscribe);

    // Every time the window opens with the person's files not encrypted: said plainly, with encrypting one click away.
    if (!encrypted()) {
      const choice = await shell.dialogs.ask<'encrypt' | 'continue' | 'close'>({
        title: 'Your files are not encrypted',
        text: ENCRYPT_FIRST,
        buttons: [{ label: 'Encrypt my files now', value: 'encrypt', primary: true }, { label: 'Continue without encryption', value: 'continue', danger: true }],
        // Escape closes the window and changes nothing.
        cancel: 'close',
      });
      if (app.signal.aborted) return;
      if (choice !== 'continue') {
        if (choice === 'encrypt') void shell.openApp('account', 'encrypt');
        app.close();
        return;
      }
    }

    await start();
  },
};
