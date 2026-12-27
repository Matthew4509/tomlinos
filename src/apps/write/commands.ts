// Write's own commands that its window and the AI's document tools (write/ai-jobs.ts) both use, so there is one copy of
// each: the paragraph style and list commands, and the table Insert › Table makes.
import type { Command, EditorState, NodeType, PMNode, Schema } from './prosemirror-types.ts';
import type { PM } from './schema.ts';

/** The paragraphs the selection touches, with their positions. */
export function selectedParagraphs(schema: Schema, st: EditorState): Array<{ node: PMNode; pos: number }> {
  const para = schema.nodes.paragraph;
  const out: Array<{ node: PMNode; pos: number }> = [];
  const { from, to } = st.selection;
  st.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type === para) out.push({ node, pos });
    return true;
  });
  if (!out.length) {
    const $f = st.selection.$from;
    for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === para) out.push({ node: $f.node(d), pos: $f.before(d) });
  }
  return out;
}

/** Sets attributes (a style, an alignment...) on every paragraph the selection touches. */
export const paraCmd = (schema: Schema, patch: Record<string, unknown>): Command => (st, dispatch) => {
  const paras = selectedParagraphs(schema, st);
  if (!paras.length) return false;
  if (dispatch) {
    const tr = st.tr;
    for (const p of paras) tr.setNodeMarkup(p.pos, undefined, { ...p.node.attrs, ...patch });
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** The list the selection's start is in (its node and position), or null. */
export function listAround(schema: Schema, st: EditorState): { node: PMNode; pos: number } | null {
  const $f = st.selection.$from;
  for (let d = $f.depth; d > 0; d--) {
    const n = $f.node(d);
    if (n.type === schema.nodes.bullet_list || n.type === schema.nodes.ordered_list) return { node: n, pos: $f.before(d) };
  }
  return null;
}

/** Lists: the same kind again takes the paragraphs out of the list; the other kind changes it. */
export const toggleListCmd = (pm: PM, schema: Schema, type: NodeType): Command => (st, dispatch) => {
  const nodes = schema.nodes;
  const around = listAround(schema, st);
  if (around) {
    if (around.node.type === type) return pm.liftListItem(nodes.list_item)(st, dispatch);
    if (dispatch) dispatch(st.tr.setNodeMarkup(around.pos, type, type === nodes.ordered_list ? { order: 1 } : null));
    return true;
  }
  return pm.wrapInList(type, type === nodes.ordered_list ? { order: 1 } : null)(st, dispatch);
};

/** A table as Insert › Table makes it: bordered, every column `colWidth` wide, each cell a paragraph (of `rows`' words). */
export function tableNode(schema: Schema, rows: readonly (readonly string[])[], colWidth: number): PMNode {
  const nodes = schema.nodes;
  const cell = (text: string) => nodes.table_cell.create({ colwidth: [colWidth] }, nodes.paragraph.create(null, text ? schema.text(text) : null));
  return nodes.table.create({ borders: true }, rows.map(r => nodes.table_row.create(null, r.map(cell))));
}
