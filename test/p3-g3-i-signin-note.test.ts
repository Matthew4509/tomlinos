// L7: a tab already showing the sign-in screen after a sign-out ("You have signed out.", or "You were signed out in
// another tab") kept that note when another tab then signed in as someone else: the page's sign-out was already under
// way, so the second word on the session (OTHER_PERSON, from the other tab) was dropped. The sign-in screen now hands
// back a way to change its note, and the page's sign-out uses it for any later word while the screen shows (or keeps
// that word for the screen when it comes before the screen shows). Nothing is saved either way; only the words change.
// The screen is built on a stand-in page (test/dom-stand-in.ts); the page's own sign-out (main.ts) is checked in its source.
// Run: node --test test/p3-g3-i-signin-note.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = globalThis as Record<string, unknown>;
page.location ??= { hash: '', pathname: '/', search: '', href: 'http://localhost/' };
page.history ??= { replaceState() {} };
// The screen's heading looks for the page's icon set once; the stand-in page answers from its own tree.
const doc = standInDocument as unknown as Record<string, unknown>;
doc.querySelector ??= (sel: string) => standInDocument.documentElement.querySelector(sel);

const { signIn } = await import('../src/auth/gate.ts');
const { OTHER_PERSON } = await import('../src/net/fetchjson.ts');
type Api = Parameters<typeof signIn>[1];

const textOf = (el: { textContent: string }) => el.textContent;
type Setter = (text: string) => void;

test('L7: the sign-in screen\'s note can be changed while it shows, and says the latest', async () => {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const got: { set?: Setter } = {};
  // The screen asks nothing of the server until a form is sent.
  void signIn(host as unknown as HTMLElement, {} as Api, { signedIn: false, front: 'signin' }, 'You have signed out.', s => (got.set = s));
  assert.match(textOf(host), /You have signed out\./);
  assert.ok(got.set, 'the screen hands back a way to change its note');
  got.set(OTHER_PERSON);
  const shown = textOf(host);
  assert.ok(shown.includes(OTHER_PERSON), shown.slice(0, 300));
  assert.doesNotMatch(shown, /You have signed out\./);
});

test('L7: with no note at first, a later one is put under the heading', async () => {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const got: { set?: Setter } = {};
  void signIn(host as unknown as HTMLElement, {} as Api, { signedIn: false, front: 'signin' }, '', s => (got.set = s));
  assert.ok(got.set);
  assert.doesNotMatch(textOf(host), /signed in as someone else/);
  got.set(OTHER_PERSON);
  assert.ok(textOf(host).includes(OTHER_PERSON));
});

test('L7: a sign-out already under way passes a later word to the screen instead of dropping it', () => {
  const src = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const at = src.indexOf('signOut: message => {');
  const head = src.slice(at, src.indexOf('asking ??= (async () => {', at));
  assert.match(head, /if \(asking && message\) \{\s*if \(renote\) renote\(message\);\s*else laterNote = message;/);
  const body = src.slice(at, src.indexOf('stopRetry();', src.indexOf('await signIn(', at)));
  assert.match(body, /await signIn\([^\n]*laterNote \?\? \(other \? OTHER_PERSON : message \?\? said\), set => \(renote = set\)\)/);
});
