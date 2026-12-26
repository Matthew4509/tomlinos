// W22-P2-4: a store download whose answer was lost after the server had done it said "The desktop's server could not
// be reached ... try again", and the tile went back to "Download to this server". A change with no answer, or with one
// that could not be read, now says it may have been done all the same, and the App manager reads the list again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANGE_UNHEARD, unheardChange } from '../src/apps/appmanager.ts';
import { AuthFailure, UNREACHABLE, UNREADABLE } from '../src/net/fetchjson.ts';

test('W22-P2-4: no answer, or an unreadable one, is a change that may have been done; a refusal in words is not', () => {
  assert.equal(unheardChange(new AuthFailure(0, UNREACHABLE, {})), true);
  assert.equal(unheardChange(new AuthFailure(200, UNREADABLE, {})), true);
  assert.equal(unheardChange(new AuthFailure(502, 'The app could not be deleted (its folder is in use). Nothing was changed.', {})), false);
  assert.equal(unheardChange(new AuthFailure(403, 'That password is not right, so nothing was changed.', {})), false);
  assert.match(CHANGE_UNHEARD, /answer was lost on the way, so this may have been done all the same/);
});
