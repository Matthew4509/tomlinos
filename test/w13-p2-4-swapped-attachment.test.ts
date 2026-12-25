// W13-P2-4: after a send whose answer was lost, a file swapped for another of the same name, type and size is a new
// message, so Send again really sends it (a new send id), instead of being answered "Sent" with the old file.
// Run: node --test test/w13-p2-4-swapped-attachment.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

void standInDocument;
const { SendIds, sendKey } = await import('../src/apps/mail/compose.ts');

test('W13-P2-4: the same message gets the same id, and a swapped file of the same name and size a new one', () => {
  const fields = [['zed@example.org'], [], [], {}, 'Plans', 'See the plan.', '', ''];
  const first = [{ name: 'plan.txt', type: 'text/plain', data: new TextEncoder().encode('version one') }];
  const again = [{ name: 'plan.txt', type: 'text/plain', data: new TextEncoder().encode('version one') }];
  const swapped = [{ name: 'plan.txt', type: 'text/plain', data: new TextEncoder().encode('version two') }];
  const ids = new SendIds();
  const id = ids.idFor(sendKey(fields, first));
  assert.equal(ids.idFor(sendKey(fields, again)), id, 'unchanged: the same id, so the server never sends it twice');
  assert.notEqual(ids.idFor(sendKey(fields, swapped)), id, 'swapped bytes: a new id, so it is sent');
});
