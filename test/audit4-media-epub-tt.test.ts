// Reader: an EPUB book is read through the page's one Trusted Types policy (src/core/inert.ts). The page requires
// Trusted Types (security-headers.json), so a plain string handed to DOMParser is refused and no book opens. Node has no
// DOM, so a stand-in DOMParser refuses plain strings the way the browser does; the real check is in the browser step
// (browser-audit4-media-epub.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipStore } from '../src/core/zip.ts';

class Trusted { value: string; constructor(value: string) { this.value = value; } toString() { return this.value; } }
const parsed: string[] = [];
let failWith: Error | null = null;
const g = globalThis as Record<string, unknown>;
g.trustedTypes = { createPolicy: (_name: string, rules: { createHTML(s: string): string }) => ({ createHTML: (s: string) => new Trusted(rules.createHTML(s)) }) };
g.DOMParser = class {
  parseFromString(input: unknown, type: string) {
    if (!(input instanceof Trusted)) throw new TypeError("Failed to execute 'parseFromString' on 'DOMParser': This document requires 'TrustedHTML' assignment.");
    if (failWith) throw failWith;
    parsed.push(type);
    // A document with no rootfile: the book then has no list of its pages (a plain-words error of the Reader's own).
    return { querySelector: () => null, getElementsByTagName: () => [], getElementsByTagNameNS: () => [] };
  }
};
const { epubToText } = await import('../src/apps/reader-epub.ts');

const book = () => {
  const enc = new TextEncoder();
  return zipStore([
    { name: 'mimetype', data: enc.encode('application/epub+zip'), modified: 0 },
    { name: 'META-INF/container.xml', data: enc.encode('<?xml version="1.0"?><container/>'), modified: 0 },
  ]);
};

test('MED4-P0-5: the EPUB reader parses through the Trusted Types policy, so the page does not refuse it', async () => {
  parsed.length = 0;
  failWith = null;
  await assert.rejects(epubToText(book(), 'Book'), { message: 'This EPUB book has no list of its pages.' });
  assert.deepEqual(parsed, ['application/xml'], 'the contents file was parsed as XML through the policy');
  const src = readFileSync(new URL('../src/apps/reader-epub.ts', import.meta.url), 'utf8');
  assert.ok(!/new DOMParser\(\)/.test(src), 'reader-epub.ts makes no DOMParser of its own (the one in src/core/inert.ts goes through the policy)');
});

test('MED4-P0-5: a fault inside the browser is shown in plain words; its technical text goes to the console only', async () => {
  failWith = new TypeError("Failed to execute 'parseFromString' on 'DOMParser': something technical");
  const logged: unknown[] = [];
  const keep = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    await assert.rejects(epubToText(book(), 'Book'), (error: Error) => {
      assert.ok(!/parseFromString|DOMParser|TrustedHTML|technical/.test(error.message), `technical text shown: ${error.message}`);
      assert.match(error.message, /could not be read/);
      return true;
    });
  } finally {
    console.error = keep;
    failWith = null;
  }
  assert.ok(logged.some(args => (args as unknown[]).some(a => String(a).includes('something technical'))), 'the technical text is kept in the console');
});
