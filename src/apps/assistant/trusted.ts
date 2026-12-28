// A tick box that only the person changes. A change made by a script (click() on the box or its label, a made-up event)
// is undone and nothing is kept: checked on the click itself, since the change event a script's click causes reads as
// trusted in the browser. A made-up event that cannot be cancelled still moves the tick, so it is put back after.
import { on } from '../../core/dom.ts';

export function onTrustedChoice(box: HTMLInputElement, chosen: (checked: boolean) => void, signal: AbortSignal): void {
  on(box, 'click', (e: Event) => {
    if (!e.isTrusted) {
      const before = !box.checked;
      e.preventDefault();
      setTimeout(() => (box.checked = before), 0);
      return;
    }
    chosen(box.checked);
  }, signal);
}
