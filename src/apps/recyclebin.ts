// The Recycle Bin window: what was deleted, where from and when. Restore puts items back; Delete forever and
// Empty ask first and say plainly that they cannot be undone.
import { h, on } from '../core/dom.ts';
import { formatDate, formatSize, plural } from '../core/format.ts';
import { icon } from '../shell/icons.ts';
import { fileTypeOf } from '../shell/filetypes.ts';
import { bindContextMenu } from '../shell/menu.ts';
import { coalesced } from '../shell/coalesce.ts';
import { selectableList } from '../shell/selectable.ts';
import { TRASH_DIR, type BinItem } from '../shell/trash.ts';
import type { AppDef } from '../shell/types.ts';
import { APPS } from './catalog.ts';

export const recycleBinApp: AppDef = {
  ...APPS.trash,
  async launch(app) {
    const shell = app.shell;
    let items: BinItem[] = [];
    let generation = 0;

    const restoreBtn = h('button', { type: 'button', class: 'btn' }, 'Restore');
    const deleteBtn = h('button', { type: 'button', class: 'btn' }, 'Delete forever');
    const emptyBtn = h('button', { type: 'button', class: 'btn' }, 'Empty Recycle Bin');
    const list = h('div', { class: 'bin-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Deleted items', tabindex: 0 });
    const statusEl = h('div', { class: 'statusbar', role: 'status' });
    app.root.classList.add('bin');
    // Said when the bin's own folder was found damaged and mended: what could be read, and where the damaged copy went.
    const mendNote = h('p', { class: 'hint bin-note', role: 'status', hidden: true });
    app.root.append(h('div', { class: 'toolbar' }, restoreBtn, deleteBtn, emptyBtn), mendNote, list, statusEl);
    const slotOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('.bin-row')?.dataset.slot : undefined) ?? null;
    // Picking rows: a click, Ctrl, Shift, Up, Down, Ctrl+A (shell/selectable.ts).
    const picking = selectableList(list, {
      signal: app.signal,
      keys: () => items.map(i => i.slot),
      keyOf: slotOf,
      rowOf: slot => list.querySelector<HTMLElement>(`[data-slot="${CSS.escape(slot)}"]`),
      paint: () => paintSelection(),
    });
    const selected = picking.picks.selected;

    // The last read of the bin failed: the window says so, never "empty", and offers to read it again.
    let unread = false;
    const retryBtn = h('button', { type: 'button', class: 'btn' }, 'Try again');
    on(retryBtn, 'click', () => void refresh(), app.signal);

    async function load(): Promise<void> {
      const mine = ++generation;
      try {
        const next = await shell.bin.list();
        if (mine !== generation) return;
        items = next;
        unread = false;
      } catch (error) {
        if (mine !== generation) return;
        items = [];
        unread = true;
        await shell.report('Could not read the Recycle Bin', error);
      }
      picking.picks.keep();
      mendNote.textContent = shell.bin.mendNote ?? '';
      mendNote.hidden = !shell.bin.mendNote;
      render();
    }
    // Read once more after the read on its way, however many changes come meanwhile: a delete of many items makes
    // several changes to the bin for each one, and a full read for each made every delete slower the more it held.
    const refresh = coalesced(load, () => TRASH_DIR);

    function render(): void {
      const rows = items.map(item => {
        const row = h(
          'div',
          { class: 'bin-row', role: 'option', 'aria-selected': String(selected.has(item.slot)), tabindex: -1, 'data-slot': item.slot },
          h('span', { class: 'bin-name' }, icon(fileTypeOf(item.name, item.kind).icon, 20), h('span', {}, item.name)),
          h('span', { class: 'bin-col' }, item.from ? item.from.slice(0, item.from.lastIndexOf('/')) || '/' : 'Unknown'),
          h('span', { class: 'bin-col' }, formatDate(item.deleted)),
          h('span', { class: 'bin-col' }, item.kind === 'file' ? formatSize(item.size) : ''),
        );
        row.classList.toggle('selected', selected.has(item.slot));
        return row;
      });
      const head = h('div', { class: 'bin-head', 'aria-hidden': 'true' }, h('span', {}, 'Name'), h('span', {}, 'Deleted from'), h('span', {}, 'Deleted'), h('span', {}, 'Size'));
      const none = unread
        ? h('div', { class: 'fv-empty', role: 'status' }, h('p', {}, 'The Recycle Bin could not be read just now, so what it holds is not shown. Nothing in it was deleted.'), retryBtn)
        : h('p', { class: 'fv-empty', role: 'status' }, 'The Recycle Bin is empty.');
      list.replaceChildren(head, ...rows, ...(items.length ? [] : [none]));
      // The rows are new: the list names the keyboard's row again (gone, when that row was restored or deleted).
      picking.mark();
      paintButtons();
    }

    /**
     * A new pick only repaints the rows that are there: rebuilding them between the two clicks of a double-click
     * took the row from under the second click, so a double-click never restored anything.
     */
    function paintSelection(): void {
      for (const row of list.querySelectorAll<HTMLElement>('.bin-row')) {
        const on = selected.has(row.dataset.slot ?? '');
        row.classList.toggle('selected', on);
        row.setAttribute('aria-selected', String(on));
      }
      paintButtons();
    }

    function paintButtons(): void {
      restoreBtn.disabled = selected.size === 0;
      deleteBtn.disabled = selected.size === 0;
      emptyBtn.disabled = items.length === 0;
      statusEl.textContent = selected.size ? `${plural(selected.size, 'item')} selected` : unread ? 'Could not read the Recycle Bin' : plural(items.length, 'item');
    }

    async function restore(slots: string[]): Promise<void> {
      if (!slots.length) return;
      await shell.actions.restoreFromBin(slots);
      await refresh();
    }

    async function destroy(slots: string[]): Promise<void> {
      if (!slots.length) return;
      const names = items.filter(i => slots.includes(i.slot)).map(i => i.name);
      const ok = await shell.dialogs.confirm({
        title: 'Delete forever?',
        text:
          slots.length === 1
            ? `“${names[0]}” will be deleted for good. This cannot be undone.`
            : `${plural(slots.length, 'item')} will be deleted for good. This cannot be undone.`,
        ok: 'Delete forever',
        danger: true,
      });
      if (!ok) return;
      try {
        const { failures } = await shell.bin.destroy(slots);
        if (failures.length) await shell.dialogs.alert('Some items could not be deleted', failures.map(f => `${f.name}: ${f.reason}`).join('\n'));
      } catch (error) {
        await shell.report('Could not delete', error);
      }
      await refresh();
    }

    async function empty(): Promise<void> {
      if (!items.length) return;
      // Only what the question names: an item binned while it is up stays in the bin.
      const asked = items.map(i => i.slot);
      const ok = await shell.dialogs.confirm({
        title: 'Empty the Recycle Bin?',
        text: `All ${plural(asked.length, 'item')} in it will be deleted for good. This cannot be undone.`,
        ok: 'Empty Recycle Bin',
        danger: true,
      });
      if (!ok) return;
      try {
        const { failures } = await shell.bin.empty(asked);
        if (failures.length) await shell.dialogs.alert('Some items could not be deleted', failures.map(f => `${f.name}: ${f.reason}`).join('\n'));
      } catch (error) {
        await shell.report('Could not empty the Recycle Bin', error);
      }
      await refresh();
    }

    on(restoreBtn, 'click', () => void restore([...selected]), app.signal);
    on(deleteBtn, 'click', () => void destroy([...selected]), app.signal);
    on(emptyBtn, 'click', () => void empty(), app.signal);
    on(list, 'dblclick', (event: MouseEvent) => {
      const slot = slotOf(event.target);
      if (slot) void restore([slot]);
    }, app.signal);
    on(list, 'keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void restore([...selected]);
      } else if (event.key === 'Delete') {
        event.preventDefault();
        void destroy([...selected]);
      }
    }, app.signal);
    bindContextMenu(list, app.signal, shell.menus, target => {
      const slot = slotOf(target);
      if (slot && !selected.has(slot)) picking.pick(slot, { ctrlKey: false, metaKey: false, shiftKey: false });
      if (!selected.size) return [{ label: 'Empty Recycle Bin', disabled: items.length === 0, action: () => void empty() }];
      return [
        { label: 'Restore', action: () => void restore([...selected]) },
        { label: 'Delete forever', danger: true, action: () => void destroy([...selected]) },
        { separator: true },
        { label: 'Empty Recycle Bin', action: () => void empty() },
      ];
    });
    shell.changes.on(paths => {
      if (paths.some(p => p === TRASH_DIR || p === '/System')) void refresh();
    }, app.signal);

    await refresh();
  },
};
