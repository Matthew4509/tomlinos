// Modal dialogs: a message, a question, a name to type, an error. Each one is a promise that settles when the
// person answers. Focus is kept inside the dialog while it is open and goes back to where it was afterwards.
import { AuthFailure } from '../auth/api.ts';
import { h, on } from '../core/dom.ts';
import { FsError } from '../fs/errors.ts';
import { StoreConflict, StoreError } from '../store/store.ts';

export interface DialogButton<T> {
  label: string;
  value: T;
  primary?: boolean;
  danger?: boolean;
}

export interface AskOptions<T> {
  title: string;
  text?: string;
  body?: Node;
  buttons: DialogButton<T>[];
  /** What Escape and clicking outside answer. */
  cancel: T;
  /** Called on every keystroke or change to decide whether the primary button may be pressed. */
  primaryEnabled?: () => boolean;
  /** Called when the primary button is pressed (or Enter in a box): false keeps the dialog open. */
  onPrimary?: () => boolean;
  /** Handed the primary button once it is made, for a dialog that relabels or presses it. */
  primaryButton?: (button: HTMLButtonElement) => void;
  focus?: () => HTMLElement | null;
}

/** Turns anything thrown into words for the person: the fault and its reason, never a stack trace. A refusal from the
 *  server (a wrong password, a check that failed, a switched-off feature) is shown in the server's own words.
 *  `oneFileCall`: the error came from a single file system call (a read, or one change, which is all or nothing), so
 *  an unexpected fault can be said to have left the files as they were; elsewhere that cannot be known. */
export function describeError(error: unknown, { oneFileCall = false } = {}): string {
  if (error instanceof FsError || error instanceof StoreError || error instanceof StoreConflict || error instanceof AuthFailure) return error.message;
  console.error(error);
  return `Something unexpected went wrong inside the desktop.${oneFileCall ? ' Your files were not changed by it.' : ''} Reload the page and try again.`;
}

/** JavaScript's own kinds of fault: a slip in the desktop's code (or a file it could not make sense of), whose message
 *  means nothing to a person. A lost connection never arrives as one: the server's requests turn it into words first. */
const CODE_FAULTS = [TypeError, RangeError, ReferenceError, SyntaxError, EvalError, URIError];

/** The words to show for an error: its own message when it was thrown with words for people, describeError's general
 *  words (and the console) for a fault in the code, `fallback` for something thrown that is not an Error. */
export function errorWords(error: unknown, fallback: string): string {
  if (CODE_FAULTS.some(kind => error instanceof kind)) return describeError(error);
  return error instanceof Error ? error.message : fallback;
}

/** The server turned the request down because the screen is locked (423). The lock screen already says so, and after
 *  unlocking the message is out of date, so no error box is shown for it. */
export function isLockRefusal(error: unknown): boolean {
  return error instanceof Error && (error as { status?: unknown }).status === 423;
}

/** The server turned the request down because the session has ended (401: signed out here or elsewhere, timed out,
 *  too many tries). The sign-in screen already says so, so no error box is shown for it. */
export function isSignedOutRefusal(error: unknown): boolean {
  if (error instanceof AuthFailure) return error.signedOut;
  return error instanceof StoreError && error.status === 401;
}

export class DialogLayer {
  private host: HTMLElement;
  private depth = 0;

