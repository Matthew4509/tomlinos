// The Windows Sheets program (sheets/src-tauri) writes a save to a temporary file beside the file, then swaps it in.
// Each save has a temporary file of its own, so two saves of one file in the same program never write into the same
// one. Read from the Rust source (no Rust tools are needed to run the tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

test('SHE4-P2-7: the Windows Sheets program names each save\'s temporary file apart, not by the program\'s process alone', () => {
  const src = readFileSync(join(root, 'sheets/src-tauri/src/main.rs'), 'utf8');
  const line = /let temp = dir\.join\(format!\(([^;]*)\)\);/.exec(src)?.[1] ?? '';
  assert.ok(line, 'the temporary file line is found');
  assert.match(line, /SAVE_COUNT\.fetch_add/, `the temporary name has a number of its own per save: ${line}`);
  assert.match(src, /static SAVE_COUNT: AtomicU64/);
});

test('a workbook and a setting are synced to the disk before their temporary file is renamed over the old one (CC98)', () => {
  const src = readFileSync(join(root, 'sheets/src-tauri/src/main.rs'), 'utf8');
  assert.match(src, /fn write_synced\(path: &Path, bytes: &\[u8\]\) -> io::Result<\(\)> \{[\s\S]*?write_all\(bytes\)\?;\s*file\.sync_all\(\)/);
  assert.match(src, /write_synced\(&temp, &bytes\)/, 'the workbook temp is synced');
  assert.match(src, /write_synced\(&temp, text\.as_bytes\(\)\)\.and_then\(\|_\| fs::rename/, 'the setting temp is synced');
  assert.doesNotMatch(src, /fs::write\(/, 'no unsynced write is left before a rename');
});
