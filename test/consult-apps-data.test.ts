// App faults of the consultant audit that lost work or weakened a key: new two-step recovery codes went with any redraw
// or the window's close, unasked (CA82); Cancel stayed live while a contact or an event was saving, so a failed save
// lost the typing (CA73); Mailbox settings took the whole window from a message being written (CA6); Planetziods' New
// game replaced the saved match unasked (CB120); the Tomlin link's private half was made extractable (CB72).
// Run: node --test test/consult-apps-data.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codeKeys, joinCodes, webAsk } from '../src/apps/tomlin/crypto.ts';

const read = (f: string) => readFileSync(new URL(`../src/apps/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (src: string, a: string, b: string) => {
  const at = src.indexOf(a);
  assert.ok(at >= 0, a);
  const end = src.indexOf(b, at + a.length);
  assert.ok(end > at, b);
  return src.slice(at, end);
};

test('CA82: new recovery codes stay on screen through redraws, and closing the window asks first', () => {
  const src = read('account.ts');
  const close = between(src, 'app.onClose(async () => {', '\n    });');
  assert.match(close, /if \(this\.codesShown\) return this\.app\.shell\.dialogs\.confirm\(/);
  const show = between(src, 'private showRecovery(', '\n  }');
  assert.match(show, /this\.codesShown = codes;\s+this\.draw\(\);/);
  const twoStep = between(src, 'private twoStepSection(', 'private showSetup(');
  assert.match(twoStep, /if \(this\.codesShown\) box\.append\(this\.codesPanel\(this\.codesShown\)\);/);
  const panel = between(src, 'private codesPanel(', '\n  }\n');
  assert.match(panel, /this\.codesShown = null;\s+this\.draw\(\);/, 'only "I have kept them" lets them go');
});

test('CA73: Cancel is turned off while a contact or an event is being saved', () => {
  assert.match(read('contacts.ts'), /\}, \[saveBtn, del, cancel\], card\)\) \{/);
  assert.match(read('calendar.ts'), /\}, \[saveBtn, del, cancel\], side\)\)\) return;/);
});

test('CA6: Mailbox settings, from the menu or the refused-password question, asks about a message being written first', () => {
  const src = read('mail.ts');
  assert.match(src, /label: 'Mailbox settings\.\.\.', action: async \(\) => \{\n\s+if \(\(await leaveCompose\(\)\) && !signal\.aborted\) setup\(app, acct\);/);
  assert.match(src, /ok: 'Mail settings' \}\) && \(await leaveCompose\(\)\) && !signal\.aborted\) setup\(app, acct\);/);
  // No other way into the settings from the mail view skips it.
  const run = src.slice(src.indexOf('async function run('));
  assert.equal(run.split('setup(app, acct)').length - 1, 2);
});

test('CB120: New game asks before it replaces a saved match', () => {
  const start = between(read('planetziods.ts'), "on(start, 'click', async () => {", 'newGame({');
  assert.match(start, /if \(saved && !\(await app\.shell\.dialogs\.confirm\(\{ title: 'New game', text: `This replaces your saved match \(turn \$\{saved\.turn\}\)/);
  assert.match(start, /if \(signal\.aborted\) return;/);
});

test('CB72: the private half of the link key cannot be exported; the public half still is', async () => {
  const { ask, priv } = await webAsk(await codeKeys(joinCodes('ABCDEFGHJKMNPQRS', 'TUVWXYZ234567892')), 'Sam');
  assert.equal(priv.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('pkcs8', priv));
  assert.equal(ask.pub.length, 87);
});
