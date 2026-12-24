// Owner's decision on PIM4-P1-5: with file encryption off, Mail's "Remember the password" starts unticked, and the form
// says in plain words that a remembered password is kept readable on the server while file encryption is off. With
// encryption on, the box starts ticked as before. An account that already remembers its password is left as it is.
//   node --test test/audit4-d-mail-remember.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { rememberChoice, type MailAccount } from '../src/apps/mail/account.ts';

const account = (remember: boolean): MailAccount => ({
  name: 'Test', email: 'test@example.test', user: 'test@example.test', password: remember ? randomUUID() : '', remember,
  imap: { host: 'imap.example.test', port: 993, security: 'ssl' }, smtp: { host: 'smtp.example.test', port: 465, security: 'ssl' },
} as MailAccount);

test('PIM4-P1-5: with file encryption off, a new account does not remember the password, and the form says it would be readable', () => {
  for (const vault of ['off', 'migrating-off', undefined]) {
    const c = rememberChoice(vault, null);
    assert.equal(c.checked, false, `${vault}: ticked`);
    assert.match(c.words, /While file encryption is off, a remembered password is kept readable on the server\./);
  }
});

test('PIM4-P1-5: with file encryption on, the box starts ticked as before', () => {
  for (const vault of ['on', 'migrating-on']) {
    const c = rememberChoice(vault, null);
    assert.equal(c.checked, true, vault);
    assert.doesNotMatch(c.words, /readable/);
    assert.match(c.words, /sealed with my key/);
  }
});

test('PIM4-P1-5: an account that already remembers its password keeps it, encryption on or off; one that does not stays so', () => {
  assert.equal(rememberChoice('off', account(true)).checked, true);
  assert.equal(rememberChoice('on', account(false)).checked, false);
});

test('PIM4-P1-5: the set-up form uses that choice for its box and its words', () => {
  const src = readFileSync('src/apps/mail.ts', 'utf8');
  assert.match(src, /const choice = rememberChoice\(shell\.account\?\.user\(\)\.vault, existing\);/);
  assert.match(src, /h\('input', \{ type: 'checkbox', checked: choice\.checked \}\)/);
  assert.match(src, /remember, choice\.words\)/);
});
