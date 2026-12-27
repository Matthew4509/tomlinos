// W21-P1-4's siblings: Spreadsheet, Write, Photo Editor and CAD Draft gave their file window no signal, so a save that
// failed after the window was ended (End task, then End now) said "Could not save ... Try again" for a window that
// was gone. Each now passes its window's signal, as Light Notes, Light Code and Calculator do; the words themselves
// are tested in w21-p1-4-save-after-end-now.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

for (const app of ['sheet', 'write', 'photoedit', 'cad', 'editor', 'notepadpro', 'calculator']) {
  test(`W21-P1-4: ${app} gives its file window the window's signal`, () => {
    const src = readFileSync(new URL(`../src/apps/${app}.ts`, import.meta.url), 'utf8');
    const at = src.indexOf('createDocWindow');
    const call = src.indexOf('createDocWindow', at + 1);
    assert.ok(call > 0, 'no createDocWindow call');
    // The options object starts right after the call: its first lines hold the signal.
    const head = src.slice(call, call + 400);
    assert.match(head, /signal: app\.signal/, `${app}: ${head.slice(0, 200)}`);
  });
}
