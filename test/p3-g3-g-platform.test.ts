// The unlock form (unlockForm in src/auth/gate.ts) is one form for the page-load unlock and the lock screen: the PIN box
// sends itself at the fourth figure and keeps figures only, the password comes with the two-step box when that is on,
// "Use my..." shows only for a person with a PIN, the main button is greyed until the try settles, and each caller's
// words, PIN pattern and try are its own. Built on the stand-in page (test/dom-stand-in.ts).
// Run: node --test test/p3-g3-g-platform.test.ts
import { StandInElement } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
for (const name of ['Node', 'Element', 'HTMLElement']) page[name] ??= StandInElement;
const proto = StandInElement.prototype as unknown as Record<string, unknown>;
proto.requestSubmit ??= function (this: StandInElement) {
  this.dispatchEvent(new Event('submit'));
};
Object.defineProperty(StandInElement.prototype, 'value', {
  get(this: { typed?: string }) { return this.typed ?? ''; },
  set(this: { typed?: string }, v: string) { this.typed = v; },
  configurable: true,
});
const { unlockForm } = await import('../src/auth/gate.ts');
type Typed = import('../src/auth/gate.ts').UnlockTyped;

const words = { go: 'Unlock', other: 'Use my password', pin: 'PIN', password: 'Password' };
const settle = () => new Promise(r => setTimeout(r, 0));
const buttons = (form: StandInElement) => form.querySelectorAll('button').map(b => b.textContent);

test('the PIN box keeps figures only and sends itself at the fourth; the button is greyed until the try settles', async () => {
  const tried: Typed[] = [];
  let done!: () => void;
  const { form } = unlockForm({ signal: new AbortController().signal, withPin: true, hasPin: true, totp: false, message: 'Wrong PIN.', words, pinPattern: '[0-9]*',
    attempt: typed => {
      tried.push(typed);
      return new Promise<void>(r => (done = r));
    }, onOther: () => {}, onSignOut: () => {} });
  const f = form as unknown as StandInElement;
  const pin = f.querySelector('input') as unknown as HTMLInputElement & StandInElement;
  assert.equal(pin.getAttribute('pattern'), '[0-9]*');
  assert.equal(pin.getAttribute('maxlength'), '4');
  assert.equal(f.querySelector('.gate-problem')!.textContent, 'Wrong PIN.');
  assert.deepEqual(buttons(f), ['Use my password', 'Sign out', 'Unlock']);
  pin.value = '12a';
  pin.dispatchEvent(new Event('input'));
  assert.equal(tried.length, 0);
  pin.value = '12a34';
  pin.dispatchEvent(new Event('input'));
  assert.deepEqual(tried, [{ pin: '1234' }]);
  const go = f.querySelector('.gate-go') as unknown as HTMLButtonElement;
  assert.equal(go.disabled, true, 'greyed while trying');
  done();
  await settle();
  assert.equal(go.disabled, false);
});

test('the password with the two-step box; no PIN, no "Use my..."; a caller with no pattern gets none', async () => {
  const tried: Typed[] = [];
  let other = 0;
  let out = 0;
  const { form } = unlockForm({ signal: new AbortController().signal, withPin: false, hasPin: false, totp: true, message: '', words: { ...words, password: 'Staff code' },
    attempt: async typed => void tried.push(typed), onOther: () => other++, onSignOut: () => out++ });
  const f = form as unknown as StandInElement;
  assert.equal(f.querySelector('.lock-pin'), null);
  assert.match(f.textContent, /Staff code/);
  assert.match(f.textContent, /Two-step code \(or a recovery code\)/);
  assert.deepEqual(buttons(f), ['Show', 'Sign out', 'Unlock']);
  const [pass, code] = f.querySelectorAll('input') as unknown as Array<HTMLInputElement>;
  assert.equal(pass.getAttribute('autocomplete'), 'current-password');
  assert.equal(code.getAttribute('autocomplete'), 'one-time-code');
  pass.value = 'secret';
  code.value = ' 123456 ';
  f.dispatchEvent(new Event('submit'));
  assert.deepEqual(tried, [{ password: 'secret', code: '123456' }]);
  f.querySelectorAll('button').find(b => b.textContent === 'Sign out')!.click();
  assert.equal(out, 1);
  assert.equal(other, 0);
  const pinForm = unlockForm({ signal: new AbortController().signal, withPin: true, hasPin: true, totp: false, message: '', words, attempt: async () => {}, onOther: () => other++, onSignOut: () => {} }).form as unknown as StandInElement;
  assert.equal(pinForm.querySelector('input')!.getAttribute('pattern'), null, 'the page-load unlock has no pattern, as before');
  pinForm.querySelectorAll('button').find(b => b.textContent === 'Use my password')!.click();
  assert.equal(other, 1);
});
