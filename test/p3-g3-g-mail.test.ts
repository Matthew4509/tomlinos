// Mail's message list keeps each message's row while it is listed (src/apps/mail.ts, mailRowEl and paintRow): picking,
// reading or flagging a message changes only what changed in its row, so the row is the same element before and after
// (it keeps the keyboard, a screen reader is not read the whole list again, a double-click lands on one row), and the
// double-click on a draft is a plain "dblclick" again. Built on the stand-in page (test/dom-stand-in.ts).
// Run: node --test test/p3-g3-g-mail.test.ts
import { StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = globalThis as Record<string, unknown>;
for (const name of ['Node', 'Element', 'HTMLElement']) page[name] ??= StandInElement;
const { mailRowEl, paintRow } = await import('../src/apps/mail.ts');

const msg = { seen: false, flagged: false, attachment: false, subject: 'Hello' };

test('a row is painted in place: picked, read and flagged change its look, not the element', () => {
  let chose = 0;
  const row = mailRowEl(7, () => chose++, new AbortController().signal);
  const el = row.el as unknown as StandInElement;
  paintRow(row, msg, false, 'Sam', '10:00');
  assert.ok(el.classList.contains('unread'));
  assert.equal(el.getAttribute('aria-selected'), 'false');
  assert.equal(el.getAttribute('data-uid'), '7');
  assert.equal(el.textContent, 'Sam10:00Hello');
  const subject = row.sub.querySelector('.mail-subj');
  paintRow(row, { ...msg, seen: true }, true, 'Sam', '10:00');
  assert.ok(!el.classList.contains('unread') && el.classList.contains('on'));
  assert.equal(el.getAttribute('aria-selected'), 'true');
  assert.equal(row.sub.querySelector('.mail-subj'), subject, 'the second line was not drawn again');
  paintRow(row, { ...msg, seen: true, flagged: true, attachment: true }, true, 'Sam', '10:00');
  assert.equal(row.sub.querySelector('.mail-flag')!.textContent, '★');
  assert.equal(row.sub.children.length, 3);
  el.click();
  assert.equal(chose, 1, 'a click picks it');
});

test('the double-click on a draft is heard as one, with no second-click workaround', () => {
  const src = readFileSync(new URL('../src/apps/mail.ts', import.meta.url), 'utf8');
  assert.match(src, /on\(list, 'dblclick', /);
  assert.doesNotMatch(src, /e\.detail === 2/);
  assert.doesNotMatch(src, /list\.replaceChildren\(\.\.\.rows\.map/, 'the list is not built again on every change');
});
