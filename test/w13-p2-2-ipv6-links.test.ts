// W13-P2-2 (Mail walk): a web address with an IPv6 host in plain-text mail is found whole, not cut at its first "]".
// Run: node --test test/w13-p2-2-ipv6-links.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linksIn } from '../src/apps/mail.ts';

test('W13-P2-2: http://[fe80::1]/ in plain text is one link, whole; ordinary links still end where they did', () => {
  assert.deepEqual(linksIn('see http://[fe80::1]/ now'), ['http://[fe80::1]/']);
  assert.deepEqual(linksIn('at https://[2001:db8::7]:8443/a?b=1, then'), ['https://[2001:db8::7]:8443/a?b=1,']);
  assert.deepEqual(linksIn('(https://example.com/x) and [https://example.org/y]'), ['https://example.com/x', 'https://example.org/y']);
  assert.deepEqual(linksIn('just http://[fe80::1]'), ['http://[fe80::1]']);
});
