// Player: music and video with the browser's own controls. The file is read into memory and handed over as a
// temporary address; the media type comes from our table by file extension.
import { h } from '../core/dom.ts';
import { formatSize, plural } from '../core/format.ts';
import { baseName, joinPath, parentPath, splitExtension } from '../fs/names.ts';
import { extensionOf, fileTypeOf } from '../shell/filetypes.ts';
import { icon } from '../shell/icons.ts';
import type { FileTypeChoice } from '../shell/filepicker.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import { blobUrl, mediaTypeOf } from '../core/media.ts';
import { APPS } from './catalog.ts';
import { openableViewer } from './viewer.ts';

const MAX_MEDIA_BYTES = 300 * 1024 * 1024;

export const playerApp: AppDef = {
  ...APPS.player,
  launch(app, arg) {
    app.root.classList.add('player');
    // The playlist playing in this window, if one is, for Previous and Next.
    const tracks: Tracks = { list: null, changed: () => {} };
    const has = () => !!tracks.list;
    return openableViewer(app, arg, {
      name: 'Player', openTitle: 'Open music or video', folder: '/Music', types: MEDIA_TYPES,
      load: (view, path) => {
        tracks.list = null;
        tracks.changed();
        return play(view, path, tracks);
      },
      // Shown only while a playlist plays.
      menus: [{ label: 'Play', shown: has, items: [
        { label: 'Previous', icon: 'back', shortcut: 'Ctrl+B', enabled: () => !!tracks.list?.canPrevious(), action: () => tracks.list?.previous() },
        { label: 'Next', icon: 'forward', shortcut: 'Ctrl+F', enabled: () => !!tracks.list?.canNext(), action: () => tracks.list?.next() },
      ] }],
      tools: [
        { id: 'previous', label: 'Previous', icon: 'back', shortcut: 'Ctrl+B', shown: has, enabled: () => !!tracks.list?.canPrevious(), action: () => tracks.list?.previous() },
        { id: 'next', label: 'Next', icon: 'forward', shortcut: 'Ctrl+F', shown: has, enabled: () => !!tracks.list?.canNext(), action: () => tracks.list?.next() },
      ],
      onBar: bar => (tracks.changed = () => bar.refresh()),
    });
  },
};

/** The window's playlist, while one plays, and what to tell when the item playing changes. */
interface Tracks {
  list: PlaylistRun | null;
  changed: () => void;
}

const VIDEO = ['mp4', 'webm', 'm4v', 'mov', 'ogv', 'mkv'];
const MUSIC = ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus', 'weba', 'mka'];
const PLAYLISTS = ['m3u', 'm3u8'];
const MEDIA_TYPES: FileTypeChoice[] = [
  { label: 'All media', ext: [...VIDEO, ...MUSIC, ...PLAYLISTS] },
  { label: 'Video', ext: VIDEO },
  { label: 'Music', ext: MUSIC },
  { label: 'Playlist', ext: PLAYLISTS },
];
const MAX_PLAYLIST_ITEMS = 2000;
const MAX_PLAYLIST_BYTES = 1024 * 1024;
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;
/**
 * The most subtitle lines (cues) the Player lets show at the same moment. The browser lays out every cue on screen at
 * each frame, so a few thousand at once hold the whole desktop still for seconds; a real film shows a handful.
 */
export const MAX_CUES_AT_ONCE = 300;

/** A cue time ("01:02:03.456", "02:03.4", or with a comma as SubRip writes it) in milliseconds. */
function cueTime(text: string): number {
  const [clock, fraction = ''] = text.split(/[.,]/);
  const seconds = clock.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return seconds * 1000 + Number(fraction.padEnd(3, '0').slice(0, 3));
}

