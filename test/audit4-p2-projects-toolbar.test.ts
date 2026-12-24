// My Projects, audit round 4 (TLS4-P2-4): the toolbar is small pictures from the shared set, not text buttons. Each
// button keeps its name and a tooltip in words, and whatever it does is also on the menu bar.
// Run: node --test test/audit4-p2-projects-toolbar.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishedToolLabel, projectsBar, type ProjectsView } from '../src/apps/projects.ts';
import { toolTip, type BarItem, type BarMenu, type ToolButton, type ToolEntry } from '../src/shell/menubar.ts';
import { isToolIconId } from '../src/shell/toolicons.ts';

const VIEWS: ProjectsView[] = [
  { kind: 'list' },
  { kind: 'finished' },
  { kind: 'settings' },
  { kind: 'project', uid: 'a', from: 'list' },
  { kind: 'project', uid: 'b', from: 'finished' },
];

/** The bar for one view, with each action written down as a word instead of done. */
function barFor(view: ProjectsView) {
  const calls: string[] = [];
  const bar = projectsBar({
    view: () => view,
    finishedCount: () => 3,
    addProject: () => calls.push('add'),
    appointment: () => calls.push('appointment'),
    go: v => calls.push(`go:${v.kind}`),
    close: () => calls.push('close'),
  });
  return { bar, calls };
}

const isButton = (e: ToolEntry): e is ToolButton => typeof e === 'object' && 'action' in e;
const items = (m: BarMenu): BarItem[] => (typeof m.items === 'function' ? m.items() : m.items);

test('TLS4-P2-4: every toolbar button is a picture from the shared set, with its name and a tooltip in words', () => {
  const { bar } = barFor({ kind: 'list' });
  const buttons = bar.tools.filter(isButton);
  assert.deepEqual(buttons.map(b => b.id), ['add', 'appointment', 'finished', 'settings']);
  for (const b of buttons) {
    assert.ok(b.icon && isToolIconId(b.icon), `${b.id} has a picture from toolicons.ts`);
    assert.ok(b.label.trim().length > 0, `${b.id} has a name`);
    assert.ok(/[a-z]/i.test(toolTip(b.label, b.shortcut)), `${b.id} has a tooltip in words`);
    assert.ok(!/[⚙★]/.test(b.label), `${b.id}: the picture is the icon, not a symbol in the name`);
  }
  // The old words are kept as the names.
  assert.deepEqual(buttons.map(b => b.label), ['Add project', 'Appointment', 'Finished (3)', 'Settings']);
});

test('TLS4-P2-4: whatever a toolbar button does, in every view, a menu item does too', () => {
  for (const view of VIEWS) {
    const { bar, calls } = barFor(view);
    const menuDoes = new Set<string>();
    for (const m of bar.menus) {
      for (const it of items(m)) {
        if (!it.action || (it.shown && !it.shown()) || (it.enabled && !it.enabled())) continue;
        calls.length = 0;
        it.action();
        menuDoes.add(calls.join());
      }
    }
    for (const b of bar.tools.filter(isButton)) {
      calls.length = 0;
      b.action();
      assert.ok(calls.length === 1 && menuDoes.has(calls[0]), `${view.kind}: the ${b.id} button (${calls.join()}) is also on the menu bar`);
    }
  }
});

test('TLS4-P2-4: the Finished button says how many are finished, or that it goes back, and shows when it is pressed', () => {
  assert.equal(finishedToolLabel({ kind: 'list' }, 3), 'Finished (3)');
  assert.equal(finishedToolLabel({ kind: 'settings' }, 0), 'Finished (0)');
  assert.equal(finishedToolLabel({ kind: 'finished' }, 3), 'Back to projects');
  const pressed = (view: ProjectsView, id: string) => barFor(view).bar.tools.filter(isButton).find(b => b.id === id)!.pressed!();
  assert.equal(pressed({ kind: 'finished' }, 'finished'), true);
  assert.equal(pressed({ kind: 'list' }, 'finished'), false);
  assert.equal(pressed({ kind: 'settings' }, 'settings'), true);
  assert.equal(pressed({ kind: 'list' }, 'settings'), false);
  // The menu names the count too, as the picture cannot.
  const view = barFor({ kind: 'list' }).bar.menus.find(m => m.label === 'View')!;
  assert.ok(items(view).some(it => it.label === 'Finished projects (3)'));
});
