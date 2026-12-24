// Shell tidy-ups from the code review, built on a stand-in page (test/dom-stand-in.ts).
// T-shell-10: a dialog can keep itself open when its primary button is pressed (the file picker's Save opens a chosen
// folder instead), and is handed that button rather than finding it by its CSS class.
// T-shell-13: while one big file is being sent, the upload bar says "saving" and moves without filling.
// Run: node --test test/p3-shell-d.test.ts
import { StandInElement, standInDocument } from './dom-stand-in.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as Record<string, unknown>;
page.HTMLElement ??= StandInElement;
page.HTMLInputElement ??= class { static [Symbol.hasInstance](x: unknown) { return (x as { tagName?: string })?.tagName === 'INPUT'; } };
const { DialogLayer } = await import('../src/shell/dialogs.ts');

function layer(): InstanceType<typeof DialogLayer> {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  return new DialogLayer(host as unknown as HTMLElement);
}

test('T-shell-10: the primary button is handed over, and onPrimary returning false keeps the dialog open', async () => {
  const dialogs = layer();
  let primary: HTMLButtonElement | null = null;
  let stay = true;
  let asked = 0;
  const answer = dialogs.ask<string>({
    title: 'Save as',
    buttons: [{ label: 'Save', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }],
    cancel: 'cancel',
    onPrimary: () => { asked++; return !stay; },
    primaryButton: b => { primary = b; },
  });
  assert.ok(primary, 'the dialog hands over its primary button');
  assert.equal((primary as unknown as StandInElement).textContent, 'Save');
  let settled = false;
  void answer.then(() => { settled = true; });
  (primary as unknown as HTMLButtonElement).click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(asked, 1);
  assert.equal(settled, false, 'the dialog stayed open');
  assert.equal(dialogs.isOpen, true);
  stay = false;
  (primary as unknown as HTMLButtonElement).click();
  assert.equal(await answer, 'ok');
  assert.equal(dialogs.isOpen, false);
});

test('T-shell-10: Enter in a box goes through onPrimary as well', async () => {
  const dialogs = layer();
  const box = standInDocument.createElement('input');
  let asked = 0;
  const answer = dialogs.ask<string>({
    title: 'Name',
    body: box as unknown as Node,
    buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }],
    cancel: 'cancel',
    onPrimary: () => ++asked > 1,
  });
  // The stand-in does not bubble events: the key is given to the dialog with the box as its target.
  const dialog = box.parent!.parent!;
  const enter = () => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperty(event, 'key', { value: 'Enter' });
    Object.defineProperty(event, 'target', { value: box });
    dialog.dispatchEvent(event);
  };
  enter();
  assert.equal(dialogs.isOpen, true, 'the first Enter was kept back');
  enter();
  assert.equal(await answer, 'ok');
});

test('T-shell-13: an upload step whose progress is not known shows a moving bar, and the Task Manager hears "not known"', async () => {
  const { Job } = await import('../src/shell/transfer.ts');
  const { JobList } = await import('../src/shell/jobs.ts');
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const jobs = new JobList();
  const job = new Job(host as unknown as HTMLElement, 'Uploading', jobs);
  const bar = host.querySelector('progress')!;
  job.progress('1 of 1: film.mp4', 1);
  assert.equal(jobs.list()[0].fraction, 1);
  job.progress('1 of 1: saving film.mp4...', null);
  assert.equal(bar.hasAttribute('value'), false, 'a progress bar with no value moves without filling');
  assert.equal(jobs.list()[0].fraction, null);
  assert.equal(jobs.list()[0].detail, '1 of 1: saving film.mp4...');
  job.end();
});

