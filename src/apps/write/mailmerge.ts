// Write's mail merge, as a person works it: the list the letters come from (the people in Contacts, or a spreadsheet
// whose first row names the columns), the fields put in the letter, and the preview of each row's values in them.
// The letters themselves are made by the window (write.ts, makeLetters), which lays them out on pages.
import { h } from '../../core/dom.ts';
import { formatSize } from '../../core/format.ts';
import { baseName } from '../../fs/names.ts';
import type { MenuItem } from '../../shell/menu.ts';
import { pickFile, type FileTypeChoice } from '../../shell/filepicker.ts';
import { decodeText as decodeRecordText, MAX_RECORD_FILE } from '../../shell/recordfile.ts';
import type { AppHandle } from '../../shell/types.ts';
import { CONTACT_COLUMNS, contactsList, rowsList, tableList, type MergeList } from './merge.ts';
import { decodeText } from './model.ts';
import type { EditorView, NodeType } from './prosemirror-types.ts';

/** Mail merge lists: every list Write reads first, then each kind. */
const LIST_TYPES: FileTypeChoice[] = [
  { label: 'All lists', ext: ['xlsx', 'sheet', 'csv', 'tsv'] },
  { label: 'Excel workbook', ext: ['xlsx'] },
  { label: 'Spreadsheet', ext: ['sheet'] },
  { label: 'CSV (comma separated)', ext: ['csv'] },
  { label: 'Tab separated', ext: ['tsv'] },
];

export interface MergeContext {
  shell: AppHandle['shell'];
  view(): EditorView;
  nodes: { readonly [name: string]: NodeType };
  /** The list chosen (kept by the window, which makes the letters from it), and setting it. */
  list(): MergeList | null;
  setList(list: MergeList): void;
  /** Shows every field again (with its row's value or its name) and lays the pages out again. */
  refreshFields(): void;
}

export interface MailMerge {
  /** What the ribbon's Mailings tab says about the list chosen, and about the row shown. */
  listLabel: HTMLElement;
  previewLabel: HTMLElement;
  /** Fills a field's element: «Name», or the value in the row being previewed. */
  showField(el: HTMLElement): void;
  /** Insert field: the list's columns (or Contacts' own), then Another name. */
  fieldItems(): MenuItem[];
  fromContacts(): Promise<void>;
  fromSheet(): Promise<void>;
  /** The previous (-1) or next (1) row, or 0: the field names or the first row's values, in turn. */
  preview(step: number): void;
}

