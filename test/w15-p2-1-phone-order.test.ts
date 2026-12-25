// W15-P2-1: the order of phone numbers and email addresses typed in the Contacts form is kept at Save, and an edited
// number stays where it was typed, while a number another window added meanwhile is still kept.
// Run: node --test test/w15-p2-1-phone-order.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVcf } from '../src/core/vcard.ts';
import { formChanges, formValues, saveOnto } from '../src/apps/contacts.ts';

const person = parseVcf('BEGIN:VCARD\r\nVERSION:3.0\r\nUID:p1\r\nFN:Sample Person\r\nTEL:0100\r\nTEL:0200\r\nTEL:0300\r\nEMAIL:a@example.org\r\nEMAIL:b@example.org\r\nEND:VCARD\r\n')[0];

function saved(typed: { phones?: string; emails?: string }, onDisk = person) {
  const opened = formValues(person);
  const changes = formChanges(opened, { ...opened, ...typed });
  assert.equal(typeof changes, 'object');
  return saveOnto(onDisk, opened, changes as Partial<typeof person>);
}

test('W15-P2-1: two numbers swapped in the form stay swapped', () => {
  assert.deepEqual(saved({ phones: '0200\n0100\n0300' }).phones, ['0200', '0100', '0300']);
  assert.deepEqual(saved({ emails: 'b@example.org\na@example.org' }).emails, ['b@example.org', 'a@example.org']);
});

test('W15-P2-1: an edited number keeps its place instead of moving to the end', () => {
  assert.deepEqual(saved({ phones: '0100\n0222\n0300' }).phones, ['0100', '0222', '0300']);
});

test('W15-P2-1: a number added in another window meanwhile is still kept (after the ones typed here)', () => {
  const onDisk = { ...person, phones: ['0100', '0200', '0300', '0400'] };
  assert.deepEqual(saved({ phones: '0300\n0100' }, onDisk).phones, ['0300', '0100', '0400']);
});