/** The most cues of a WebVTT (or SubRip) text that show at the same moment, from their start and end times. */
export function cuesAtOnce(text: string): number {
  const marks: [number, number][] = [];
  const timing = /^[ \t]*((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[ \t]+-->[ \t]+((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)/gm;
  for (const m of text.matchAll(timing)) {
    const from = cueTime(m[1]);
    const to = cueTime(m[2]);
    if (to > from) marks.push([from, 1], [to, -1]);
  }
  // At the same time an ending cue goes first: one that ends as the next begins is not shown with it.
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let most = 0;
  for (const [, change] of marks) most = Math.max(most, (now += change));
  return most;
}

/** What a playlist names: the files, as full paths, and how many of its lines were left out, by why. */
export interface PlaylistLines {
  paths: string[];
  /** Web addresses (and file: addresses), which the Player cannot follow. */
  web: number;
  /** Windows paths ("C:\Music\song.mp3"), as Windows Media Player, Winamp and VLC save them, not found beside the playlist. */
  windows: number;
  /** Windows paths found beside the playlist by the end of their path (readPlaylist looks). */
  followed: number;
  /**
   * Each Windows path line: where it goes among `paths` (before paths[at]), and the places beside the playlist it may
   * be, longest end of its path first ("Album/a.mp3", then "a.mp3").
   */
  windowsAt: Array<{ at: number; tails: string[] }>;
  /** Paths that climb out above the top of the person's files. */
  climbing: number;
  /** Files named after the first MAX_PLAYLIST_ITEMS, which are not played. */
  more: number;
}

/**
 * The files a playlist names, as full paths, and the lines it leaves out. Comment lines are skipped. Lines may end in
 * CR LF, LF or a lone CR (as old Mac programs wrote them).
 */
export function playlistLines(text: string, folder: string): PlaylistLines {
  const out: PlaylistLines = { paths: [], web: 0, windows: 0, followed: 0, windowsAt: [], climbing: 0, more: 0 };
  const base = folder.split('/').filter(Boolean);
  const all = text.replace(/^\uFEFF/, '');
  // One line at a time, so a long playlist is not split past the items kept.
  const ends = /\r\n?|\n/g;
  for (let start = 0; start <= all.length;) {
    const end = ends.exec(all);
    const raw = all.slice(start, end ? end.index : all.length);
    start = end ? ends.lastIndex : all.length + 1;
    const line = raw.trim().replace(/\\/g, '/');
    if (!line || line.startsWith('#')) continue;
    if (out.paths.length + out.windowsAt.length >= MAX_PLAYLIST_ITEMS) {
      out.more++;
      continue;
    }
    if (/^[a-z]:\//i.test(line)) {
      // Looked for only inside the playlist's own folder: an end of the path with ".." in it is never tried.
      const names = line.slice(3).split('/').filter(part => part !== '' && part !== '.');
      const tails: string[] = [];
      for (let i = 0; i < names.length; i++) {
        const tail = names.slice(i);
        if (!tail.includes('..')) tails.push('/' + [...base, ...tail].join('/'));
      }
      out.windows++;
      out.windowsAt.push({ at: out.paths.length, tails });
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(line)) { out.web++; continue; }
    const parts: string[] = line.startsWith('/') ? [] : folder.split('/').filter(Boolean);
    let ok = true;
    for (const part of line.split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..') { if (!parts.pop()) { ok = false; break; } } else parts.push(part);
    }
    if (ok && parts.length) out.paths.push('/' + parts.join('/'));
    else if (!ok) out.climbing++;
  }
  return out;
}

/** The files a playlist names, as full paths. Web addresses, comment lines and paths that climb out of the top are skipped. */
export function playlistPaths(text: string, folder: string): string[] {
  return playlistLines(text, folder).paths;
}

/** The lines a playlist left out, in words for the person (null when none were), counting `other` lines that name files that are not music or video. */
export function leftOutWords(name: string, lines: PlaylistLines, other: number): string | null {
  const parts: string[] = [];
  const found = lines.followed ? `${plural(lines.followed, 'Windows path')} (such as C:\\Music\\song.mp3) ${lines.followed === 1 ? 'was' : 'were'} found beside the playlist, by the end of the path.` : null;
  if (lines.windows) parts.push(`${plural(lines.windows, 'is a Windows path', 'are Windows paths')} (such as C:\\Music\\song.mp3)`);
  if (lines.web) parts.push(plural(lines.web, 'is a web address', 'are web addresses'));
  if (lines.climbing) parts.push(`${plural(lines.climbing, 'points', 'point')} above the top of your files`);
  if (other) parts.push(`${plural(other, 'names a file', 'name files')} that ${other === 1 ? 'is' : 'are'} not music or video`);
  const words: string[] = [];
  if (parts.length) {
    const left = lines.windows + lines.web + lines.climbing + other;
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    words.push(`${plural(left, 'line')} of ${name} ${left === 1 ? 'was' : 'were'} left out: ${list}. The Player plays only music and video in your files.`);
  }
  if (found) words.push(found);
  if (lines.more) words.push(`Only the first ${MAX_PLAYLIST_ITEMS.toLocaleString('en-GB')} of the ${(MAX_PLAYLIST_ITEMS + lines.more).toLocaleString('en-GB')} files it names are played.`);
  return words.length ? words.join(' ') : null;
}

/**
 * A playlist or subtitle file as text: UTF-8, or, when its bytes are not UTF-8, the Windows code page (Western) that
 * older Windows programs save them in. A .m3u8 is UTF-8 by its name, so it is always read as UTF-8.
 */
export function listText(bytes: Uint8Array, utf8Only = false): string {
  if (utf8Only) return new TextDecoder().decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** The files a playlist names, or what to say instead when it is too big to read (it is not read then). */
export async function readPlaylist(fs: Pick<AppHandle['shell']['fs'], 'stat' | 'readFile'>, path: string): Promise<PlaylistLines | string> {
  const entry = await fs.stat(path);
  if (!entry || entry.kind !== 'file') return 'This playlist is not there any more.';
  if (entry.size > MAX_PLAYLIST_BYTES) return `This playlist is ${sizeOver(entry.size, MAX_PLAYLIST_BYTES)}. The Player opens playlists up to 1 MB.`;
  const lines = playlistLines(listText(await fs.readFile(path), extensionOf(path) === 'm3u8'), parentPath(path));
  if (!lines.windowsAt.length) return lines;
  // Windows paths: each is looked for beside the playlist, longest end of its path first, and put in its place.
  const paths: string[] = [];
  let from = 0;
  for (const { at, tails } of lines.windowsAt) {
    paths.push(...lines.paths.slice(from, at));
    from = at;
    for (const tail of tails) {
      // A look that fails is taken as "not here": the line stays left out, and said.
      const entry = await fs.stat(tail).catch(() => null);
      if (entry?.kind === 'file') {
        paths.push(tail);
        lines.followed++;
        lines.windows--;
        break;
      }
    }
  }
  paths.push(...lines.paths.slice(from));
  return { ...lines, paths };
}

/** SubRip (.srt) subtitles in the WebVTT form the browser shows: a header line and dots for the commas in times. */
export function srtToVtt(text: string): string {
  // The browser takes only two-digit hours and three-digit milliseconds: "0:00:01,50" is written "00:00:01.500".
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    .replace(/(?<![\d:])(\d{1,2}):(\d{2}:\d{2}),(\d{1,3})(?!\d)/g, (_, h: string, ms: string, f: string) => `${h.padStart(2, '0')}:${ms}.${f.padEnd(3, '0')}`);
  return body.startsWith('WEBVTT') ? body : 'WEBVTT\n\n' + body;
}

/** Subtitles the browser would show no line of, as words for the status bar ("it ..."), or null when it can read them. */
export function unreadableSubtitles(vtt: string): string | null {
  if (!/^\uFEFF?WEBVTT(?:[ \t\n\r]|$)/.test(vtt)) return 'it does not start with WEBVTT, so the browser cannot read it';
  // A cue time as the browser takes it: hours (two or more digits) if any, minutes, seconds and three-digit milliseconds.
  const time = '(?:\\d{2,}:)?\\d{2}:\\d{2}\\.\\d{3}';
  if (!new RegExp(`^[ \\t]*${time}[ \\t]+-->[ \\t]+${time}`, 'm').test(vtt)) return 'no line in it has times the browser can read';
  return null;
}

/**
 * A WAV file that holds no sound: RIFF/WAVE whose data part is missing or empty (a header and nothing else). Read from
 * its bytes, because Chrome reports such a file as endless, not as 0 seconds. Any other file: false.
 */
export function wavIsEmpty(b: Uint8Array): boolean {
  const text = (at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
  if (b.length < 12 || text(0) !== 'RIFF' || text(8) !== 'WAVE') return false;
  let at = 12;
  let n = 0;
  for (; n < 1000 && at + 8 <= b.length; n++) {
    const size = b[at + 4] + (b[at + 5] << 8) + (b[at + 6] << 16) + ((b[at + 7] << 24) >>> 0);
    // A data part counts by what is there: its stated size may be 0, or more than the file holds.
    if (text(at) === 'data') return size === 0 || at + 8 >= b.length;
    at += 8 + size + (size & 1);
  }
  // No data part at all (not a walk stopped by its cap, which says nothing).
  return n < 1000;
}

/** A size for words like "it is 5.0 MB, more than the 5.0 MB...": the exact bytes when the rounded sizes would read the same. */
function sizeOver(size: number, most: number): string {
  const shown = formatSize(size);
  return shown === formatSize(most) ? `${size.toLocaleString('en-GB')} bytes` : shown;
}

async function play(app: AppHandle, arg: string | undefined, tracks?: Tracks): Promise<void> {
  const message = (text: string) => app.root.replaceChildren(h('p', { class: 'app-message', role: 'alert' }, text));
  if (!arg) {
    app.setTitle(APPS.player.title);
    return message('Use File > Open to choose music or a video.');
  }
  if (PLAYLISTS.includes(extensionOf(arg))) return playList(app, arg, tracks);
  return playOne(app, arg);
}

async function playList(app: AppHandle, path: string, tracks?: Tracks): Promise<void> {
  // Once the window has moved on to another file (or closed), this playlist's words are not shown over it.
  const message = (text: string) => {
    if (!app.signal.aborted) app.root.replaceChildren(h('p', { class: 'app-message', role: 'alert' }, text));
  };
  let items: string[];
  let leftOut: string | null;
  try {
    const found = await readPlaylist(app.shell.fs, path);
    if (typeof found === 'string') return message(found);
    items = found.paths.filter(p => mediaTypeOf(p));
    leftOut = leftOutWords(baseName(path), found, found.paths.length - items.length);
  } catch (error) {
    if (app.signal.aborted) return;
    // The window says so first: the report waits for OK, and the window behind it should not still say "Loading".
    message('This playlist could not be opened.');
    await app.shell.report('Could not open the playlist', error);
    return;
  }
  if (app.signal.aborted) return;
  // What was left out is said, rather than lines vanishing without a word.
  if (!items.length) return message(leftOut ? `Nothing in ${baseName(path)} can be played. ${leftOut}` : 'This playlist names no music or video files in your files.');
  if (leftOut) app.shell.toast(leftOut);
  let track: AbortController | null = null;
  let skips = 0;
  const list = runPlaylist(items.length, (index, done) => {
    track?.abort();
    if (app.signal.aborted) return;
    // Previous and Next are greyed out at the ends (after this item is the one playing).
    queueMicrotask(() => tracks?.changed());
    track = new AbortController();
    const signal = AbortSignal.any([app.signal, track.signal]);
    void playOne(app, items[index], { signal, onEnded: done.ended, onFailed: done.failed, place: `${index + 1} of ${items.length} in ${baseName(path)}` });
  }, (index, why, last) => {
    // Each of the first few is named; after that one word for the rest, so a list of missing files is not a flood.
    if (++skips <= 3) app.shell.toast(`Skipped “${baseName(items[index])}” (${index + 1} of ${items.length})${last ? ', the last in the playlist' : ''}: ${why}`);
    else if (skips === 4) app.shell.toast(`More items in ${baseName(path)} cannot be played. They are skipped too.`);
    // Not one could be played: the window says so, not only the last item's own words.
    if (last && skips === items.length) message(`Nothing in ${baseName(path)} could be played: ${items.length === 1 ? 'the one file it names' : `none of the ${items.length.toLocaleString('en-GB')} files it names`} could be opened.`);
  });
  if (tracks && !app.signal.aborted) {
    tracks.list = list;
    tracks.changed();
  }
}

/** A playlist as it plays: Previous and Next, and where it is. */
export interface PlaylistRun {
  index(): number;
  canPrevious(): boolean;
  canNext(): boolean;
  previous(): void;
  next(): void;
}

/**
 * Plays items 0 to count-1 one after another: each plays when the one before ends. An item that cannot be played (not
 * there, too big, damaged) is skipped: `skipped` is told which and why, and the next one plays. A word from an item
 * that is no longer the one playing (a late error, a second "ended") changes nothing. Previous and Next play the item
 * before or after the one playing; at the first or the last they do nothing.
 */
export function runPlaylist(
  count: number,
  playItem: (index: number, done: { ended: () => void; failed: (why: string) => void }) => void,
  skipped: (index: number, why: string, last: boolean) => void,
): PlaylistRun {
  let current = -1;
  const start = (index: number): void => {
    current = index;
    if (index >= count) return;
    const mine = () => current === index;
    playItem(index, {
      ended: () => { if (mine()) start(index + 1); },
      failed: why => {
        if (!mine()) return;
        skipped(index, why, index === count - 1);
        start(index + 1);
      },
    });
  };
  start(0);
  // After the last item has ended, Previous plays the last one again.
  const canPrevious = () => current > 0;
  const canNext = () => current < count - 1;
  return {
    index: () => current,
    canPrevious,
    canNext,
    previous: () => { if (canPrevious()) start(Math.min(current, count) - 1); },
    next: () => { if (canNext()) start(current + 1); },
  };
}

interface TrackOptions { signal: AbortSignal; onEnded: () => void; onFailed: (why: string) => void; place: string }

async function playOne(app: AppHandle, arg: string, list?: TrackOptions): Promise<void> {
  const shell = app.shell;
  const signal = list?.signal ?? app.signal;
  // A file (or playlist track) the window has moved on from is not shown over the one that followed it.
  const shown = (text: string) => {
    if (!signal.aborted) app.root.replaceChildren(h('p', { class: 'app-message', role: 'alert' }, text));
  };
  // In a playlist an item that cannot be played is skipped (the playlist says so and plays the next one).
  const message = (text: string) => {
    shown(text);
    if (list && !signal.aborted) list.onFailed(text);
  };
  const name = baseName(arg);
  app.setTitle(name);
  const kind = fileTypeOf(name);
  const type = mediaTypeOf(name);
  if (!type) return message('This kind of file cannot be played.');
  app.setIcon(kind.icon);
  const loading = h('p', { class: 'app-message' }, 'Loading...');
  app.root.append(loading);
  // Cancel stops the read (closing the window or opening another file does too).
  const stop = new AbortController();
  signal.addEventListener('abort', () => stop.abort(), { once: true });
  try {
    const entry = await shell.fs.stat(arg);
    // A slow look-up the window has moved on from shows no loading bar over the next file.
    if (signal.aborted) return;
    if (!entry || entry.kind !== 'file') return message('That file is not there any more. It may have been moved or deleted.');
    if (entry.size > MAX_MEDIA_BYTES) return message(`This file is ${sizeOver(entry.size, MAX_MEDIA_BYTES)}. The player opens files up to ${formatSize(MAX_MEDIA_BYTES)}. You can download it from File Explorer.`);
    // The whole file is read before it can play (an encrypted file can only be read whole): its size says why a big one takes a while.
    const words = `Loading ${formatSize(entry.size)}...`;
    loading.textContent = words;
    const bar = h('progress', { class: 'player-progress', max: 1, 'aria-label': `Loading ${name}` });
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
    cancel.addEventListener('click', () => stop.abort(), { signal });
    // Escape stops the read as Cancel does, while it is being read.
    const reading = new AbortController();
    app.root.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      stop.abort();
    }, { signal: AbortSignal.any([signal, reading.signal]) });
    app.root.replaceChildren(h('div', { class: 'player-loading' }, loading, bar, cancel));
    let shownPct = -1;
    const progress = (got: number, total: number | null) => {
      if (!total) return bar.removeAttribute('value');
      const pct = Math.floor((got / total) * 100);
      if (pct === shownPct) return;
      shownPct = pct;
      bar.value = got / total;
      loading.textContent = `${words} ${pct}%`;
    };
    let bytes: Uint8Array;
    try {
      bytes = await shell.fs.readFile(arg, { progress, signal: stop.signal });
    } catch (error) {
      if (!stop.signal.aborted) throw error;
      bytes = new Uint8Array();
    } finally {
      reading.abort();
    }
    if (signal.aborted) return;
    // Stopped by Cancel: in a playlist too, nothing is skipped to (the person chose to stop).
    if (stop.signal.aborted) return shown(`${name} was not opened: loading it was cancelled.`);
    const url = blobUrl(bytes, type);
    signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
    const isVideo = type.startsWith('video/');
    const media = isVideo
      ? h('video', { class: 'player-media', controls: true, src: url, 'aria-label': name })
      : h('audio', { class: 'player-audio', controls: true, src: url, 'aria-label': name });
    // Opening another file takes this one off the page; a taken-off player would go on sounding.
    signal.addEventListener('abort', () => media.pause(), { once: true });
    const status = h('div', { class: 'statusbar', role: 'status' }, `${kind.label}, ${formatSize(entry.size)}`);
    // Locking the screen stops the sound too; it does not start again by itself.
    app.shell.lockChanged.on(locked => locked && media.pause(), signal);
    media.addEventListener('error', () => {
      const why = 'The browser cannot play this file. It may be damaged or in a format this browser does not know.';
      status.textContent = why;
      if (list && !signal.aborted) list.onFailed(why);
    }, { signal });
    if (isVideo) {
      const left = await addSubtitles(app, arg, media as HTMLVideoElement, signal);
      if (left) status.textContent += `. ${left}`;
    }
    if (signal.aborted) return;
    if (list) {
      status.textContent += `, ${list.place}`;
      media.addEventListener('ended', list.onEnded, { signal });
      (media as HTMLMediaElement).autoplay = true;
    }
    app.root.replaceChildren(isVideo ? media : h('div', { class: 'player-stage' }, icon('music', 96), h('div', { class: 'player-name' }, name), media), status);
    // What the browser found in the file, said before it plays. A video with no picture (sound only) is known once its
    // details are read, and is shown as music rather than as a black box. Nothing to play at all: a length of 0. Chrome
    // gives a WAV of only its header an endless length, as it does a short recorded .webm that plays well, so that WAV
    // is told by its own bytes (wavIsEmpty); any file whose length turns 0 when played is said then.
    let toldEmpty = false;
    const sayEmpty = () => {
      if (toldEmpty || signal.aborted) return;
      toldEmpty = true;
      status.textContent += isVideo ? '. This file has nothing in it to play.' : '. This file has no sound in it.';
    };
    const pictureOrNot = () => {
      if (signal.aborted) return;
      if (media.duration === 0) return sayEmpty();
      if (isVideo && (media as HTMLVideoElement).videoWidth === 0) {
        media.className = 'player-audio player-sound-only';
        app.root.replaceChildren(h('div', { class: 'player-stage' }, icon('music', 96), h('div', { class: 'player-name' }, name), media), status);
        status.textContent += '. No picture in this file.';
      }
    };
    media.addEventListener('durationchange', () => media.duration === 0 && sayEmpty(), { signal });
    if (wavIsEmpty(bytes)) sayEmpty();
    // (readyState 1 = the details are read.)
    if (media.readyState >= 1) pictureOrNot();
    else media.addEventListener('loadedmetadata', pictureOrNot, { once: true, signal });
  } catch (error) {
    // A late failure for a file the window has moved on from shows nothing over the one that followed it.
    if (signal.aborted) return;
    // The window says so first: the report waits for OK, and the window behind it should not still say "Loading".
    message('This file could not be opened.');
    await shell.report('Could not open the file', error);
  }
}

/**
 * Subtitles named like the video (film.mp4 with film.vtt or film.srt) in the same folder are shown with it. Subtitles
 * that are there but are too big or cannot be read are left off (the video still plays), and the answer says so for the
 * status bar; null when there is nothing to say.
 */
export async function addSubtitles(app: AppHandle, videoPath: string, video: HTMLVideoElement, signal: AbortSignal): Promise<string | null> {
  const stem = splitExtension(baseName(videoPath))[0];
  let left: string | null = null;
  for (const ext of ['vtt', 'srt']) {
    const name = `${stem}.${ext}`;
    const path = joinPath(parentPath(videoPath), name);
    try {
      const entry = await app.shell.fs.stat(path);
      if (!entry || entry.kind !== 'file') continue;
      if (entry.size > MAX_SUBTITLE_BYTES) {
        left ??= `Subtitles ${name} not shown: it is ${sizeOver(entry.size, MAX_SUBTITLE_BYTES)}, more than the ${formatSize(MAX_SUBTITLE_BYTES)} the player reads`;
        continue;
      }
      const text = listText(await app.shell.fs.readFile(path));
      if (signal.aborted) return null;
      const vtt = ext === 'srt' ? srtToVtt(text) : text;
      // Subtitles the browser would read no line of are said, not shown as a track that stays empty.
      const unread = unreadableSubtitles(vtt);
      if (unread) {
        left ??= `Subtitles ${name} not shown: ${unread}`;
        continue;
      }
      // So many lines at once would hold the whole desktop still while they show: the track is left off, and said.
      const crowd = cuesAtOnce(vtt);
      if (crowd > MAX_CUES_AT_ONCE) {
        left ??= `Subtitles ${name} not shown: ${crowd.toLocaleString('en-GB')} lines show at the same moment, more than the ${MAX_CUES_AT_ONCE} the player shows at once`;
        continue;
      }
      const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
      signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
      video.append(h('track', { kind: 'subtitles', label: 'Subtitles', src: url, default: true }));
      return null;
    } catch {
      left ??= `Subtitles ${name} not shown: the file could not be read`;
    }
  }
  return left;
}
