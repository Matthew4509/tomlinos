// Code review T-shell-1: one failed read of the background picture (the server out of reach for a moment) saved the
// plain colour over the person's chosen picture, for good, at the next change of any setting. The colour is now only
// shown for the moment; it is saved as the choice only when the picture is really not there any more.
// Run: node --test test/review-shell-wallpaper.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError, type StoreOp } from '../src/store/store.ts';
import { DEFAULT_COLOUR, Session, SESSION_PATH } from '../src/shell/session.ts';
import { DesktopShell } from '../src/shell/shell.ts';

(globalThis as { window?: unknown }).window ??= globalThis;

const PICTURE = '/Pictures/Harbour.png';

/** A desktop with no page behind it: only what the wallpaper uses. `down` makes every read fail as an unreachable server. */
async function bareDesktop(withPicture: boolean) {
  const store = new MemoryStore();
  const line = { down: false };
  const fs = new FileSystem({
    label: 'test',
    get: async (key: string) => {
      if (line.down) throw new StoreError("The desktop's server could not be reached. Check the connection, then try again.");
      return store.get(key);
    },
    commit: (ops: StoreOp[]) => store.commit(ops),
  } as never);
  await fs.ensureFolder('/Pictures');
  if (withPicture) await fs.writeFile(PICTURE, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText(SESSION_PATH, JSON.stringify({ v: 1, wallpaper: { kind: 'picture', path: PICTURE } }), { hidden: true });
  const session = new Session(fs);
  session.onSaveError = () => {};
  await session.load();
  assert.deepEqual(session.data.wallpaper, { kind: 'picture', path: PICTURE });

  const style: Record<string, string> = {};
  const toasts: string[] = [];
  const shell = Object.create(DesktopShell.prototype) as DesktopShell;
  Object.assign(shell as unknown as Record<string, unknown>, {
    fs,
    session,
    wallpaperEl: { style: { setProperty: (n: string, v: string) => void (style[n] = v), removeProperty: (n: string) => void delete style[n] } },
    wallpaperUrl: null,
    wallpaperGeneration: 0,
    toast: (text: string) => void toasts.push(text),
  });
  return { shell, session, fs, line, style, toasts };
}

const savedWallpaper = async (fs: FileSystem) => JSON.parse(await fs.readText(SESSION_PATH)).wallpaper;

test('T-shell-1: a picture that could not be read for a moment stays the saved choice after another setting changes', async () => {
  const { shell, session, fs, line, style, toasts } = await bareDesktop(true);
  line.down = true;
  await shell.applyWallpaper();
  line.down = false;
  // For now the plain colour shows and the person is told.
  assert.equal(style['background-color'], DEFAULT_COLOUR);
  assert.equal(toasts.length, 1);
  // The choice itself is not touched, so changing anything else (the theme) does not write the colour over it.
  assert.deepEqual(session.data.wallpaper, { kind: 'picture', path: PICTURE }, 'the failed read replaced the chosen picture in the settings');
  session.data.theme = 'dark';
  await session.flush();
  assert.deepEqual(await savedWallpaper(fs), { kind: 'picture', path: PICTURE }, 'the plain colour was saved over the chosen picture');
  // And once the server answers again, the picture comes back by itself.
  await shell.applyWallpaper();
  assert.equal(style['background-image']?.startsWith('url("blob:'), true, 'the picture did not come back');
});

test('T-shell-1: a picture that is really gone is replaced by the plain colour as the saved choice (as before)', async () => {
  const { shell, session, fs, style, toasts } = await bareDesktop(false);
  await shell.applyWallpaper();
  assert.equal(style['background-color'], DEFAULT_COLOUR);
  assert.equal(toasts.length, 1);
  assert.deepEqual(session.data.wallpaper, { kind: 'colour', value: DEFAULT_COLOUR });
  session.data.theme = 'dark';
  await session.flush();
  assert.deepEqual(await savedWallpaper(fs), { kind: 'colour', value: DEFAULT_COLOUR });
});

test('T-shell-1: a picture that can never be used (a folder now has its name) is replaced by the plain colour too', async () => {
  const { shell, session, fs, style } = await bareDesktop(false);
  await fs.ensureFolder(PICTURE);
  await shell.applyWallpaper();
  assert.equal(style['background-color'], DEFAULT_COLOUR);
  assert.deepEqual(session.data.wallpaper, { kind: 'colour', value: DEFAULT_COLOUR }, 'it would be tried, and the person told, at every start');
});