test('T-shell-21: Ctrl+Alt+F asks File Explorer for its search box by an argument, not by reaching into its window', async () => {
  const { readFileSync } = await import('node:fs');
  const keys = readFileSync('src/shell/keys.ts', 'utf8');
  assert.match(keys, /openApp\('explorer', 'search:\/'\)/);
  assert.doesNotMatch(keys, /body\.querySelector/);
  const explorer = readFileSync('src/apps/explorer.ts', 'utf8');
  assert.match(explorer, /const SEARCH = 'search:';/);
  assert.match(explorer, /app\.onReopen\(again => again\.startsWith\(SEARCH\) && findBox\(\)\)/);
});

test('T-shell-22: what the search reads inside and how the picker words a type come from flags, not from the labels', async () => {
  const { fileTypeOf } = await import('../src/shell/filetypes.ts');
  const { typeLabel } = await import('../src/shell/picktypes.ts');
  const searched = ['txt', 'md', 'json', 'html', 's', 'sheet', 'csv', 'ics', 'vcf', 'url'];
  const notSearched = ['png', 'docx', 'xlsx', 'pdf', 'zip', 'm3u', 'vtt', 'tcad', 'calc', 'desktop'];
  for (const ext of searched) assert.equal(fileTypeOf(`a.${ext}`).searchText, true, ext);
  for (const ext of notSearched) assert.equal(fileTypeOf(`a.${ext}`).searchText, undefined, ext);
  assert.equal(typeLabel('png'), 'PNG picture (*.png)');
  assert.equal(typeLabel('json'), 'JSON code or data file (*.json)');
  assert.equal(typeLabel('docx'), 'Word document (*.docx)');
  assert.equal(typeLabel('ics'), 'Calendar (*.ics)');
});

test('T-cross-app-3: errorWords shows words thrown for people, and the general words for a fault in the code', async () => {
  const { errorWords } = await import('../src/shell/dialogs.ts');
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal(errorWords(new Error('The browser could not read this picture.'), 'x'), 'The browser could not read this picture.');
    assert.equal(errorWords('not an error', 'It could not be saved.'), 'It could not be saved.');
    for (const fault of [new TypeError("Cannot read properties of undefined (reading 'x')"), new RangeError('Invalid array length'), new SyntaxError('Unexpected token < in JSON')]) {
      const words = errorWords(fault, 'x');
      assert.match(words, /^Something unexpected went wrong inside the desktop\./);
      assert.doesNotMatch(words, /undefined|Invalid array|JSON/);
    }
  } finally {
    console.error = quiet;
  }
});

test('T-system-apps-3: a form left open in My account keeps what was typed when the page is drawn again', async () => {
  const { h } = await import('../src/core/dom.ts');
  const { openForms, putBackForms } = await import('../src/apps/account.ts');
  const draw = () => h('div', {}, h('div', { class: 'acct-page' },
    h('h2', { class: 'acct-title' }, 'Sign-in options'),
    h('section', { class: 'acct-section' }, h('h2', { class: 'set-h' }, 'Password')),
    h('section', { class: 'acct-section' }, h('h2', { class: 'set-h' }, 'PIN'))));
  const before = draw();
  const typed = h('input', { type: 'password', class: 'field' });
  (typed as unknown as { value: string }).value = 'half typed';
  const form = h('form', { class: 'acct-form' }, typed);
  before.querySelector('.acct-page')!.children[2].append(form);
  const open = openForms(before);
  assert.deepEqual(open.map(o => [o.at, o.title]), [[2, 'PIN']]);
  const after = draw();
  putBackForms(after, open);
  const pin = after.querySelector('.acct-page')!.children[2];
  assert.equal(pin.children[1], form, 'the same form, with what was typed in it, is in the PIN section again');
  assert.equal((typed as unknown as { value: string }).value, 'half typed');
  // A page whose sections differ gets nothing put back.
  const other = h('div', {}, h('div', { class: 'acct-page' }, h('h2', {}, 'Your files'), h('section', {}, h('h2', { class: 'set-h' }, 'Encryption')), h('section', {}, h('h2', { class: 'set-h' }, 'Other'))));
  putBackForms(other, openForms(after));
  assert.equal(other.querySelector('.acct-form'), null);
});
