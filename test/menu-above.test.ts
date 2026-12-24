// A menu asked to open above a point (CAD Draft's layer list, from its status bar) puts its own bottom edge there,
// measured once it is drawn, instead of the caller guessing how tall its rows are. Built on the stand-in page
// (test/dom-stand-in.ts), where every element measures 20 px tall.
// Run: node --test test/menu-above.test.ts
import { standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { MenuLayer } = await import('../src/shell/menu.ts');

function opened(above: boolean, y: number): string | undefined {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const menus = new MenuLayer(host as unknown as HTMLElement);
  menus.show([{ label: 'Geometry', action: () => {} }, { label: 'Text', action: () => {} }], 10, y, above ? { above } : {});
  const menu = host.children[0].children[0] as unknown as { style: { props: Map<string, string> } };
  const top = menu.style.props.get('top');
  menus.close(false);
  return top;
}

test('a menu opened above a point ends at it; one opened below starts at it', () => {
  assert.equal(opened(false, 300), '300px');
  assert.equal(opened(true, 300), '280px', 'its 20 px height is taken off');
  assert.equal(opened(true, 10), '4px', 'and it never goes off the top of the screen');
});
