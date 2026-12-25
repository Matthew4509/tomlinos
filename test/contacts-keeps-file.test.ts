// Contacts keeps what its file holds: a .vcf from Outlook (Windows-1252 letters) is read with its names and saved without
// replacement marks; a long note is kept whole when edited; a save never makes the file bigger than Contacts opens; and
// the same field changed in two windows is not quietly written over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVcf, writeVcf } from '../src/core/vcard.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { recordFile } from '../src/shell/recordfile.ts';
import { clashingFields, formChanges, formValues, saveOnto } from '../src/apps/contacts.ts';

const fresh = async () => { const fs = new FileSystem(new MemoryStore()); await fs.list('/'); return fs; };
const cp1252 = (s: string) => new Uint8Array([...s].map(ch => ch.charCodeAt(0)));
const outlook = 'BEGIN:VCARD\r\nVERSION:2.1\r\nN;LANGUAGE=de;CHARSET=Windows-1252:M\xfcller;J\xfcrgen\r\nFN;CHARSET=Windows-1252:J\xfcrgen M\xfcller\r\nTEL;CELL;VOICE:+49 151 2345678\r\nEND:VCARD\r\n'
  + 'BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=Windows-1252:Fran\xe7ois;Ren\xe9e\r\nFN;CHARSET=Windows-1252:Ren\xe9e Fran\xe7ois\r\nEND:VCARD\r\n';

test('a .vcf from Outlook (CHARSET=Windows-1252, 8-bit letters) shows its names, and a save does not write replacement marks over every card', async () => {
  const fs = await fresh();
  await fs.writeFile('/Documents/Outlook.vcf', cp1252(outlook));
  const file = recordFile(fs, '/Documents/Outlook.vcf', parseVcf, writeVcf);
  const people = await file.load();
  const names = people.map((p: { name: string }) => p.name);
  await file.change((list: Array<Record<string, unknown>>) => list.map((p, i) => (i === 0 ? { ...p, favourite: true } : p)));
  const saved = new TextDecoder().decode(await fs.readFile('/Documents/Outlook.vcf'));
  assert.ok(!saved.includes('\ufffd'), 'the save wrote U+FFFD in place of ü, é, ç on every card');
  assert.deepEqual(names, ['Jürgen Müller', 'Renée François']);
});

test('editing a note longer than the 20,000 letters the form shows does not cut the rest of it off', () => {
  const note = 'A'.repeat(19990) + 'TAIL-MUST-SURVIVE-' + 'B'.repeat(500);
  const text = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:long-1', 'FN:Lena Long', 'NOTE:' + note, 'END:VCARD', ''].join('\r\n');
  const [c] = parseVcf(text);
  const opened = formValues(c);
  // The note box (maxlength 20000) shows what was read; the person changes its first two letters.
  const now = { ...opened, notes: 'Hi' + opened.notes.slice(2) };
  const changes = formChanges(opened, now);
  assert.equal(typeof changes, 'object', String(changes));
  const out = writeVcf([saveOnto(c, opened, changes)], text);
  assert.ok(out.includes('TAIL-MUST-SURVIVE'), 'the part of the note past 20,000 letters was dropped on save, with no word');
});

test('a save never makes the address book bigger than Contacts itself will open', async () => {
  const fs = await fresh();
  const photo = 'PHOTO;ENCODING=b;TYPE=JPEG:' + Buffer.alloc(15000, 1).toString('base64');
  const cards: string[] = [];
  let size = 0;
  for (let i = 0; size < 4 * 1024 * 1024 - 30000; i++) {
    const c = ['BEGIN:VCARD', 'VERSION:3.0', `UID:p${i}`, `FN:Person ${i}`, photo, 'END:VCARD', ''].join('\r\n');
    cards.push(c);
    size += c.length;
  }
  await fs.writeFile('/Documents/Contacts.vcf', new TextEncoder().encode(cards.join('')));
  const file = recordFile(fs, '/Documents/Contacts.vcf', parseVcf, writeVcf);
  await file.load();
  const added = { uid: 'n', name: 'Over The Line', org: '', title: '', description: '', groups: [], favourite: false, phones: [], emails: [], address: '', birthday: '', notes: 'N'.repeat(20000) };
  let refused = false;
  try {
    await file.change((list: unknown[]) => [...list, added]);
  } catch {
    refused = true;
  }
  // Either the save is refused in words, or the book still opens afterwards.
  if (!refused) await assert.doesNotReject(file.load(), 'the save wrote a file past the 4 MB that Contacts opens, so it now refuses to open it');
});

test('the same field changed in another window since the form opened is named, not written over; other fields are not', () => {
  const text = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:t-1', 'FN:Tess Two', 'TITLE:Engineer', 'NOTE:first', 'END:VCARD', ''].join('\r\n');
  const [c] = parseVcf(text);
  const opened = formValues(c);
  // Another window changed the note; this form changes the note too, and the title.
  const now = { ...c, notes: 'changed elsewhere' };
  const changes = formChanges(opened, { ...opened, notes: 'mine', title: 'Lead engineer' });
  assert.equal(typeof changes, 'object');
  assert.deepEqual(clashingFields(now as never, opened, changes as never), ['notes']);
  // Changing only the title, where the other window changed only the note, does not clash.
  const titleOnly = formChanges(opened, { ...opened, title: 'Lead engineer' });
  assert.deepEqual(clashingFields(now as never, opened, titleOnly as never), []);
  // Both windows typing the same words is no clash either.
  assert.deepEqual(clashingFields({ ...c, notes: 'mine' } as never, opened, changes as never), []);
});
