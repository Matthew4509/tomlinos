// Terminal: a Debian-style shell (bash colours: green user@host, blue folder) over the person's own files, plus the
// pretend training machine behind `ssh training`. The engine is in terminal/shell.ts; this file only draws it.
// Tab completes, Up/Down bring back earlier lines, Ctrl+C abandons a line or stops a running command (it copies when
// text is selected), Ctrl+L clears. A classic menu bar (File,
// Edit, Help) over the screen; F10 or Alt reaches it from the keyboard, and Escape gives the keyboard back to the line.
import { h, on } from '../core/dom.ts';
import { protectedReason } from '../shell/actions.ts';
import { classicBar } from '../shell/menubar.ts';
import { helpMenu } from './classic-menus.ts';
import type { AppDef } from '../shell/types.ts';
import { TerminalShell, type Line, type Machine } from './terminal/shell.ts';
import { makeTrainingMachine } from './terminal/training.ts';
import { APPS } from './catalog.ts';

const MAX_LINES = 3000;

const OS_RELEASE = `PRETTY_NAME="TOMLIN OS (Debian-style shell over your files)"
NAME="TOMLIN OS"
ID=tomlinos
ID_LIKE=debian
VERSION_CODENAME=trixie
`;

export const terminalApp: AppDef = {
  ...APPS.terminal,
  launch(app, arg) {
    const shell = app.shell;
    app.root.classList.add('terminal');
    const user = (shell.account?.user().name ?? 'you').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'you';

    const desktop: Machine = {
      fs: shell.fs,
      user,
      host: 'tomlinos',
      home: '/',
      pretend: false,
      virtual: { '/etc/os-release': OS_RELEASE, '/etc/hostname': 'tomlinos\n' },
      protectedReason,
      async trash(paths) {
        // Said as it happened: some may have been too big for the Recycle Bin, kept by the person, or refused.
        const { binned, gone, kept } = await shell.actions.deleteToBin(paths);
        const n = (k: number) => (k === 1 ? '1 item' : `${k} items`);
        const said: string[] = [];
        if (binned) said.push(`Moved ${n(binned)} to the Recycle Bin (restore from there, or Undo on the notice).`);
        if (gone) said.push(`Deleted ${n(gone)} for good (too big for the Recycle Bin).`);
        if (kept) said.push(`${n(kept)} not deleted.`);
        return said.join('\n');
      },
      open: path => shell.openPath(path),
      edit: path => shell.openApp('editor', path),
    };
    const term = new TerminalShell(desktop, makeTrainingMachine);

    const output = h('div', { class: 'term-out', role: 'log', 'aria-live': 'polite', 'aria-label': 'Terminal output' });
    const userHost = h('span', { class: 'term-user' });
    const colon = h('span', {}, ':');
    const where = h('span', { class: 'term-path' });
    const tail = h('span', {});
    const input = h('input', { type: 'text', class: 'term-in', 'aria-label': 'Command', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    // The prompt is one piece that wraps inside itself, and the input takes the rest of its row or a row of its own:
    // a deep folder used to push the screen sideways and leave a 40 px input.
    const promptLine = h('div', { class: 'term-line' }, h('span', { class: 'term-prompt' }, userHost, colon, where, tail), input);
    const screen = h('div', { class: 'term-screen', tabindex: -1 }, output, promptLine);

    const drawPrompt = () => {
      const p = term.prompt();
      userHost.textContent = p.userHost;
      colon.hidden = !p.userHost;
      where.textContent = p.path;
      tail.textContent = p.tail;
      input.type = term.secret ? 'password' : 'text';
      app.setTitle(term.machine.pretend ? 'Terminal - training (pretend)' : 'Terminal');
      screen.classList.toggle('pretend', term.machine.pretend);
    };
    // Only the last rows that fit the scrollback are drawn, added in one batch, and the oldest rows go in one step:
    // a cat of 30,000 lines used to add every row to the page and then take the extras off one at a time.
    const print = (lines: Line[]) => {
      // The clear command's control line: the screen is cleared there, and only what comes after it is shown.
      const cleared = lines.map(l => l.kind).lastIndexOf('clear');
      if (cleared >= 0) {
        output.replaceChildren();
        lines = lines.slice(cleared + 1);
      }
      const room = MAX_LINES - 1;
      const skipped = Math.max(0, lines.length - room);
      const batch = document.createDocumentFragment();
      if (skipped) batch.append(h('div', { class: 'term-row dim' }, `(${skipped} earlier lines not shown; the terminal keeps the last ${MAX_LINES})`));
      for (let i = skipped; i < lines.length; i++) {
        const l = lines[i];
        batch.append(h('div', { class: `term-row${l.kind ? ' ' + l.kind : ''}` }, l.text || ' '));
      }
      output.append(batch);
      const extra = output.childElementCount - MAX_LINES;
      if (extra > 0) {
        const old = document.createRange();
        old.setStartBefore(output.firstElementChild!);
        old.setEndBefore(output.children[extra]);
        old.deleteContents();
      }
      screen.scrollTop = screen.scrollHeight;
    };
    const echo = (text: string) => {
      const p = term.prompt();
      output.append(h('div', { class: 'term-row' },
        p.userHost ? h('span', { class: 'term-user' }, p.userHost) : null, p.userHost ? ':' : '',
        h('span', { class: 'term-path' }, p.path), p.tail, term.secret ? '' : text));
    };

    print([
      { text: 'TOMLIN OS terminal: a Debian-style shell over your own files.', kind: 'ok' },
      { text: 'Type help for the commands, or ssh training to practise on a pretend Debian server.', kind: 'dim' },
      { text: 'Tab completes a name and stays in the command line. F10 or Alt goes to the menu bar; Escape comes back here.', kind: 'dim' },
      { text: 'Ctrl+C stops a command that is still running (with text selected, it copies the text instead).', kind: 'dim' },
    ]);
    drawPrompt();

    let recall = -1;
    let draft = '';
    let busy = false;
    // While a command runs (a long grep -r) the line shows as busy but keeps the keyboard: what is typed meanwhile
    // waits in it for the next prompt, as in a real terminal, instead of going to the page and being lost.
    const setBusy = (on: boolean) => {
      busy = on;
      screen.classList.toggle('busy', on);
      if (on) input.setAttribute('aria-busy', 'true');
      else input.removeAttribute('aria-busy');
    };
    // The folder asked for (File > New Terminal window, Open Terminal here) may have been deleted or moved meanwhile:
    // it is checked, and the window starts in the home folder, saying so, when it is not there.
    const startIn = async (folder: string) => {
      setBusy(true);
      try {
        const entry = await shell.fs.stat(folder).catch(() => undefined);
        if (entry?.kind === 'folder') term.cwd = folder;
        else {
          const why = entry === undefined ? 'could not be checked just now' : entry ? 'is a file, not a folder' : 'is not there any more (deleted or moved)';
          print([{ text: `${folder} ${why}, so this window starts in your home folder (~).`, kind: 'err' }]);
        }
      } finally {
        setBusy(false);
        drawPrompt();
      }
    };
    const starting = arg ? startIn(arg) : Promise.resolve();
    /** Runs one line, as Enter does. */
    const submit = async (text: string) => {
      setBusy(true);
      // The line run from the keyboard leaves it; a command run from the menu leaves what is typed in it.
      if (input.value === text) input.value = '';
      recall = -1;
      try {
        await starting;
        echo(text);
        print(await term.run(text));
      } catch (error) {
        print([{ text: error instanceof Error ? error.message : String(error), kind: 'err' }]);
      } finally {
        setBusy(false);
        drawPrompt();
        input.focus();
      }
    };
    // Pasting more than one line runs each whole line in turn, as a shell does; the part after the last line break
    // waits in the line for Enter. (A one-line input would otherwise join them into one command.) One line goes in
    // where the cursor is. Used by Ctrl+V (the paste listener) and Edit > Paste alike.
    const manyLines = (text: string) => /[\r\n]/.test(text);
    const pasteText = async (pasted: string): Promise<void> => {
      if (!manyLines(pasted)) {
        input.setRangeText(pasted, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end');
        return;
      }
      if (busy) return;
      const lines = (input.value.slice(0, input.selectionStart ?? input.value.length) + pasted + input.value.slice(input.selectionEnd ?? input.value.length)).split(/\r\n|\r|\n/);
      const rest = lines.pop() ?? '';
      input.value = '';
      for (const line of lines) await submit(line);
      input.value = rest;
    };
    on(input, 'paste', (event: ClipboardEvent) => {
      const pasted = event.clipboardData?.getData('text/plain') ?? '';
      if (!manyLines(pasted)) return; // the browser's own paste
      event.preventDefault();
      void pasteText(pasted);
    }, app.signal);
    on(input, 'keydown', async (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (busy) return;
        await submit(input.value);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (term.waiting || !term.history.length) return;
        event.preventDefault();
        if (recall === -1) draft = input.value;
        recall = event.key === 'ArrowUp' ? (recall === -1 ? term.history.length - 1 : Math.max(0, recall - 1)) : recall === -1 ? -1 : recall + 1;
        if (recall >= term.history.length) recall = -1;
        input.value = recall === -1 ? draft : term.history[recall];
      } else if (event.key === 'Tab') {
        event.preventDefault();
        if (term.waiting || busy) return;
        const { line, choices } = await term.complete(input.value).catch(() => ({ line: input.value, choices: [] as string[] }));
        input.value = line;
        if (choices.length > 1) {
          echo(line);
          print([{ text: choices.join('  ') }]);
        }
      } else if (event.ctrlKey && event.key.toLowerCase() === 'c' && input.selectionStart === input.selectionEnd) {
        // While a command runs, Ctrl+C stops it, and over selected output it copies (the window's own key handler,
        // below); the line typed ahead is left as it is.
        if (busy || selected()) return;
        event.preventDefault();
        echo(input.value + '^C');
        input.value = '';
        if (term.waiting) print(await term.run('\u0003'));
        drawPrompt();
      } else if (event.ctrlKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        output.replaceChildren();
      }
    }, app.signal);
    // ---- Menu bar: File, Edit, Help ----
    const selected = () => {
      const sel = window.getSelection();
      return sel && !sel.isCollapsed && screen.contains(sel.anchorNode) ? sel.toString() : input.selectionStart !== input.selectionEnd ? input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0) : '';
    };
    // Ctrl+C while a command runs, wherever the keyboard is in the window (the line, or the screen after selecting):
    // with text selected it copies, as everywhere else; with nothing selected it stops the command, as in bash. The
    // command stops before its next item and prints ^C.
    const stopCommand = () => {
      if (busy) term.stop();
    };
    on(app.root, 'keydown', (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.key.toLowerCase() !== 'c') return;
      const text = selected();
      if (text) {
        // The browser copies a selection where the keyboard is; output selected while the keyboard is in the line (an
        // empty caret there) would copy nothing, so it is copied here.
        if (document.activeElement === input && input.selectionStart === input.selectionEnd) {
          event.preventDefault();
          void navigator.clipboard.writeText(text).catch(() => {});
        }
        return;
      }
      if (!busy) return;
      event.preventDefault();
      stopCommand();
    }, app.signal);
    // Closing the window stops what it was running, so a cp -r or a long grep does not go on unseen.
    app.signal.addEventListener('abort', () => term.stop(), { once: true });
    const paste = async () => {
      let text = '';
      try {
        text = await navigator.clipboard.readText();
      } catch {
        print([{ text: 'The browser did not let the Terminal read the clipboard. Press Ctrl+V in the command line instead.', kind: 'err' }]);
        return;
      }
      input.focus();
      await pasteText(text);
    };
    const bar = classicBar({
      menus: [
        { label: 'File', items: [
          { label: 'New Terminal window', icon: 'new', action: () => void shell.openApp('terminal', term.machine.pretend ? undefined : term.cwd) },
          { separator: true },
          { label: 'Close', icon: 'close', action: () => app.close() },
        ] },
        { label: 'Edit', items: [
          { label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', enabled: () => !!selected(), action: () => void navigator.clipboard.writeText(selected()).catch(() => {}) },
          { label: 'Paste', icon: 'paste', shortcut: 'Ctrl+V', enabled: () => !busy, action: () => void paste() },
          { separator: true },
          { label: 'Stop the running command', icon: 'stop', shortcut: 'Ctrl+C', enabled: () => busy, action: stopCommand },
          { label: 'Clear screen', icon: 'eraser', shortcut: 'Ctrl+L', action: () => output.replaceChildren() },
        ] },
        helpMenu(shell, [
          { label: 'Terminal commands', icon: 'help', enabled: () => !busy, action: () => void submit('help') },
        ], app),
      ],
    }, { layer: shell.menus, signal: app.signal, scope: app.root, doc: () => input, label: 'Terminal menu bar' });
    app.root.append(bar.el, screen);

    on(screen, 'mouseup', () => {
      // Clicking the screen puts the cursor back in the line, unless the person is selecting text to copy.
      if (!window.getSelection()?.toString()) input.focus();
    }, app.signal);
    input.focus();
  },
};
