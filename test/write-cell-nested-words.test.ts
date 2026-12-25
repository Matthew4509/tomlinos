// Write's .txt and .md saves keep the words of a list, or a table, that sits inside a table cell: a row is one line,
// so they are joined into the cell's line, as the save question says, never dropped without a word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText } from '../src/apps/write/model.ts';
import { writeMarkdown } from '../src/apps/write/markdown.ts';

const t = (text: string) => ({ type: 'text', text });
const p = (...c: unknown[]) => ({ type: 'paragraph', content: c });
const doc = {
  type: 'doc', content: [p(t('above')), {
    type: 'table', content: [{
      type: 'table_row', content: [
        { type: 'table_cell', content: [{ type: 'bullet_list', content: [{ type: 'list_item', content: [p(t('CELLITEMONE'))] }, { type: 'list_item', content: [p(t('CELLITEMTWO'))] }] }] },
        { type: 'table_cell', content: [p(t('OUTER')), { type: 'table', content: [{ type: 'table_row', content: [{ type: 'table_cell', content: [p(t('INNERCELL'))] }] }] }] },
      ],
    }],
  }, p(t('below'))],
};

test('a .txt save keeps the words of a list and of a table inside a table cell, on the row\'s line', () => {
  const text = plainText(doc as never);
  assert.equal(text, 'above\nCELLITEMONE CELLITEMTWO\tOUTER INNERCELL\nbelow');
});

test('a .md save keeps them too, in the cell, with the table still one line a row', () => {
  const md = writeMarkdown(doc as never);
  for (const w of ['CELLITEMONE', 'CELLITEMTWO', 'OUTER', 'INNERCELL']) assert.ok(md.includes(w), `"${w}" missing: ${JSON.stringify(md)}`);
  const row = md.split('\n').find(l => l.includes('CELLITEMONE'))!;
  assert.match(row, /^\| CELLITEMONE CELLITEMTWO \| OUTER INNERCELL \|$/);
});

test('a plain table cell reads as before', () => {
  const plain = { type: 'doc', content: [{ type: 'table', content: [{ type: 'table_row', content: [{ type: 'table_cell', content: [p(t('a')), p(t('b'))] }, { type: 'table_cell', content: [p(t('c'))] }] }] }] };
  assert.equal(plainText(plain as never), 'a b\tc');
});
