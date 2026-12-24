// What kind of thing a file is, from its extension, and which apps open it (first available wins). The names of
// apps that do not exist yet are here already: step 4 registers them and files start opening with no change here.
import { splitExtension } from '../fs/names.ts';
import type { AppId } from '../apps/catalog.ts';
import type { IconName } from './icons.ts';

export interface FileType {
  /** Words for people: free to reword (nothing below keys on them). */
  label: string;
  icon: IconName;
  apps: AppId[];
  /** Plain text inside, so the search can look inside it (search.ts). */
  searchText?: true;
  /** The label says nothing about the ending, so the file picker puts the ending in front ("PNG picture"). */
  generic?: true;
}

// The Reader is offered last for text: a book saved from it is a .txt in Documents > Books.
const TEXT: FileType = { label: 'Text document', icon: 'text', apps: ['editor', 'notepadpro', 'write', 'reader'], searchText: true, generic: true };
const EPUB: FileType = { label: 'EPUB book', icon: 'book', apps: ['reader'] };
const IMAGE: FileType = { label: 'Picture', icon: 'image', apps: ['photos', 'photoedit'], generic: true };
/** OpenRaster: a zip of layers (GIMP, Krita and MyPaint use it). Only Photo Editor reads it; Photos does not list it. */
const LAYERED: FileType = { label: 'Layered picture', icon: 'image', apps: ['photoedit'], generic: true };
const VIDEO: FileType = { label: 'Video', icon: 'video', apps: ['player'], generic: true };
const AUDIO: FileType = { label: 'Music', icon: 'music', apps: ['player'], generic: true };
/** A list of music or video files, one path a line: the Player plays them in turn. */
const PLAYLIST: FileType = { label: 'Playlist', icon: 'music', apps: ['player', 'editor', 'notepadpro'] };
/** Subtitles for a video: the Player shows the ones named like the video, next to it. They are plain text too. */
const SUBTITLES: FileType = { label: 'Subtitles', icon: 'text', apps: ['editor', 'notepadpro'] };
const SHEET: FileType = { label: 'Spreadsheet', icon: 'sheet', apps: ['sheet'], searchText: true, generic: true };
/** A zip of XML inside: not searched as text (search.ts reads only the text kinds). */
const EXCEL: FileType = { label: 'Excel workbook', icon: 'sheet', apps: ['sheet'] };
/** A Word document (a zip of XML inside, like an Excel workbook): opened in Write. */
const WORD: FileType = { label: 'Word document', icon: 'write', apps: ['write'] };
/** WordPad's rich text and LibreOffice's text documents: opened in Write (and saved from it as Word documents). */
const RICH: FileType = { label: 'Rich text document', icon: 'write', apps: ['write'] };
const ODT: FileType = { label: 'OpenDocument text', icon: 'write', apps: ['write'] };
/** A CAD Draft drawing (JSON inside). */
const CAD: FileType = { label: 'CAD Draft drawing', icon: 'cad', apps: ['cad'] };
/** A DXF drawing (AutoCAD's exchange format): opened in CAD Draft, which also writes it for CAM programs. */
const DXF: FileType = { label: 'DXF drawing', icon: 'cad', apps: ['cad'] };
/** A DWG drawing (AutoCAD's own format, 2000 to 2018): opened in CAD Draft, which also writes it (as AutoCAD 2004). */
const DWG: FileType = { label: 'DWG drawing', icon: 'cad', apps: ['cad'] };
const CALC: FileType = { label: 'Calculator sheet', icon: 'calculator', apps: ['calculator'], generic: true };
const ARCHIVE: FileType = { label: 'Compressed folder', icon: 'archive', apps: ['archive'], generic: true };
const CODE: FileType = { label: 'Code or data file', icon: 'code', apps: ['editor', 'notepadpro'], searchText: true, generic: true };
const ASM: FileType = { label: 'RISC-V program', icon: 'chip', apps: ['riscv', 'editor', 'notepadpro'], searchText: true };
const PDF: FileType = { label: 'PDF document', icon: 'pdf', apps: ['pdf'] };
const CALENDAR: FileType = { label: 'Calendar', icon: 'calendar', apps: ['calendar', 'editor'], searchText: true };
const CONTACTS: FileType = { label: 'Contacts', icon: 'contacts', apps: ['contacts', 'editor'], searchText: true };
const LINK: FileType = { label: 'Web link', icon: 'link', apps: ['link'], searchText: true };
/** Opened by the shell itself (appshortcut.ts), not by an app; Light Notes can show what is in it. */
const APP_SHORTCUT: FileType = { label: 'App shortcut', icon: 'app', apps: ['editor', 'notepadpro'] };
const OTHER: FileType = { label: 'File', icon: 'file', apps: [] };
export const FOLDER: FileType = { label: 'Folder', icon: 'folder', apps: ['explorer'] };

const GROUPS: Array<[FileType, string[]]> = [
  // HTML, scripts and styles are opened as plain text, never as a page: that would run them on our own origin.
  [TEXT, ['txt', 'md', 'log', 'ini']],
  [CODE, ['json', 'xml', 'html', 'htm', 'js', 'css', 'ts', 'php', 'py', 'yml', 'yaml']],
  [ARCHIVE, ['zip', '7z', 'rar', 'tar', 'gz', 'tgz']],
  [IMAGE, ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico']],
  [LAYERED, ['ora']],
  [VIDEO, ['mp4', 'webm', 'm4v', 'mov', 'ogv', 'mkv']],
  [AUDIO, ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus', 'weba', 'mka']],
  [PLAYLIST, ['m3u', 'm3u8']],
  [SUBTITLES, ['vtt', 'srt']],
  [ASM, ['s', 'asm']],
  [PDF, ['pdf']],
  [EPUB, ['epub']],
  [SHEET, ['sheet', 'csv', 'tsv']],
  // Excel workbooks open in the Spreadsheet (an .xls, Excel's old binary kind, opens to a message saying how to convert it).
  [EXCEL, ['xlsx', 'xlsm', 'xls']],
  [WORD, ['docx']],
  [RICH, ['rtf']],
  [ODT, ['odt']],
  [CAD, ['tcad']],
  [DXF, ['dxf']],
  [DWG, ['dwg']],
  [CALC, ['calc']],
  [CALENDAR, ['ics']],
  [CONTACTS, ['vcf']],
  [LINK, ['url']],
  [APP_SHORTCUT, ['desktop']],
];

const BY_EXTENSION = new Map<string, FileType>();
for (const [type, extensions] of GROUPS) for (const ext of extensions) BY_EXTENSION.set(ext, type);

export function extensionOf(name: string): string {
  return splitExtension(name)[1].slice(1).toLowerCase();
}

export function fileTypeOf(name: string, kind: 'file' | 'folder' = 'file'): FileType {
  if (kind === 'folder') return FOLDER;
  const ext = extensionOf(name);
  const type = BY_EXTENSION.get(ext);
  if (type) return type;
  return ext ? { ...OTHER, label: `${ext.toUpperCase()} file` } : OTHER;
}
