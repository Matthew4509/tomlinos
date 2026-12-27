// Part fixes (L6) and siblings (L7) from the walk handoff, checked in the source where a browser is needed to see them.
// W19-P1-3: Settings' Chat vanish days and front page were read once; they are read again when another tab changes one
// and when this tab is shown again. W17-P1-3: the Panel's Today tile took up a holiday switch only at its next refresh;
// it is read again when Calendar's settings file changes. W16-P1-2 and W21-P1-4 siblings: My Projects' other writes
// check the file after a failed save before saying "try again", and say so plainly after the window was closed.
// L7: Enter on more than 10 files opened 10 with no word; it now says how many were left.
// Run: node --test test/l6-l7-part-fixes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8');

test('W19-P1-3: the vanish days and front page are read again when another tab says so, and when the tab shows again', () => {
  const s = read('src/apps/settings.ts');
  assert.match(s, /new BroadcastChannel\('tomlinos-shared-settings'\)/);
  assert.match(s, /on\(document, 'visibilitychange', \(\) => \{\s*if \(!document\.hidden\) reread\(\);/);
  assert.match(s, /rereads\.push\(readVanish\);/);
  assert.match(s, /rereads\.push\(readFront\);/);
  assert.match(s, /shared\?\.postMessage\('vanish'\);/);
  assert.match(s, /shared\?\.postMessage\('front'\);/);
});

test('W17-P1-3: the Today tile is read again when Calendar\'s settings file changes, not on every /System change', () => {
  const s = read('src/apps/panel.ts');
  assert.match(s, /SETTINGS_PATH as CALENDAR_SETTINGS/);
  assert.match(s, /p\.toLowerCase\(\) === '\/system'\)\) \{\s*void calendarSettingsChanged\(\)\.then\(changed => \{\s*if \(changed\) void refreshOverview\(\);/);
});

test('W16-P1-2 and W21-P1-4 siblings: My Projects reads the file again after a failed save, and says so after it was closed', () => {
  const s = read('src/apps/projects.ts');
  assert.match(s, /const now = await heldAfterAll\(\(\) => file\.load\(\), before, apply, landed\);/);
  assert.match(s, /const now = await heldAfterAll\(\(\) => calendar\.load\(\), before, apply\);/);
  assert.match(s, /changeProjects\(list => \[\.\.\.list, p\], list => list\.some\(x => x\.uid === p\.uid\)\)/);
  assert.match(s, /if \(!signal\.aborted\) return shell\.report\(title, error\);/);
  assert.doesNotMatch(s, /await shell\.report\('Could not save (your projects|the calendar)'/);
});

test('L7: opening more than 10 chosen items says how many were not opened', () => {
  const s = read('src/shell/foldview.ts');
  assert.doesNotMatch(s, /slice\(0, 10\)/);
  assert.match(s, /function openChosen\(\): void \{/);
  assert.match(s, / not opened\. Choose those and press Enter to open them\./);
});
