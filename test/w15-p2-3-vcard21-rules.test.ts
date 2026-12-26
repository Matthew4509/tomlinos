// W15-P2-3 (Contacts walk): a vCard 2.1 card is read by the rules it is written by. 2.1 marks only a semicolon inside
// a part of N, ADR or ORG; a backslash anywhere else is just a backslash, and "\n" is not a line break.
// Run: node --test test/w15-p2-3-vcard21-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVcf, writeVcf } from '../src/core/vcard.ts';

const card21 = 'BEGIN:VCARD\r\nVERSION:2.1\r\nUID:a\r\nFN:Ann\r\nN:;Ann;;;\r\nEND:VCARD\r\n';

test('W15-P2-3: on a 2.1 card, a name with "C:\\new" and a company "Smith; Sons" read back the same after a save', () => {
  const [c] = parseVcf(card21);
  const edited = { ...c, name: 'C:\\new Ann', org: 'Smith; Sons', title: 'Head\\Desk; East', notes: 'one\\n two' };
  const saved = writeVcf([edited], card21);
  assert.match(saved, /^VERSION:2\.1$/m, 'the card stays 2.1');
  assert.match(saved, /^ORG:Smith\\; Sons$/m, 'the semicolon inside the company is marked');
  assert.match(saved, /^FN:C:\\new Ann$/m, 'the backslash is written as itself');
  const [back] = parseVcf(saved);
  assert.equal(back.name, 'C:\\new Ann');
  assert.equal(back.org, 'Smith; Sons');
  assert.equal(back.title, 'Head\\Desk; East');
  assert.equal(back.notes, 'one\\n two');
  // Saved again unchanged, the file is the same.
  assert.equal(writeVcf(parseVcf(saved), saved), saved);
});

test('W15-P2-3: a 2.1 address with a semicolon in the street, and a line break in a note, come back as typed', () => {
  const [c] = parseVcf(card21);
  const saved = writeVcf([{ ...c, address: '1; Back Lane', notes: 'line one\nline two' }], card21);
  const [back] = parseVcf(saved);
  assert.equal(back.address, '1; Back Lane');
  assert.equal(back.notes, 'line one\nline two');
});

test('W15-P2-3: a 2.1 card from a phone keeps its parts: ORG units and N parts split on unmarked semicolons only', () => {
  const [c] = parseVcf('BEGIN:VCARD\r\nVERSION:2.1\r\nN:Smith\\; Jones;Ann;;;\r\nORG:Acme;Sales\r\nNOTE:C:\\notes\\new\r\nEND:VCARD\r\n');
  assert.equal(c.family, 'Smith; Jones');
  assert.equal(c.given, 'Ann');
  assert.equal(c.org, 'Acme, Sales');
  assert.equal(c.notes, 'C:\\notes\\new');
});

test('W15-P2-3: a 3.0 card still reads and writes its backslash marks as 3.0 does', () => {
  const [c] = parseVcf('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:C:\\\\new\r\nORG:Smith\\; Sons\r\nNOTE:a\\nb\r\nEND:VCARD\r\n');
  assert.equal(c.name, 'C:\\new');
  assert.equal(c.org, 'Smith; Sons');
  assert.equal(c.notes, 'a\nb');
});
