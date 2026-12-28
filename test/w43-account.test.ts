// My account: "I have kept them somewhere safe" takes new two-step recovery codes off the screen. The codes panel is
// drawn afresh while the codes are not yet kept, so it is never carried over as an open form. Built on a stand-in page
// (test/dom-stand-in.ts). Run: node --test test/w43-account.test.ts
import { StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
page.HTMLElement ??= StandInElement;

test('W43-P1-1: the recovery codes panel is not kept over a redraw, a half-typed form still is', async () => {
  const { h } = await import('../src/core/dom.ts');
  const { openForms, putBackForms } = await import('../src/apps/account.ts');
  const draw = () => h('div', {}, h('div', { class: 'acct-page' },
    h('h2', { class: 'acct-title' }, 'Sign-in options'),
    h('section', { class: 'acct-section' }, h('h2', { class: 'set-h' }, 'Two-step sign-in')),
    h('section', { class: 'acct-section' }, h('h2', { class: 'set-h' }, 'PIN'))));
  const before = draw();
  const codes = h('div', { class: 'acct-form acct-recovery' }, h('ol', { class: 'acct-codes' }, h('li', {}, 'abcd-efgh')));
  before.querySelector('.acct-page')!.children[1].append(codes);
  const pin = h('form', { class: 'acct-form' }, h('input', { type: 'password', class: 'field' }));
  before.querySelector('.acct-page')!.children[2].append(pin);
  const open = openForms(before);
  assert.deepEqual(open.map(o => o.title), ['PIN']);
  // The drawing after "I have kept them": its two-step tile has no codes panel of its own, and none is put back.
  const after = draw();
  putBackForms(after, open);
  assert.equal(after.querySelector('.acct-recovery'), null);
  assert.equal(after.querySelector('.acct-page')!.children[2].children[1], pin);
});
