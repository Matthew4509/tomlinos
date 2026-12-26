// Gap 5 (competitor review: Outlook, Google and Apple Contacts): Contacts imports .vcf files into the address book,
// adding to it (vCard 2.1, 3.0 and 4.0, several cards to a file), with exact duplicates skipped if the person agrees,
// and exports everyone or the chosen ones to a .vcf of their own. These are the sums; the window is tried in the
// browser suite (audit-contacts).
// Run: node --test test/gap5-contacts-import-export.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardKey, cardsToAdd, exportVcf, parseVcf, writeVcf } from '../src/core/vcard.ts';
import { cardFileName } from '../src/apps/contacts.ts';

const file = (...cards: string[][]) => [...cards.map(c => ['BEGIN:VCARD', ...c, 'END:VCARD']).flat(), ''].join('\r\n');

const BOOK = file(
  ['VERSION:3.0', 'UID:ann-1', 'FN:Ann Lee', 'N:Lee;Ann;;;', 'TEL;TYPE=CELL:07700 900123', 'EMAIL:ann@example.com'],
  ['VERSION:3.0', 'UID:ben-1', 'FN:Ben Shaw', 'N:Shaw;Ben;;;'],
);

/** One file holding a card of each version. */
const MIXED = file(
  ['VERSION:2.1', 'N:M=C3=BCller;J=C3=BCrgen', 'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:J=C3=BCrgen M=C3=BCller', 'TEL;CELL:+49 30 1234567'],
  ['VERSION:3.0', 'UID:cy-1', 'FN:Cy Mole', 'N:Mole;Cy;;;', 'ORG:Mole & Sons', 'CATEGORIES:Work,Book club'],
  ['VERSION:4.0', 'UID:urn:uuid:dee-4', 'FN:Dee Park', 'N:Park;Dee;;;', 'TEL;VALUE=uri;TYPE=cell:tel:+1-555-0100', 'BDAY:--0415'],
);

test('gap 5: a file with a 2.1, a 3.0 and a 4.0 card is added to the address book; everyone already there stays', () => {
  const book = parseVcf(BOOK);
  const incoming = parseVcf(MIXED);
  assert.equal(incoming.length, 3);
  const { add, same } = cardsToAdd(book, incoming, true);
  assert.equal(same, 0);
  assert.equal(add.length, 3);
  const saved = writeVcf([...book, ...add], BOOK);
  const back = parseVcf(saved);
  assert.deepEqual(back.map(c => c.name).sort(), ['Ann Lee', 'Ben Shaw', 'Cy Mole', 'Dee Park', 'Jürgen Müller']);
  const by = Object.fromEntries(back.map(c => [c.name, c]));
  assert.deepEqual(by['Jürgen Müller'].phones, ['+49 30 1234567']);
  assert.deepEqual(by['Cy Mole'].groups, ['Work', 'Book club']);
  assert.equal(by['Cy Mole'].org, 'Mole & Sons');
  assert.deepEqual(by['Dee Park'].phones, ['+1-555-0100']);
  assert.equal(by['Dee Park'].birthday, '--04-15');
  // The ones already there are written back as they were.
  assert.match(saved, /^TEL;TYPE=CELL:07700 900123$/m);
  // Each card keeps its own version.
  assert.equal(saved.match(/^VERSION:2\.1$/gm)?.length, 1);
  assert.equal(saved.match(/^VERSION:4\.0$/gm)?.length, 1);
});

test('gap 5: a card exactly like one already there (spacing, letter case and order aside) is counted, and skipped if asked', () => {
  const book = parseVcf(BOOK);
  const again = parseVcf(file(
    ['VERSION:3.0', 'UID:other-uid', 'FN:ann  lee', 'TEL:077009 00123', 'EMAIL:ANN@example.com'],
    ['VERSION:3.0', 'UID:ben-2', 'FN:Ben Shaw', 'NOTE:Met at the market'],
  ));
  assert.equal(cardKey(again[0]), cardKey(book[0]));
  const skipping = cardsToAdd(book, again, true);
  assert.equal(skipping.same, 1);
  assert.deepEqual(skipping.add.map(c => c.name), ['Ben Shaw'], 'a Ben with a note is not the same Ben');
  const keeping = cardsToAdd(book, again, false);
  assert.equal(keeping.same, 1);
  assert.equal(keeping.add.length, 2);
});

test('gap 5: the same card twice among those imported counts as a duplicate too', () => {
  const twice = parseVcf(file(['VERSION:3.0', 'UID:z', 'FN:Zed'], ['VERSION:3.0', 'UID:z', 'FN:Zed']));
  const { add, same } = cardsToAdd([], twice, true);
  assert.equal(same, 1);
  assert.equal(add.length, 1);
});

test('gap 5: an imported card whose UID the book has already gets a UID of its own, so each stays its own contact', () => {
  const book = parseVcf(BOOK);
  const clash = parseVcf(file(['VERSION:3.0', 'UID:ann-1', 'FN:Ann Lee', 'NOTE:A different Ann'], ['VERSION:3.0', 'UID:ANN-1', 'FN:Another Ann']));
  const { add } = cardsToAdd(book, clash, true);
  assert.equal(add.length, 2);
  for (const c of add) {
    assert.notEqual(c.uid.toLowerCase(), 'ann-1');
    assert.equal(c.keep?.uid, c.uid);
  }
  assert.notEqual(add[0].uid, add[1].uid);
  const back = parseVcf(writeVcf([...book, ...add], BOOK));
  assert.equal(new Set(back.map(c => c.uid)).size, 4);
  // A UID no one has is kept as the file gave it.
  assert.equal(cardsToAdd(book, parseVcf(file(['VERSION:3.0', 'UID:fresh-9', 'FN:Fay'])), true).add[0].uid, 'fresh-9');
});

test('gap 5: a group given by an Apple group card in the imported file is kept, written in the card itself', () => {
  const apple = file(
    ['VERSION:3.0', 'UID:p-1', 'FN:Gil Rae', 'N:Rae;Gil;;;'],
    ['VERSION:3.0', 'UID:g-1', 'FN:Choir', 'X-ADDRESSBOOKSERVER-KIND:group', 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:p-1'],
  );
  const incoming = parseVcf(apple);
  assert.deepEqual(incoming[0].groups, ['Choir']);
  const book = parseVcf(BOOK);
  const { add } = cardsToAdd(book, incoming, true);
  const saved = writeVcf([...book, ...add], BOOK);
  assert.match(saved, /^CATEGORIES:Choir$/m);
  assert.deepEqual(parseVcf(saved).find(c => c.name === 'Gil Rae')?.groups, ['Choir']);
  // The same when exported on its own.
  assert.deepEqual(parseVcf(exportVcf(incoming))[0].groups, ['Choir']);
});

test('gap 5: Export writes just the contacts chosen, each as the book holds it', () => {
  const book = parseVcf(BOOK);
  const one = exportVcf([book[0]]);
  const back = parseVcf(one);
  assert.equal(back.length, 1);
  assert.equal(back[0].name, 'Ann Lee');
  assert.match(one, /^UID:ann-1$/m);
  assert.match(one, /^TEL;TYPE=CELL:07700 900123$/m);
  assert.equal(parseVcf(exportVcf(book)).length, 2);
});

test('gap 5: one person exported gets a file name from their name', () => {
  assert.equal(cardFileName('Ann Lee'), 'Ann Lee.vcf');
  assert.equal(cardFileName('A/B: "C"'), 'A B C.vcf');
  assert.equal(cardFileName('...'), 'Contact.vcf');
});
