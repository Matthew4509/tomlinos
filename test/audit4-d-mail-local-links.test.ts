// Owner's decision on PIM4-P2-5: Mail does not open a link in an email to this desktop or the local network
// (localhost, 127.x, ::1, 10.x, 172.16-31.x, 192.168.x, 169.254.x, .local). It reuses the link files' check
// (isThisDesktop in link.ts, with the local network beside it); clicking such a link says why in plain words and offers
// "Copy link". The DOM steps (safeHtml, the click) run in the browser; here the check itself and the wiring.
//   node --test test/audit4-d-mail-local-links.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isLocalAddress, isThisDesktop, linkTarget } from '../src/core/urls.ts';
import { LOCAL_LINK_WORDS, localLink } from '../src/apps/mail/safehtml.ts';

test('PIM4-P2-5: links to this desktop and the local network are found, in every way of writing them', () => {
  for (const href of ['http://localhost/api/session', 'http://app.localhost:3000/', 'http://127.0.0.1:8080/x', 'https://127.1.2.3/', 'http://[::1]/',
    'http://10.0.0.1/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/admin', 'http://169.254.169.254/latest/meta-data/',
    'http://router.local/', 'http://ROUTER.LOCAL./', 'http://3232235777/', 'http://0xC0A80101/', 'http://[::ffff:192.168.1.1]/', 'http://[::ffff:10.1.2.3]/',
    'http://user:pw@192.168.0.10/', 'http://0.0.0.0/']) {
    assert.equal(localLink(href), true, href);
  }
});

test('PIM4-P2-5: links out on the web are still opened as before', () => {
  for (const href of ['https://example.com/', 'http://172.15.0.1/', 'http://172.32.0.1/', 'http://11.0.0.1/', 'http://192.169.1.1/', 'https://local.example.com/',
    'https://my.localhost.example/', 'http://169.255.0.1/', 'http://[2001:db8::1]/', 'mailto:someone@example.com', 'not a link']) {
    assert.equal(localLink(href), false, href);
  }
});

test('PIM4-P2-5: the check is the link files\' own, not a second one: everything link files refuse, Mail refuses too', () => {
  for (const href of ['http://localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://0.0.0.0/', 'http://[::ffff:127.0.0.1]/']) {
    assert.equal(isThisDesktop(new URL(href)), true, href);
    assert.equal(isLocalAddress(new URL(href)), true, href);
    assert.equal(linkTarget(`URL=${href}`), null, `${href}: link files refuse it`);
  }
  const safe = readFileSync('src/apps/mail/safehtml.ts', 'utf8');
  assert.match(safe, /import \{ isLocalAddress, webAddress \} from '\.\.\/\.\.\/core\/urls\.ts';/);
  assert.match(readFileSync('src/core/urls.ts', 'utf8'), /export function isLocalAddress\(url: URL\): boolean \{\r?\n {2}if \(isThisDesktop\(url\)\) return true;/);
});

test('PIM4-P2-5: the words say why in plain words, and Mail shows such links (HTML and plain text) as words with "Copy link"', () => {
  assert.equal(LOCAL_LINK_WORDS, 'A link in an email to this computer or your home network is not opened, to keep them safe.');
  const safe = readFileSync('src/apps/mail/safehtml.ts', 'utf8');
  assert.match(safe, /const out = local && linked \? localLinkElement\(doc, linked\)/, 'an HTML mail link is made into words with no href');
  assert.doesNotMatch(safe.slice(safe.indexOf('export function localLinkElement'), safe.indexOf('export interface SafeResult')), /'href'/);
  const mail = readFileSync('src/apps/mail.ts', 'utf8');
  assert.match(mail, /const a = localLink\(m\[0\]\) \? localLinkElement\(document, m\[0\]\)/, 'a plain-text link likewise');
  assert.match(mail, /buttons: \[\{ label: 'Copy link', value: true \}, \{ label: 'Close', value: false, primary: true \}\]/);
  assert.match(mail, /if \(refuseLocal\(e\)\) return;/);
});

test('IPv6 unique-local (fc00::/7), IPv6 link-local (fe80::/10) and carrier-grade NAT (100.64.0.0/10) are local too', () => {
  for (const href of ['http://[fe80::1]/', 'http://[FE80::1]:8080/', 'http://[febf:ffff::1]/', 'http://[fd12:3456::1]/', 'http://[fc00::]/', 'http://[fdff:ffff::ffff]/',
    'http://100.64.0.1/', 'http://100.127.255.255/', 'http://[::ffff:100.64.1.1]/', 'http://[::ffff:100.100.0.1]/']) {
    assert.equal(localLink(href), true, href);
    assert.equal(isLocalAddress(new URL(href)), true, href);
  }
  // Just outside each range, and look-alikes that are ordinary web addresses.
  for (const href of ['http://[fec0::1]/', 'http://[fe7f::1]/', 'http://[fbff::1]/', 'http://[fe00::1]/', 'http://[fc::1]/', 'http://[::fc00:1]/',
    'http://100.63.255.255/', 'http://100.128.0.1/', 'http://[::ffff:100.128.0.1]/', 'https://fd12.example.com/', 'https://fe80.example/']) {
    assert.equal(localLink(href), false, href);
  }
});
