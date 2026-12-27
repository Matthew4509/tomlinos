// W25-P1-1: a playlist saved on a PC names its files by Windows path ("C:\Music\Album\a.mp3"). Such a line is now
// followed by the end of its path, beside the playlist only: "Album/a.mp3" in the playlist's own folder, then "a.mp3".
// Nothing outside the playlist's folder is tried, and the Player says how many were found that way.
// W25-P2-2: Previous and Next in a playlist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leftOutWords, readPlaylist, runPlaylist } from '../src/apps/player.ts';

/** A file system of these files only. */
const files = (paths: string[]) => {
  const asked: string[] = [];
  const text = new Map<string, string>();
  return {
    asked,
    put: (path: string, t: string) => text.set(path, t),
    fs: {
      stat: async (p: string) => {
        asked.push(p);
        return text.has(p) || paths.includes(p) ? { kind: 'file', size: (text.get(p) ?? '').length } : null;
      },
      readFile: async (p: string) => new TextEncoder().encode(text.get(p) ?? ''),
    },
  };
};

test('W25-P1-1: Windows paths are followed by the end of the path in the playlist\'s folder, longest end first, in their places', async () => {
  const f = files(['/Music/PC/Album/a.mp3', '/Music/PC/b.mp3', '/Music/PC/Album/b.mp3', '/Music/PC/c.mp3']);
  f.put('/Music/PC/list.m3u', 'D:\\Media\\Music\\Album\\a.mp3\r\nc.mp3\r\nD:\\Old\\b.mp3\r\nE:\\Gone\\missing.mp3\r\n');
  const found = await readPlaylist(f.fs as never, '/Music/PC/list.m3u');
  assert.ok(typeof found !== 'string');
  // b.mp3 is found beside the playlist (its own end), not the Album one: only the end the line names is used.
  assert.deepEqual(found.paths, ['/Music/PC/Album/a.mp3', '/Music/PC/c.mp3', '/Music/PC/b.mp3']);
  assert.equal(found.followed, 2);
  assert.equal(found.windows, 1, 'the one not found beside the playlist is still left out and counted');
  assert.ok(f.asked.every(p => p.startsWith('/Music/PC/')), 'nothing outside the playlist\'s folder was looked for: ' + f.asked.join(', '));
  const words = String(leftOutWords('list.m3u', found, 0));
  assert.match(words, /2 Windows paths .* were found beside the playlist/);
  assert.match(words, /1 line of list\.m3u was left out: 1 is a Windows path/);
});

test('W25-P1-1: a Windows path with ".." in it never climbs out of the playlist\'s folder', async () => {
  const f = files(['/Music/secret.mp3', '/Music/PC/secret.mp3']);
  f.put('/Music/PC/list.m3u', 'C:\\Music\\..\\..\\secret.mp3\n');
  const found = await readPlaylist(f.fs as never, '/Music/PC/list.m3u');
  assert.ok(typeof found !== 'string');
  assert.deepEqual(found.paths, ['/Music/PC/secret.mp3']);
  assert.ok(!f.asked.includes('/Music/secret.mp3'));
});

test('W25-P1-1: a playlist of Windows paths with none of its files beside it keeps today\'s words', async () => {
  const f = files([]);
  f.put('/Music/wmp.m3u', 'C:\\Music\\a.mp3\r\nD:\\b.mp3\r\n');
  const found = await readPlaylist(f.fs as never, '/Music/wmp.m3u');
  assert.ok(typeof found !== 'string');
  assert.deepEqual(found.paths, []);
  assert.equal(found.followed, 0);
  assert.match(String(leftOutWords('wmp.m3u', found, 0)), /^2 lines of wmp\.m3u were left out: 2 are Windows paths/);
});

test('W25-P2-2: Next and Previous move along the playlist; Previous at the first and Next at the last do nothing', () => {
  const played: number[] = [];
  const list = runPlaylist(5, index => played.push(index), () => {});
  assert.deepEqual(played, [0]);
  assert.equal(list.canPrevious(), false);
  assert.equal(list.canNext(), true);
  list.previous();
  assert.deepEqual(played, [0]);
  list.next();
  list.next();
  assert.deepEqual(played, [0, 1, 2]);
  assert.equal(list.index(), 2);
  list.previous();
  assert.deepEqual(played, [0, 1, 2, 1]);
  list.next(); list.next(); list.next();
  assert.equal(list.index(), 4);
  assert.equal(list.canNext(), false);
  list.next();
  assert.deepEqual(played, [0, 1, 2, 1, 2, 3, 4]);
  assert.equal(list.canPrevious(), true);
});

test('W25-P2-2: a late "ended" from the item moved away from changes nothing', () => {
  const ends: Array<() => void> = [];
  const played: number[] = [];
  const list = runPlaylist(3, (index, done) => { played.push(index); ends[index] = done.ended; }, () => {});
  list.next();
  ends[0]();
  assert.deepEqual(played, [0, 1]);
  ends[1]();
  assert.deepEqual(played, [0, 1, 2]);
});
