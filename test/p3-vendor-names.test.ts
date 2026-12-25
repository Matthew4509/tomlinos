// The type files for the vendored ProseMirror and CodeMirror bundles list exactly the names each bundle exports, so a
// name used in Write or Light Code that the bundle does not have is a type error. Run: node --test test/p3-vendor-names.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
/** The names an entry.js exports (`export { a, b as c } from '...'`). */
const exported = (src: string) => [...src.matchAll(/export\s*\{([^}]*)\}/g)].flatMap(m => m[1].split(',').map(p => p.trim()).filter(Boolean).map(p => p.split(' as ').pop()!.trim()));
/** The names a type file lists (`'name'` in its Name union). */
const listed = (src: string) => [...src.slice(src.indexOf('Name =')).matchAll(/'([A-Za-z0-9_$]+)'/g)].map(m => m[1]);

for (const [entry, types] of [['vendor-src/prosemirror/entry.js', 'src/apps/write/prosemirror-types.ts'], ['vendor-src/codemirror/entry.js', 'src/apps/notepadpro/codemirror-types.ts']]) {
  test(`${types} lists exactly what ${entry} exports`, () => {
    const want = exported(read(entry));
    assert.ok(want.length > 20, 'the entry exports were read');
    assert.deepEqual([...listed(read(types))].sort(), [...want].sort());
  });
}
