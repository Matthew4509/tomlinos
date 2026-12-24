// PIM4-P1-3: Apple Contacts writes a birthday without a year as year 1604 with X-APPLE-OMIT-YEAR; it showed as born in
// 1604. PIM4-P1-4: Apple group cards (X-ADDRESSBOOKSERVER-KIND:group) and vCard 4.0 KIND:group cards were listed as
// people. A birthday without a year now shows day and month only and is written back the way the card had it; a group
// card is not listed, and a save keeps it in the file.
// Run: node --test test/audit4-l5-contacts-apple.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVcf, writeVcf } from '../src/core/vcard.ts';
import { birthdayText, formValues } from '../src/apps/contacts.ts';

const card = (...lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD', ''].join('\r\n');
const APPLE_BDAY = 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-04-15';

test('PIM4-P1-3: an Apple birthday without a year reads as day and month only', () => {
  const [c] = parseVcf(card('FN:Ann Lee', 'N:Lee;Ann;;;', APPLE_BDAY));
  assert.equal(c.birthday, '--04-15');
  assert.ok(!birthdayText(c.birthday).includes('1604'), birthdayText(c.birthday));
  // Apple's other spellings: no dashes, VALUE=date beside it, the parameter in lower case.
  for (const line of ['BDAY;X-APPLE-OMIT-YEAR=1604:16040415', 'BDAY;VALUE=date;X-APPLE-OMIT-YEAR=1604:1604-04-15', 'bday;x-apple-omit-year=1604:1604-04-15']) {
    assert.equal(parseVcf(card('FN:A', line))[0].birthday, '--04-15', line);
  }
});

test('a real year is kept: 1604 without the parameter, or a parameter naming another year', () => {
  assert.equal(parseVcf(card('FN:A', 'BDAY:1604-04-15'))[0].birthday, '1604-04-15');
  assert.equal(parseVcf(card('FN:A', 'BDAY;X-APPLE-OMIT-YEAR=1604:1990-04-15'))[0].birthday, '1990-04-15');
  assert.equal(parseVcf(card('FN:A', 'BDAY:--0415'))[0].birthday, '--04-15');
});

test('a card with an Apple birthday without a year is written back the same way', () => {
  const src = card('FN:Ann Lee', 'N:Lee;Ann;;;', APPLE_BDAY);
  const [c] = parseVcf(src);
  // The form does not offer a day and month only: it opens empty and leaves the birthday as it was.
  assert.equal(formValues(c).birthday, '');
  const out = writeVcf([{ ...c, notes: 'Changed' }], src);
  assert.match(out, /\r\nBDAY;X-APPLE-OMIT-YEAR=1604:1604-04-15\r\n/);
  assert.equal(parseVcf(out)[0].birthday, '--04-15');
  // Another day without a year on that card is written as Apple writes one; with a year, plainly.
  const moved = writeVcf([{ ...c, birthday: '--05-20' }], src);
  assert.match(moved, /\r\nBDAY;X-APPLE-OMIT-YEAR=1604:1604-05-20\r\n/);
  assert.equal(parseVcf(moved)[0].birthday, '--05-20');
  assert.match(writeVcf([{ ...c, birthday: '1990-05-20' }], src), /\r\nBDAY:1990-05-20\r\n/);
});

test('PIM4-P1-4: Apple and vCard 4.0 group cards are not listed as people', () => {
  const apple = parseVcf(card('N:Book club', 'FN:Book club', 'X-ADDRESSBOOKSERVER-KIND:group', 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:1111'));
  const v4 = parseVcf(['BEGIN:VCARD', 'VERSION:4.0', 'KIND:group', 'FN:Choir', 'MEMBER:urn:uuid:2222', 'END:VCARD', ''].join('\r\n'));
  const grouped = parseVcf(card('FN:Team', 'item1.X-ADDRESSBOOKSERVER-KIND:Group'));
  assert.deepEqual([apple.length, v4.length, grouped.length], [0, 0, 0], `read as people: ${[...apple, ...v4, ...grouped].map(c => c.name).join(', ')}`);
  // Other kinds are still listed: a person, a company.
  assert.equal(parseVcf(card('FN:Acme', 'X-ADDRESSBOOKSERVER-KIND:org'))[0].name, 'Acme');
  assert.equal(parseVcf(['BEGIN:VCARD', 'VERSION:4.0', 'KIND:individual', 'FN:Bo', 'END:VCARD', ''].join('\r\n'))[0].name, 'Bo');
});

test('a group card is kept in the file when the address book is saved', () => {
  const group = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:grp-1', 'N:Book club', 'FN:Book club', 'X-ADDRESSBOOKSERVER-KIND:group', 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:p-1', 'END:VCARD'];
  const person = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:p-1', 'FN:Ann Lee', 'N:Lee;Ann;;;', 'END:VCARD'];
  const src = [...person, ...group, ''].join('\r\n');
  const list = parseVcf(src);
  assert.deepEqual(list.map(c => c.name), ['Ann Lee']);
  const out = writeVcf([{ ...list[0], notes: 'Hi' }], src);
  assert.ok(out.includes(group.join('\r\n') + '\r\n'), out);
  assert.deepEqual(parseVcf(out).map(c => c.name), ['Ann Lee']);
  // Every person deleted: the group card is still kept.
  assert.ok(writeVcf([], src).includes('X-ADDRESSBOOKSERVER-KIND:group'));
  // Saved twice: once only.
  assert.equal(writeVcf(parseVcf(out), out).split('BEGIN:VCARD').length - 1, 2);
});
