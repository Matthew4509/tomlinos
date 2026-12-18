// Locks a form while its save is on its way. A form is drawn again from what was saved once the save is done, so
// anything typed while it was going would be wiped without a word; locked, the boxes simply take no typing until then.
// Text boxes go read-only (they keep the keyboard and can still be selected and copied); ticks, choices and lists, which
// have no read-only, are switched off. The returned unlock puts every box back exactly as it was (one already read-only
// stays so) and does nothing the second time. Used by Contacts, the Calendar, My Projects and a New message.

/** Boxes where read-only stops typing; every other kind of input is switched off instead. */
const TYPED = new Set(['', 'text', 'search', 'email', 'tel', 'url', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week']);

export function formBusy(root: ParentNode, buttons: Array<HTMLButtonElement | null | undefined> = []): () => void {
  const undo: Array<() => void> = [];
  for (const box of Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select'))) {
    const tag = box.tagName.toUpperCase();
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && TYPED.has((box as HTMLInputElement).type))) {
      const typed = box as HTMLInputElement | HTMLTextAreaElement;
      const was = typed.readOnly;
      typed.readOnly = true;
      undo.push(() => void (typed.readOnly = was));
    } else {
      const was = box.disabled;
      box.disabled = true;
      undo.push(() => void (box.disabled = was));
    }
  }
  for (const b of buttons) {
    if (!b) continue;
    const was = b.disabled;
    b.disabled = true;
    undo.push(() => void (b.disabled = was));
  }
  const el = root as Partial<Element>;
  el.setAttribute?.('aria-busy', 'true');
  let locked = true;
  return () => {
    if (!locked) return;
    locked = false;
    for (const u of undo) u();
    el.removeAttribute?.('aria-busy');
  };
}
