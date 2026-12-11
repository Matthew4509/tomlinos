// The file-type drop-down of the Open and Save as windows: which entries it lists, which one starts selected, how a
// choice filters the list, and how a typed name gets (or keeps) its ending when saving.
import { nameProblem, splitExtension } from '../fs/names.ts';
import type { FileTypeChoice } from './filepicker.ts';
import { extensionOf, fileTypeOf } from './filetypes.ts';

/** Kinds whose label says nothing about the ending, so the ending goes in front ("PNG picture"). */
const GENERIC = new Set(['Text document', 'Picture', 'Layered picture', 'Video', 'Music', 'Spreadsheet', 'Code or data file', 'Compressed folder', 'Calculator sheet']);

function cleanExt(ext: string): string {
  return ext.trim().replace(/^\*?\./, '').toLowerCase();
}

/** "PNG picture (*.png)", "Word document (*.docx)". */
export function typeLabel(ext: string): string {
  const label = fileTypeOf(`x.${ext}`).label;
  const kind = GENERIC.has(label) ? `${ext.toUpperCase()} ${label.toLowerCase()}` : label;
  return `${kind} (*.${ext})`;
}

/**
 * A label that shows its endings the same way in every app: "Markdown (*.md)", "All files (*.*)". A label that already
 * names its endings ("Spreadsheet (.sheet)") gets the same "(*.sheet)" form; a label with other words in brackets is kept.
 */
export function withEndings(label: string, ext: string[]): string {
  const endings = ext.length ? ext.map(e => `*.${e}`).join(', ') : '*.*';
  const named = /\s*\((\.[a-z0-9]+(?:,\s*\.[a-z0-9]+)*)\)\s*$/i.exec(label);
  if (named) return `${label.slice(0, named.index)} (${endings})`;
  if (/\(\*\./.test(label)) return label;
  return `${label} (${endings})`;
}

/** The drop-down's entries: the ones asked for, else made from `accept`, else "All files". */
export function typeChoices(types: FileTypeChoice[] | undefined, accept: string[] | undefined, saving: boolean): FileTypeChoice[] {
  const given = (types ?? [])
    .filter(t => t && typeof t.label === 'string' && t.label !== '')
    .map(t => {
      const ext = [...new Set((t.ext ?? []).map(cleanExt).filter(e => e !== ''))];
      return { label: withEndings(t.label, ext), ext };
    });
  if (given.length) return given;
  const exts = [...new Set((accept ?? []).map(cleanExt).filter(e => e !== ''))];
  if (!exts.length) return [{ label: 'All files (*.*)', ext: [] }];
  if (!saving) return [{ label: `Supported files (${exts.map(e => `*.${e}`).join(', ')})`, ext: exts }];
  return exts.map(e => ({ label: typeLabel(e), ext: [e] }));
}

/**
 * The entry selected at the start: the first, unless the suggested name's ending belongs to a later one. A name with
 * no ending, or one no entry names (README, conf.json), starts on "All files" when there is one, so it is saved as
 * it is, with no ending added.
 */
export function startingType(choices: FileTypeChoice[], name: string | null): number {
  if (name === null) return 0;
  const ext = extensionOf(name);
  if (ext && choices[0].ext.includes(ext)) return 0;
  const i = ext ? choices.findIndex(t => t.ext.includes(ext)) : -1;
  if (i >= 0) return i;
  const any = choices.findIndex(t => t.ext.length === 0);
  return any >= 0 ? any : 0;
}

/** Whether a file of this name is listed under the choice. */
export function allows(choice: FileTypeChoice, name: string): boolean {
  return choice.ext.length === 0 || choice.ext.includes(extensionOf(name));
}

/** The name with its ending swapped for the new choice's first one. An ending none of the entries knows is kept as part of the name. */
export function swapExtension(name: string, choices: FileTypeChoice[], to: FileTypeChoice): string {
  if (!to.ext.length || name === '') return name;
  const [stem, dot] = splitExtension(name);
  const ext = dot.slice(1).toLowerCase();
  const known = ext !== '' && choices.some(t => t.ext.includes(ext));
  return `${known ? stem : name}.${to.ext[0]}`;
}

/**
 * The name to save under. A name already ending in one of the chosen entry's endings is kept; one ending in another
 * entry's ending switches to that entry; anything else gets the chosen entry's first ending (unless it takes any file).
 */
export function finalSaveName(typed: string, choices: FileTypeChoice[], index: number): { name: string; index: number } {
  const current = choices[index] ?? choices[0];
  const ext = extensionOf(typed);
  if (!current.ext.length || current.ext.includes(ext)) return { name: typed, index };
  if (ext) {
    const other = choices.findIndex(t => t.ext.includes(ext));
    if (other >= 0) return { name: typed, index: other };
    // An ending none of the entries names (conf.json in a text editor) is kept when "All files" is on offer.
    const any = choices.findIndex(t => t.ext.length === 0);
    if (any >= 0) return { name: typed, index: any };
    // The ending of another kind of file this app does not save (notes.rtf in Write) is swapped, never stacked into
    // "notes.rtf.docx". An ending that is no kind of file at all ("v1.2") stays part of the name.
    if (fileTypeOf(typed).apps.length > 0) return { name: `${typed.slice(0, -ext.length - 1)}.${current.ext[0]}`, index };
  }
  return { name: `${typed}.${current.ext[0]}`, index };
}

/**
 * Why the typed name cannot be saved under the chosen type, or null. A name that is fine as typed but too long once the
 * type's ending is added is refused in words, never saved without the ending.
 */
export function saveNameProblem(typed: string, choices: FileTypeChoice[], index: number): string | null {
  const own = nameProblem(typed);
  if (own) return own;
  const final = finalSaveName(typed, choices, index);
  if (final.name === typed) return null;
  const problem = nameProblem(final.name);
  if (problem === null) return null;
  const ending = final.name.slice(final.name.lastIndexOf('.'));
  return new TextEncoder().encode(final.name).length > 255 ? `That name is too long once “${ending}” is added. Make it shorter.` : problem;
}
