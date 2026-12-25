// Walk W1 (December 2026) of the desktop: faults found, each failing before its fix. Built on the stand-in page
// (test/dom-stand-in.ts).
// Run: node --test test/walk-w1-desktop.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
page.Element ??= StandInElement;
page.HTMLElement ??= StandInElement;
for (const prop of ['value', 'checked']) {
  Object.defineProperty(StandInElement.prototype, prop, {
    get(this: Record<string, unknown>) { return this[`_${prop}`] ?? (prop === 'value' ? '' : false); },
    set(this: Record<string, unknown>, v: unknown) { this[`_${prop}`] = v; },
    configurable: true,
  });
}

const { LockScreen } = await import('../src/auth/lock.ts');

const key = (target: StandInElement, name: string) => {
  const event = new Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'key', { value: name });
  target.dispatchEvent(event);
  return event;
};

test('W1-P1-1: Escape closes the Reader screensaver\'s "Log in for more" box back to the book, as Cancel does', () => {
  const root = standInDocument.createElement('div');
  standInDocument.body.append(root);
  const lock = new LockScreen({
    root: root as unknown as HTMLElement,
    shell: {} as never,
    api: null,
    user: () => ({ name: 'owner' }) as never,
    settings: () => ({ look: 'default' }) as never,
    signedOut: () => {},
  });
  const inner = lock as unknown as { newView(): AbortSignal; drawReaderLogin(message: string): void; phase: string };
  inner.newView();
  inner.phase = 'saver';
  inner.drawReaderLogin('');
  const form = root.querySelector('.reader-login')!;
  assert.ok(form, 'the box is up');
  assert.equal(inner.phase, 'prompt');
  key(form, 'Escape');
  assert.equal(root.querySelector('.reader-login'), null, 'the box is still up after Escape');
  assert.equal(inner.phase, 'saver');
});

test('W1-P2-1: after signing in with the sign-in front, the tab says TOMLIN OS, not the page file\'s own title ("Reader")', async () => {
  // The page's file is titled "Reader" for the reader front; signIn put that title back on the signed-in desktop.
  page.location ??= { hash: '', pathname: '/', search: '' };
  const doc = standInDocument as unknown as { title: string };
  doc.title = 'Reader';
  const d = standInDocument as unknown as { querySelector?: (s: string) => unknown };
  d.querySelector ??= (s: string) => standInDocument.body.querySelector(s);
  const { signIn } = await import('../src/auth/gate.ts');
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const api = { setup: async () => ({ signedIn: true }) };
  const signedIn = signIn(host as unknown as HTMLElement, api as never, { setup: true, front: 'signin' } as never);
  assert.equal(doc.title, 'TOMLIN OS - Set up this desktop');
  const form = host.querySelector('form')!;
  const submit = new Event('submit', { cancelable: true });
  form.dispatchEvent(submit);
  await signedIn;
  assert.equal(doc.title, 'TOMLIN OS');
});
