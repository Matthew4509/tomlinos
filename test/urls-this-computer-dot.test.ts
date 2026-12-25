// An address on this computer written with a trailing dot (localhost., name.localhost., 127.0.0.1.) or as the
// unspecified address [::] is still this computer: Mail never opens such a link from an email, and a link file never
// follows it. The browser keeps "localhost." as the host, and Chrome opens it on this computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isThisDesktop, isLocalAddress } from '../src/core/urls.ts';
import { localLink, safeLink } from '../src/apps/mail/safehtml.ts';

const THIS = ['http://localhost.:3730/api/x', 'http://LOCALHOST.:3730/', 'http://foo.localhost./', 'http://Foo.LocalHost.:8080/', 'http://127.0.0.1.:3730/', 'http://[::]:3730/', 'http://[::1]/'];

test('this computer with a trailing dot, or [::], is this computer', () => {
  for (const href of THIS) {
    assert.equal(isThisDesktop(new URL(href)), true, href);
    assert.equal(isLocalAddress(new URL(href)), true, href);
  }
});

test('Mail does not open such a link from an email (it is shown as words)', () => {
  for (const href of THIS) {
    assert.equal(safeLink(href), href);
    assert.equal(localLink(href), true, href);
  }
});

test('ordinary web addresses, with or without a trailing dot, are not this computer', () => {
  for (const href of ['https://example.com/', 'https://example.com./', 'https://localhost.example.com/', 'https://notlocalhost/']) {
    assert.equal(isThisDesktop(new URL(href)), false, href);
  }
});