export function mailMerge(ctx: MergeContext): MailMerge {
  const shell = ctx.shell;
  // The row shown while previewing (-1: the fields show their names).
  let previewAt = -1;
  const listLabel = h('span', { class: 'wp-tip' }, 'No list chosen');
  const previewLabel = h('span', { class: 'wp-tip' }, 'Field names');

  function showField(el: HTMLElement): void {
    const name = el.getAttribute('data-field') ?? '';
    const mergeList = ctx.list();
    const row = mergeList && previewAt >= 0 ? mergeList.rows[previewAt] : null;
    const value = row ? row[name] ?? Object.entries(row).find(([k]) => k.toLowerCase().replace(/[\s_.-]/g, '') === name.toLowerCase().replace(/[\s_.-]/g, ''))?.[1] : undefined;
    el.textContent = row ? value ?? '' : `«${name}»`;
    el.classList.toggle('wp-field-shown', !!row);
  }
  /** Letters from a list: the people in Contacts. */
  async function listFromContacts(): Promise<void> {
    // Contacts keeps everyone in this one file (the Contacts app's own), read as Contacts reads it (UTF-8 or UTF-16).
    const path = '/Documents/Contacts.vcf';
    let text: string;
    try {
      const entry = await shell.fs.stat(path);
      if (!entry) {
        await shell.dialogs.alert('No contacts yet', 'Contacts keeps its people in Documents/Contacts.vcf, and there is no such file yet. Add people in Contacts first, or choose a spreadsheet.');
        return;
      }
      if (entry.kind !== 'file') throw new Error('Documents/Contacts.vcf is a folder, not a file.');
      if (entry.size > MAX_RECORD_FILE) throw new Error(`Documents/Contacts.vcf is ${formatSize(entry.size)}; letters take a contacts file of up to ${formatSize(MAX_RECORD_FILE)}.`);
      text = decodeRecordText(await shell.fs.readFile(path));
    } catch (error) {
      await shell.dialogs.alert('Contacts could not be read', `Write could not read Documents/Contacts.vcf: ${error instanceof Error ? error.message : String(error)} Nothing was changed.`);
      return;
    }
    useList(contactsList(text));
  }
  /** Letters from a list: a spreadsheet (.xlsx, .sheet, .csv), its first row naming the columns. */
  async function listFromSheet(): Promise<void> {
    const chosen = await pickFile(shell, { title: 'Choose a list (a spreadsheet)', folder: '/Documents', accept: ['xlsx', 'sheet', 'csv', 'tsv'], ok: 'Use it', types: LIST_TYPES });
    if (!chosen) {
      ctx.view().focus();
      return;
    }
    try {
      const { Workbook, parseDelimited } = await import('../sheet/workbook.ts');
      const wb = new Workbook();
      const bytes = await shell.fs.readFile(chosen);
      // A CSV or TSV is read as text: going through a spreadsheet would make 02134 into 2134, 1,234.50 into 1234.5, a
      // date into another form, and work out a value that starts with "=".
      let list: MergeList;
      if (/\.(csv|tsv)$/i.test(chosen)) {
        list = rowsList(parseDelimited(decodeText(bytes).text, /\.tsv$/i.test(chosen) ? '\t' : undefined), baseName(chosen));
      } else {
        if (/\.xlsx$/i.test(chosen)) {
          const { openXlsx } = await import('../sheet/xlsx.ts');
          await openXlsx(wb, bytes);
        } else wb.load(JSON.parse(new TextDecoder('utf-8').decode(bytes)));
        list = tableList(wb.exportText(0, wb.usedRange(0), '\t'), baseName(chosen));
      }
      if (!list.rows.length) {
        await shell.dialogs.alert('That list is empty', `“${baseName(chosen)}” has no rows under its first row (the first row names the columns).`);
        return;
      }
      useList(list);
    } catch (error) {
      await shell.report('Could not read that list', error);
    }
  }
  function useList(list: MergeList): void {
    ctx.setList(list);
    previewAt = -1;
    listLabel.textContent = `${list.from}: ${list.rows.length.toLocaleString()} ${list.rows.length === 1 ? 'row' : 'rows'}`;
    ctx.refreshFields();
    shell.toast(`${list.from}: ${list.rows.length.toLocaleString()} ${list.rows.length === 1 ? 'row' : 'rows'}. Insert fields where their values go, then make the letters.`);
    ctx.view().focus();
  }
  function insertField(name: string): void {
    ctx.view().dispatch(ctx.view().state.tr.replaceSelectionWith(ctx.nodes.field.create({ name })).scrollIntoView());
    ctx.view().focus();
  }
  async function otherField(): Promise<void> {
    const name = await shell.dialogs.prompt({ title: 'Insert a field', label: 'The column’s name, as in the first row of the list', ok: 'Insert' });
    if (name && name.trim()) insertField(name.trim().slice(0, 40));
    else ctx.view().focus();
  }
  function preview(step: number): void {
    const mergeList = ctx.list();
    if (!mergeList?.rows.length) {
      void shell.dialogs.alert('Choose a list first', 'Mailings > From Contacts, or From a spreadsheet: the preview shows each row’s values in the fields.');
      return;
    }
    previewAt = step === 0 ? (previewAt >= 0 ? -1 : 0) : Math.max(0, Math.min(mergeList.rows.length - 1, (previewAt < 0 ? 0 : previewAt) + step));
    previewLabel.textContent = previewAt >= 0 ? `Row ${previewAt + 1} of ${mergeList.rows.length}` : 'Field names';
    ctx.refreshFields();
    ctx.view().focus();
  }
  const fieldItems = (): MenuItem[] => [
    ...(ctx.list()?.columns ?? CONTACT_COLUMNS).map(c => ({ label: c, action: () => insertField(c) })),
    { separator: true },
    { label: 'Another name...', action: () => void otherField() },
  ];

  return { listLabel, previewLabel, showField, fieldItems, fromContacts: listFromContacts, fromSheet: listFromSheet, preview };
}
