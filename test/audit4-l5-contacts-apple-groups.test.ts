// An Apple Contacts export keeps groups as cards of their own (X-ADDRESSBOOKSERVER-KIND:group) that name their members
// by UID (X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:...). Those cards are not listed as people, and their membership was
// dropped: a person in "Family" in Apple Contacts showed no group here. Each member now gets the group's name in its
// groups, as a CATEGORIES group shows; a save keeps the group card, and taking a person out of the group here takes
// their member line out of it.
// Run: node --test test/audit4-l5-contacts-apple-groups.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVcf, writeVcf } from '../src/core/vcard.ts';

const card = (...lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD'];
const file = (...cards: string[][]) => [...cards.flat(), ''].join('\r\n');
const person = (uid: string, name: string, ...more: string[]) => card('PRODID:-//Apple Inc.//macOS 15.0//EN', `N:${name.split(' ')[1]};${name.split(' ')[0]};;;`, `FN:${name}`, ...more, `UID:${uid}`);
const group = (uid: string, name: string, ...members: string[]) =>
  card('PRODID:-//Apple Inc.//macOS 15.0//EN', `N:${name}`, `FN:${name}`, 'X-ADDRESSBOOKSERVER-KIND:group', ...members.map(m => `X-ADDRESSBOOKSERVER-MEMBER:${m}`), `UID:${uid}`);

const ANN = '5B1C7E8A-0D2F-4C1A-9E3B-1A2B3C4D5E6F';
const BEN = 'A0B1C2D3-E4F5-4678-9ABC-DEF012345678';
const CY = 'C0FFEE00-1111-4222-8333-444455556666';

const byName = (list: ReturnType<typeof parseVcf>) => Object.fromEntries(list.map(c => [c.name, c.groups]));

test('a member of an Apple group card gets the group, matched by UID with or without urn:uuid: and in any letter case', () => {
  const src = file(
    person(ANN, 'Ann Lee'),
    person(BEN, 'Ben Shaw'),
    person(CY, 'Cy Mole'),
    group('G-FAMILY', 'Family', `urn:uuid:${ANN}`, BEN.toLowerCase()),
  );
  assert.deepEqual(byName(parseVcf(src)), { 'Ann Lee': ['Family'], 'Ben Shaw': ['Family'], 'Cy Mole': [] });
});

test('a group card may come before its members, and a member with no card is passed over', () => {
  const src = file(group('G-1', 'Book club', 'urn:uuid:NOT-A-CARD', `URN:UUID:${ANN.toLowerCase()}`), person(ANN, 'Ann Lee'));
  const list = parseVcf(src);
  assert.deepEqual(list.map(c => c.name), ['Ann Lee']);
  assert.deepEqual(list[0].groups, ['Book club']);
});

test('a person in several groups gets every one; a group the card already names is not doubled', () => {
  const src = file(
    person(ANN, 'Ann Lee', 'CATEGORIES:family,Neighbours'),
    group('G-1', 'Family', `urn:uuid:${ANN}`),
    group('G-2', 'Friends', `urn:uuid:${ANN}`),
    group('G-3', 'Neighbours', `urn:uuid:${ANN}`),
    group('G-4', 'Book club', `urn:uuid:${ANN}`, `urn:uuid:${ANN}`),
  );
  assert.deepEqual(parseVcf(src)[0].groups, ['Family', 'Neighbours', 'Friends', 'Book club']);
});

test('a vCard 4.0 group card (KIND:group, MEMBER) gives its members the group too', () => {
  const src = [
    'BEGIN:VCARD', 'VERSION:4.0', `UID:urn:uuid:${ANN}`, 'FN:Ann Lee', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:4.0', 'KIND:group', 'FN:Choir', `MEMBER:urn:uuid:${ANN.toLowerCase()}`, 'END:VCARD', '',
  ].join('\r\n');
  assert.deepEqual(parseVcf(src)[0].groups, ['Choir']);
});

test('saved without a change, the cards and the group card are written as they were', () => {
  const src = file(person(ANN, 'Ann Lee'), group('G-1', 'Family', `urn:uuid:${ANN}`));
  const out = writeVcf(parseVcf(src), src);
  assert.ok(!/CATEGORIES/.test(out), out);
  assert.ok(out.includes(group('G-1', 'Family', `urn:uuid:${ANN}`).join('\r\n')), out);
  assert.deepEqual(parseVcf(out)[0].groups, ['Family']);
  // Saved again: still once each.
  assert.equal(writeVcf(parseVcf(out), out).split('BEGIN:VCARD').length - 1, 2);
});

test('a group added here is written on the card, and the Apple group is still read from its own card', () => {
  const src = file(person(ANN, 'Ann Lee'), group('G-1', 'Family', `urn:uuid:${ANN}`));
  const [ann] = parseVcf(src);
  const out = writeVcf([{ ...ann, groups: [...ann.groups, 'Work'] }], src);
  assert.match(out, /\r\nCATEGORIES:Work\r\n/);
  assert.ok(out.includes(`X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:${ANN}`), out);
  assert.deepEqual(parseVcf(out)[0].groups, ['Work', 'Family']);
});

test('a person taken out of an Apple group here stays out after a save; the other members stay in', () => {
  const src = file(person(ANN, 'Ann Lee', 'CATEGORIES:Family'), person(BEN, 'Ben Shaw'), group('G-1', 'Family', `urn:uuid:${ANN}`, `urn:uuid:${BEN}`, 'urn:uuid:NOT-A-CARD'));
  const list = parseVcf(src);
  const out = writeVcf(list.map(c => ({ ...c, groups: [] })).map((c, i) => (i === 1 ? list[1] : c)), src);
  assert.deepEqual(byName(parseVcf(out)), { 'Ann Lee': [], 'Ben Shaw': ['Family'] });
  assert.ok(!out.includes(`MEMBER:urn:uuid:${ANN}`), out);
  assert.ok(out.includes(`X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:${BEN}`), out);
  // A member with no card is left in the group card as it was.
  assert.ok(out.includes('X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:NOT-A-CARD'), out);
  assert.ok(out.includes('X-ADDRESSBOOKSERVER-KIND:group'), out);
});

test('a group that could not be shown (a card already in 20 groups) keeps its member line on a save', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => `G${i + 1}`).join(',');
  const src = file(person(ANN, 'Ann Lee', `CATEGORIES:${twenty}`), group('G-1', 'Family', `urn:uuid:${ANN}`));
  const [ann] = parseVcf(src);
  assert.equal(ann.groups.length, 20);
  const out = writeVcf([{ ...ann, notes: 'Changed' }], src);
  assert.ok(out.includes(`X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:${ANN}`), out);
});
