// W26-P2-1: an EPUB whose contents list (the OPF file) cannot be parsed (an entity the browser refuses to expand, or
// markup cut short) was said to have "no text ... it may be locked or only pictures". Now the reason given is that
// its list of pages is damaged. Node has no DOM: a stand-in DOMParser marks a contents list holding "<!DOCTYPE" as one
// that did not parse, as the browser does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipDeflate } from '../src/core/zip.ts';

const el = (attrs: Record<string, string>) => ({ getAttribute: (name: string) => attrs[name] ?? null });
(globalThis as Record<string, unknown>).DOMParser = class {
  parseFromString(input: string) {
    if (input.includes('<container')) return { querySelector: () => el({ 'full-path': 'OEBPS/content.opf' }), getElementsByTagName: () => [], getElementsByTagNameNS: () => [] };
    const failed = input.includes('<!DOCTYPE');
    return { querySelector: () => null, getElementsByTagName: (n: string) => (n === 'parsererror' && failed ? [{}] : []), getElementsByTagNameNS: () => [] };
  }
};
const { epubToText } = await import('../src/apps/reader-epub.ts');
const enc = new TextEncoder();

test('W26-P2-1: a contents list that does not parse is called damaged, not locked or only pictures', async () => {
  const book = (opf: string) => zipDeflate([
    { name: 'META-INF/container.xml', data: enc.encode('<container><rootfile full-path="OEBPS/content.opf"/></container>'), modified: 0 },
    { name: 'OEBPS/content.opf', data: enc.encode(opf), modified: 0 },
  ]);
  await assert.rejects(epubToText(await book('<!DOCTYPE package [<!ENTITY a "&b;">]><package>&a;</package>'), 'Laughs'), /list of its pages is damaged/);
  // A list that parses but names no pages with text keeps the old reason.
  await assert.rejects(epubToText(await book('<package></package>'), 'Empty'), /no text the Reader can show/);
});
