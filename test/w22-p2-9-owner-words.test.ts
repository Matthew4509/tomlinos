// W22-P2-9 (and its sibling on the System update): a person who is not the owner, calling the store's download or
// delete (or the update's install or rollback) through the API, was refused with require_admin's words, "Only the
// owner of this desktop can manage other people." Now each route says what only the owner may do there. Read from the
// routes' source: the refusal comes before anything else the route does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const route = (name: string) => readFileSync(join(root, 'server', 'api', name), 'utf8').replace(/\r\n/g, '\n');

test('W22-P2-9: the store and the update routes refuse a non-owner in their own words', () => {
  for (const [file, words] of [['apps.php', 'Only the owner of this TOMLIN OS can download apps to the server or delete them.'], ['update.php', 'Only the owner of this TOMLIN OS installs updates or goes back to an earlier version.']]) {
    const src = route(file);
    assert.ok(!src.includes('require_admin($user)'), `${file} still uses require_admin's words`);
    const refusal = src.indexOf(`if (!$owner) {\n    api_fail(403, '${words.replace(/'/g, "\\'")}');`);
    assert.ok(refusal > 0, `${file} does not refuse in its own words`);
    assert.ok(refusal < src.indexOf('confirm_identity('), `${file} asks a non-owner for the password before refusing`);
  }
});
