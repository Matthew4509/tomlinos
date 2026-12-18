// Saving over a file someone has open: one check and one wording for every document app, which reach it through
// shell/docwindow.ts (that also keeps their saves one at a time); Photo Editor and the panel call it directly. An app remembers the
// id of the copy it opened (every save makes a new id, unlike a clock time, which can repeat). The save replaces only
// that copy; if another window or device saved the file meanwhile, the person is asked before their copy replaces the
// newer one.
import { FileChanged, FileGone, type Entry } from '../fs/fs.ts';
import { baseName } from '../fs/names.ts';
import type { Shell } from './types.ts';

/** Asks whether to replace a copy saved somewhere else; the RISC-V Studio passes its own DOS-style box. */
export type AskReplace = (name: string) => Promise<boolean>;

export function askReplace(shell: Shell): AskReplace {
  return name => shell.dialogs.confirm({
    title: 'Changed somewhere else',
    text: `“${name}” was changed after you opened it (in another window or on another device). Saving now replaces that newer version with yours.`,
    ok: 'Replace it',
    danger: true,
    cancel: 'Do not save',
  });
}

/** Asks whether to save a file again where it was, after it was deleted or moved somewhere else. */
export function askSaveAgain(shell: Shell): AskReplace {
  return name => shell.dialogs.confirm({
    title: 'Deleted or moved',
    text: `“${name}” was deleted or moved somewhere else. Save it here again?`,
    ok: 'Save it here',
    cancel: 'Do not save',
  });
}

/**
 * Writes `bytes` over `path`, replacing only the copy `openedId` names (empty: whatever is there). Null when the person
 * chose not to replace a newer copy, or not to save again a file deleted or moved meanwhile (nothing written). A copy
 * that changes again while they decide is asked about again.
 */
export async function saveOver(shell: Shell, path: string, bytes: Uint8Array, openedId: string, ask: AskReplace = askReplace(shell), askGone: AskReplace = askSaveAgain(shell)): Promise<Entry | null> {
  // Two quick saves of one window: the second started with the id the first was about to replace, so it would call the
  // window's own first save "changed somewhere else". It waits for the first and replaces what that one wrote.
  const running = inFlight(shell);
  const before = running.get(path);
  const mine = (async () => {
    let replacing = openedId;
    if (before) {
      const done = await before.result.catch(() => null);
      if (done && before.from === openedId) replacing = done.id;
    }
    return write(shell, path, bytes, replacing, ask, askGone);
  })();
  const slot = { from: openedId, result: mine };
  running.set(path, slot);
  try {
    return await mine;
  } finally {
    if (running.get(path) === slot) running.delete(path);
  }
}

/** The saves on their way, per desktop and path. */
const saving = new WeakMap<object, Map<string, { from: string; result: Promise<Entry | null> }>>();
function inFlight(shell: Shell): Map<string, { from: string; result: Promise<Entry | null> }> {
  let m = saving.get(shell);
  if (!m) saving.set(shell, (m = new Map()));
  return m;
}

async function write(shell: Shell, path: string, bytes: Uint8Array, openedId: string, ask: AskReplace, askGone: AskReplace): Promise<Entry | null> {
  let options: { replacing?: string; mustBeNew?: boolean } = openedId ? { replacing: openedId } : {};
  for (;;) {
    try {
      return await shell.fs.writeFile(path, bytes, options);
    } catch (error) {
      if (error instanceof FileGone) {
        if (!(await askGone(baseName(path)))) return null;
        // Written there new: a file that appears there while they decide is not written over.
        options = { mustBeNew: true };
        continue;
      }
      if (!(error instanceof FileChanged)) throw error;
      if (!(await ask(baseName(path)))) return null;
      options = { replacing: error.current };
    }
  }
}
