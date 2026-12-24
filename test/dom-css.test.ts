// css() in src/core/dom.ts adds "px" to a bare number unless the property takes plain numbers. A property missing from
// that list gets "700px", which the browser drops without a word (Sheet's rule preview never showed bold).
// Run: node --test test/dom-css.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { css } from '../src/core/dom.ts';

function fakeElement() {
  const set = new Map<string, string>();
  const el = { style: { setProperty: (n: string, v: string) => set.set(n, v), removeProperty: (n: string) => set.delete(n) } };
  return { el: el as unknown as HTMLElement, set };
}

test('numbers for properties that take plain numbers are written without "px"', () => {
  const { el, set } = fakeElement();
  css(el, { 'font-weight': 700, zoom: 1.5, 'column-count': 2, 'fill-opacity': 0.5, 'stroke-opacity': 0.5, 'aspect-ratio': 2, 'animation-iteration-count': 3, opacity: 0.4 });
  assert.equal(set.get('font-weight'), '700');
  assert.equal(set.get('zoom'), '1.5');
  assert.equal(set.get('column-count'), '2');
  assert.equal(set.get('fill-opacity'), '0.5');
  assert.equal(set.get('stroke-opacity'), '0.5');
  assert.equal(set.get('aspect-ratio'), '2');
  assert.equal(set.get('animation-iteration-count'), '3');
  assert.equal(set.get('opacity'), '0.4');
});

test('lengths still get "px", and strings are left as they are', () => {
  const { el, set } = fakeElement();
  css(el, { left: 12, width: 0, 'font-weight': 'bold', gap: 4 });
  assert.equal(set.get('left'), '12px');
  assert.equal(set.get('width'), '0px');
  assert.equal(set.get('gap'), '4px');
  assert.equal(set.get('font-weight'), 'bold');
});