  constructor(host: HTMLElement) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.depth > 0;
  }

  ask<T>(options: AskOptions<T>): Promise<T> {
    return new Promise(resolve => {
      const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const abort = new AbortController();
      const titleId = `dlg-${crypto.randomUUID()}`;
      const buttons = options.buttons.map(b =>
        h('button', { type: 'button', class: `btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}` }, b.label),
      );
      const dialog = h(
        'div',
        { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: -1 },
        h('div', { class: 'dialog-title', id: titleId }, options.title),
        h('div', { class: 'dialog-body' }, options.text ? h('p', { class: 'dialog-text' }, options.text) : null, options.body ?? null),
        h('div', { class: 'dialog-buttons' }, ...buttons),
      );
      const backdrop = h('div', { class: 'backdrop' }, dialog);
      this.host.append(backdrop);
      this.depth++;
      const finish = (value: T) => {
        abort.abort();
        backdrop.remove();
        this.depth--;
        if (previous?.isConnected) previous.focus({ preventScroll: true });
        resolve(value);
      };
      const refresh = () => {
        if (!options.primaryEnabled) return;
        options.buttons.forEach((b, i) => {
          if (b.primary) buttons[i].disabled = !options.primaryEnabled!();
        });
      };
      const press = (b: DialogButton<T>) => {
        if (b.primary && options.onPrimary && !options.onPrimary()) return;
        finish(b.value);
      };
      // The second click of a double click on the button that opened this dialog can land on one of its buttons, drawn
      // under the pointer a moment before: that is not a press of it (memo A3). A click counted as the second of a pair
      // (detail 2 or more) in the first 300 ms is let go; a single click, a tap or a key press always counts.
      const opened = performance.now();
      options.buttons.forEach((b, i) => buttons[i].addEventListener('click', (event: MouseEvent) => {
        if (event.detail > 1 && performance.now() - opened < 300) return;
        press(b);
      }, { signal: abort.signal }));
      on(dialog, 'input', refresh, abort.signal);
      on(dialog, 'change', refresh, abort.signal);
      on(dialog, 'keydown', (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(options.cancel);
        } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          const primary = options.buttons.findIndex(b => b.primary);
          if (primary >= 0 && !buttons[primary].disabled) {
            event.preventDefault();
            press(options.buttons[primary]);
          }
        } else if (event.key === 'Tab') {
          const focusable = [...dialog.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]')].filter(e => !(e as HTMLButtonElement).disabled);
          if (!focusable.length) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }, abort.signal);
      // A press outside the dialog does nothing (W16-P0-1): only its buttons and Escape close it, so a stray click never
      // throws away what was typed, and a double click on a button that opens a dialog does not close it again at once.
      // The press does not take the keyboard away from the dialog either, so Escape and Tab still work in it.
      on(backdrop, 'mousedown', (event: MouseEvent) => {
        if (event.target === backdrop) event.preventDefault();
      }, abort.signal);
      const primaryAt = options.buttons.findIndex(b => b.primary);
      if (primaryAt >= 0) options.primaryButton?.(buttons[primaryAt]);
      refresh();
      // A greyed-out primary button (its answer not worked out yet, as in a filter window) cannot take the focus, and
      // then Escape and Tab would go past the dialog: the last button that can take it does instead (Cancel).
      const primary = buttons[options.buttons.findIndex(b => b.primary && !b.danger)];
      const target = options.focus?.() ?? (primary && !primary.disabled ? primary : [...buttons].reverse().find(b => !b.disabled));
      (target ?? dialog).focus();
      if (!options.focus && target instanceof HTMLInputElement) target.select();
    });
  }

  async alert(title: string, text: string, detail?: string): Promise<void> {
    await this.ask<true>({
      title,
      text,
      body: detail ? h('p', { class: 'dialog-detail' }, detail) : undefined,
      buttons: [{ label: 'OK', value: true, primary: true }],
      cancel: true,
    });
  }

  /** A failure: what went wrong and why (the message), with a way out (Retry when there is one). */
  async error(title: string, error: unknown, retry?: boolean): Promise<boolean> {
    if (isLockRefusal(error)) return false;
    return this.ask<boolean>({
      title,
      text: describeError(error),
      buttons: retry
        ? [{ label: 'Try again', value: true, primary: true }, { label: 'Close', value: false }]
        : [{ label: 'OK', value: false, primary: true }],
      cancel: false,
    });
  }

  async confirm(options: { title: string; text: string; ok: string; danger?: boolean; cancel?: string }): Promise<boolean> {
    return this.ask<boolean>({
      title: options.title,
      text: options.text,
      buttons: [
        { label: options.ok, value: true, primary: !options.danger, danger: options.danger },
        { label: options.cancel ?? 'Cancel', value: false, primary: options.danger },
      ],
      cancel: false,
    });
  }

  /** A single line of text. `check` returns the reason a value is not allowed, or null. */
  async prompt(options: { title: string; label: string; value?: string; ok?: string; check?: (value: string) => string | null; selectStem?: boolean }): Promise<string | null> {
    const input = h('input', { type: 'text', class: 'field', value: options.value ?? '', autocomplete: 'off', spellcheck: false, 'aria-label': options.label });
    const problem = h('p', { class: 'dialog-problem', role: 'alert' });
    const valid = () => {
      const reason = options.check ? options.check(input.value) : null;
      problem.textContent = reason ?? '';
      return reason === null;
    };
    const answer = await this.ask<string | null>({
      title: options.title,
      body: h('div', {}, h('label', { class: 'dialog-label' }, options.label, input), problem),
      buttons: [
        { label: options.ok ?? 'OK', value: '\0ok', primary: true },
        { label: 'Cancel', value: null },
      ],
      cancel: null,
      primaryEnabled: valid,
      focus: () => {
        if (options.selectStem) {
          const dot = input.value.lastIndexOf('.');
          input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
        }
        return input;
      },
    });
    return answer === null ? null : input.value;
  }
}

export interface FormOptions<T> {
  title: string;
  /** The form. It is shown again as it was typed each time what was typed is not taken. */
  body: Node;
  /** Where what is wrong is said: a line of the form's own, or one put under it. */
  problem?: HTMLElement;
  /** The OK button's words (OK when not given). */
  ok?: string;
  /** Buttons besides OK and Cancel (Clear all, Delete): one pressed ends the form with its value, nothing checked. */
  more?: DialogButton<T>[];
  /** Where the typing starts: `again` is true when the form is shown again after a problem. */
  focus?: (again: boolean) => HTMLElement | null;
  primaryEnabled?: () => boolean;
  /** Does what OK asks: null when it is done, or what is wrong in words (said in the form, which is asked again). */
  submit: () => string | null | Promise<string | null>;
}

/**
 * A form asked until what was typed is taken (the one way every such dialog behaves): OK runs `submit`; when it
 * gives what is wrong, the form opens again with the typing kept and the words in its problem line. Answers 'ok' when
 * taken, the value of another button pressed, or null when cancelled.
 */
export async function askForm<T = never>(dialogs: Pick<DialogLayer, 'ask'>, o: FormOptions<T>): Promise<'ok' | T | null> {
  const problem = o.problem ?? h('p', { class: 'dialog-problem', role: 'alert' });
  const body = o.problem ? o.body : h('div', {}, o.body, problem);
  let again = false;
  for (;;) {
    const answer = await dialogs.ask<{ ok: true } | { more: T } | null>({
      title: o.title,
      body,
      buttons: [
        { label: o.ok ?? 'OK', value: { ok: true }, primary: true },
        ...(o.more ?? []).map(b => ({ ...b, primary: false, value: { more: b.value } })),
        { label: 'Cancel', value: null },
      ],
      cancel: null,
      primaryEnabled: o.primaryEnabled,
      focus: o.focus ? () => o.focus!(again) : undefined,
    });
    if (answer === null) return null;
    if ('more' in answer) return answer.more;
    problem.textContent = '';
    const why = await o.submit();
    if (why === null) return 'ok';
    problem.textContent = why;
    again = true;
  }
}
