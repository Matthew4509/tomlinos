// The ProseMirror bundle (public/vendor/prosemirror.js, built from vendor-src/prosemirror/entry.js), for type checking
// only: nothing here runs, and the bundle is not changed. The names are exactly the ones the bundle exports
// (test/p3-vendor-names.test.ts keeps the list the same as the bundle's), so a name it does not have is a type error,
// not undefined when the window runs. The classes and functions Write uses are declared with the parts of them it
// uses, written from the libraries' own documentation (no type files of theirs are in this tree); a name Write does
// not use yet is `unknown` until it does. Attribute values (node.attrs, mark.attrs) differ by node type and are read
// by name, so they stay `any`, as in ProseMirror's own types.
import type { NodeJSON } from './model.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A node's or mark's attributes, by name. */
export type Attrs = { readonly [attr: string]: any };
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---- The document (prosemirror-model) -----------------------------------------------------------------------------

export interface NodeType {
  readonly name: string;
  readonly schema: Schema;
  readonly spec: NodeSpec;
  readonly isBlock: boolean;
  readonly isTextblock: boolean;
  readonly isInline: boolean;
  readonly isLeaf: boolean;
  readonly isAtom: boolean;
  create(attrs?: Attrs | null, content?: Fragment | PMNode | readonly PMNode[] | null, marks?: readonly Mark[]): PMNode;
  createAndFill(attrs?: Attrs | null, content?: Fragment | PMNode | readonly PMNode[] | null, marks?: readonly Mark[]): PMNode | null;
}

export interface MarkType {
  readonly name: string;
  readonly schema: Schema;
  create(attrs?: Attrs | null): Mark;
  /** This kind's mark in the set, if it has one. */
  isInSet(set: readonly Mark[]): Mark | undefined;
}

export interface Mark {
  readonly type: MarkType;
  readonly attrs: Attrs;
  eq(other: Mark): boolean;
  isInSet(set: readonly Mark[]): boolean;
}

/** What `descendants` and `nodesBetween` call for each node: false skips its children. */
export type NodeVisit = (node: PMNode, pos: number, parent: PMNode | null, index: number) => boolean | void;

export interface Fragment {
  readonly size: number;
  readonly childCount: number;
  readonly firstChild: PMNode | null;
  readonly lastChild: PMNode | null;
  child(index: number): PMNode;
  forEach(f: (node: PMNode, offset: number, index: number) => void): void;
  descendants(f: NodeVisit): void;
  nodesBetween(from: number, to: number, f: NodeVisit, nodeStart?: number): void;
  eq(other: Fragment): boolean;
}

/** A ProseMirror node (named so beside the page's own Node). */
export interface PMNode {
  readonly type: NodeType;
  readonly attrs: Attrs;
  readonly marks: readonly Mark[];
  readonly content: Fragment;
  readonly text: string | undefined;
  readonly nodeSize: number;
  readonly childCount: number;
  readonly textContent: string;
  readonly firstChild: PMNode | null;
  readonly lastChild: PMNode | null;
  readonly isText: boolean;
  readonly isTextblock: boolean;
  readonly isBlock: boolean;
  readonly isInline: boolean;
  readonly isLeaf: boolean;
  readonly isAtom: boolean;
  child(index: number): PMNode;
  maybeChild(index: number): PMNode | null;
  forEach(f: (node: PMNode, offset: number, index: number) => void): void;
  descendants(f: NodeVisit): void;
  nodesBetween(from: number, to: number, f: NodeVisit, startPos?: number): void;
  nodeAt(pos: number): PMNode | null;
  resolve(pos: number): ResolvedPos;
  textBetween(from: number, to: number, blockSeparator?: string | null, leafText?: string | null): string;
  rangeHasMark(from: number, to: number, type: MarkType | Mark): boolean;
  slice(from: number, to?: number): Slice;
  eq(other: PMNode): boolean;
  sameMarkup(other: PMNode): boolean;
  /** Throws when the node does not fit the schema. */
  check(): void;
  toJSON(): NodeJSON;
}

export interface ResolvedPos {
  readonly pos: number;
  readonly depth: number;
  readonly parent: PMNode;
  readonly doc: PMNode;
  readonly parentOffset: number;
  readonly nodeAfter: PMNode | null;
  readonly nodeBefore: PMNode | null;
  node(depth?: number): PMNode;
  index(depth?: number): number;
  start(depth?: number): number;
  end(depth?: number): number;
  before(depth?: number): number;
  after(depth?: number): number;
  marks(): readonly Mark[];
  marksAcross($end: ResolvedPos): readonly Mark[] | null;
}

export interface Slice {
  readonly content: Fragment;
  readonly openStart: number;
  readonly openEnd: number;
  readonly size: number;
}

/** One rule for reading pasted HTML into a node or a mark. */
export interface ParseRule {
  tag?: string;
  style?: string;
  priority?: number;
  consuming?: boolean;
  preserveWhitespace?: boolean | 'full';
  /** Fixed attributes for what it reads, or `getAttrs` to read them (false: the rule does not match). */
  attrs?: Attrs;
  getAttrs?: (el: HTMLElement) => Attrs | false | null | undefined;
  node?: string;
  mark?: string;
  ignore?: boolean;
  skip?: boolean;
}

/** How a node or mark is drawn: [tag, attributes?, ...children], where 0 stands for its content. */
export type DOMOutputSpec = string | globalThis.Node | readonly [string, ...unknown[]];

export interface NodeSpec {
  content?: string;
  group?: string;
  inline?: boolean;
  atom?: boolean;
  marks?: string;
  selectable?: boolean;
  draggable?: boolean;
  code?: boolean;
  defining?: boolean;
  isolating?: boolean;
  attrs?: { [name: string]: { default?: unknown } };
  tableRole?: string;
  leafText?: (node: PMNode) => string;
  parseDOM?: readonly ParseRule[];
  toDOM?: (node: PMNode) => DOMOutputSpec;
}

export interface MarkSpec {
  attrs?: { [name: string]: { default?: unknown } };
  inclusive?: boolean;
  excludes?: string;
  spanning?: boolean;
  parseDOM?: readonly ParseRule[];
  toDOM?: (mark: Mark, inline: boolean) => DOMOutputSpec;
}

export interface Schema {
  readonly nodes: { readonly [name: string]: NodeType };
  readonly marks: { readonly [name: string]: MarkType };
  nodeFromJSON(json: unknown): PMNode;
  text(text: string, marks?: readonly Mark[] | null): PMNode;
}

// ---- The editor's state (prosemirror-state, prosemirror-transform) -------------------------------------------------

export interface Mapping {
  map(pos: number, assoc?: number): number;
}

export interface Step {
  /** What a replacing step puts in (absent for steps that only change marks or attributes). */
  readonly slice?: Slice;
}

export interface Selection {
  readonly from: number;
  readonly to: number;
  readonly anchor: number;
  readonly head: number;
  readonly empty: boolean;
  readonly $from: ResolvedPos;
  readonly $to: ResolvedPos;
  readonly $anchor: ResolvedPos;
  readonly $head: ResolvedPos;
  eq(other: Selection): boolean;
}

export interface NodeSelection extends Selection {
  readonly node: PMNode;
}

export interface Transaction {
  readonly doc: PMNode;
  readonly docChanged: boolean;
  readonly steps: readonly Step[];
  readonly mapping: Mapping;
  readonly selection: Selection;
  readonly storedMarks: readonly Mark[] | null;
  getMeta(key: string | PluginKey<unknown> | Plugin<unknown>): unknown;
  setMeta(key: string | PluginKey<unknown> | Plugin<unknown>, value: unknown): this;
  setSelection(selection: Selection): this;
  setStoredMarks(marks: readonly Mark[] | null): this;
  removeStoredMark(mark: Mark | MarkType): this;
  setNodeMarkup(pos: number, type?: NodeType | null, attrs?: Attrs | null, marks?: readonly Mark[]): this;
  setDocAttribute(attr: string, value: unknown): this;
  replaceSelectionWith(node: PMNode, inheritMarks?: boolean): this;
  replaceWith(from: number, to: number, content: Fragment | PMNode | readonly PMNode[]): this;
  insert(pos: number, content: Fragment | PMNode | readonly PMNode[]): this;
  insertText(text: string, from?: number, to?: number): this;
  delete(from: number, to: number): this;
  split(pos: number, depth?: number): this;
  addMark(from: number, to: number, mark: Mark): this;
  /** Adds a step made elsewhere (on a state with the same document). */
  step(step: Step): this;
  removeMark(from: number, to: number, mark?: Mark | MarkType | null): this;
  scrollIntoView(): this;
  /** Sets the time the history plugin groups steps by. */
  setTime(time: number): this;
}

export interface EditorState {
  readonly doc: PMNode;
  readonly selection: Selection;
  readonly storedMarks: readonly Mark[] | null;
  readonly schema: Schema;
  readonly plugins: readonly Plugin<unknown>[];
  /** A new transaction from this state. */
  readonly tr: Transaction;
  apply(tr: Transaction): EditorState;
}

/** A command: true when it applies here; it changes the document only when given `dispatch`. */
export type Command = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView) => boolean;

export interface PluginSpec<T> {
  key?: PluginKey<T>;
  state?: {
    init(config: unknown, state: EditorState): T;
    apply(tr: Transaction, value: T, oldState: EditorState, newState: EditorState): T;
  };
  props?: EditorProps;
}

export interface Plugin<T = unknown> {
  readonly spec: PluginSpec<T>;
  getState(state: EditorState): T | undefined;
}

export interface PluginKey<T = unknown> {
  getState(state: EditorState): T | undefined;
}

// ---- The editor on the page (prosemirror-view) --------------------------------------------------------------------

export interface Decoration {
  readonly from: number;
  readonly to: number;
  /** What it was made with (Write keeps a spacer's height there). */
  readonly spec: { readonly [key: string]: unknown };
}

export interface DecorationSet {
  find(start?: number, end?: number, predicate?: (spec: { readonly [key: string]: unknown }) => boolean): Decoration[];
  map(mapping: Mapping, doc: PMNode): DecorationSet;
}

/** A node's own drawing on the page (pictures, footnotes, fields, the contents page). */
export interface NodeView {
  dom: globalThis.Node;
  contentDOM?: HTMLElement | null;
  update?(node: PMNode): boolean;
  selectNode?(): void;
  deselectNode?(): void;
  stopEvent?(event: Event): boolean;
  ignoreMutation?(mutation: MutationRecord): boolean;
  destroy?(): void;
}

export type NodeViewConstructor = (node: PMNode, view: EditorView, getPos: () => number | undefined) => NodeView;

export interface EditorProps {
  editable?: (state: EditorState) => boolean;
  attributes?: { [name: string]: string } | ((state: EditorState) => { [name: string]: string });
  nodeViews?: { [node: string]: NodeViewConstructor };
  decorations?: (state: EditorState) => DecorationSet | null | undefined;
  handleKeyDown?: (view: EditorView, event: KeyboardEvent) => boolean | void;
  handleTextInput?: (view: EditorView, from: number, to: number, text: string) => boolean | void;
  handleClick?: (view: EditorView, pos: number, event: MouseEvent) => boolean | void;
  handlePaste?: (view: EditorView, event: ClipboardEvent, slice: Slice) => boolean | void;
  handleDrop?: (view: EditorView, event: DragEvent, slice: Slice, moved: boolean) => boolean | void;
  transformCopied?: (slice: Slice, view: EditorView) => Slice;
  transformPastedHTML?: (html: string, view: EditorView) => string;
}

export interface DirectEditorProps extends EditorProps {
  state: EditorState;
  plugins?: readonly Plugin<unknown>[];
  dispatchTransaction?: (tr: Transaction) => void;
}

/**
 * The editor's own record of a node it draws (its "view description"). Not part of ProseMirror's public types: the
 * page layout reads it (measure.ts) to find every block's element in one pass.
 */
export interface ViewDesc {
  readonly node: PMNode | null;
  readonly dom: globalThis.Node;
  readonly nodeDOM?: globalThis.Node;
  readonly children: readonly ViewDesc[];
}

export interface EditorView {
  readonly state: EditorState;
  readonly dom: HTMLElement;
  readonly editable: boolean;
  dispatch(tr: Transaction): void;
  updateState(state: EditorState): void;
  setProps(props: Partial<DirectEditorProps>): void;
  focus(): void;
  hasFocus(): boolean;
  destroy(): void;
  posAtCoords(coords: { left: number; top: number }): { pos: number; inside: number } | null;
  posAtDOM(node: globalThis.Node, offset: number, bias?: number): number;
  coordsAtPos(pos: number, side?: number): { left: number; right: number; top: number; bottom: number };
  nodeDOM(pos: number): globalThis.Node | null;
  /** Internal (see ViewDesc). */
  readonly docView?: ViewDesc;
  /** Internal: reads what the browser changed on the page now rather than a moment later. */
  readonly domObserver?: { flush(): void };
}

// ---- Tables (prosemirror-tables) ----------------------------------------------------------------------------------

/** A table drawn with its column widths (the base class Write's own table view extends). */
export interface TableNodeView extends NodeView {
  dom: HTMLElement;
  table: HTMLTableElement;
  contentDOM: HTMLElement;
  update(node: PMNode): boolean;
}

export interface TableMap {
  readonly width: number;
  readonly height: number;
}

// ---- The bundle ---------------------------------------------------------------------------------------------------

interface Typed {
  Schema: new (spec: { nodes: { [name: string]: NodeSpec }; marks?: { [name: string]: MarkSpec } }) => Schema;
  DOMParser: unknown;
  DOMSerializer: unknown;
  Node: unknown;
  Fragment: unknown;
  Slice: unknown;
  Mark: unknown;
  EditorState: { create(config: { doc: PMNode; plugins?: readonly Plugin<unknown>[]; selection?: Selection }): EditorState };
  Plugin: new <T = unknown>(spec: PluginSpec<T>) => Plugin<T>;
  PluginKey: new <T = unknown>(name?: string) => PluginKey<T>;
  TextSelection: {
    create(doc: PMNode, anchor: number, head?: number): Selection;
    near($pos: ResolvedPos, bias?: number): Selection;
  };
  NodeSelection: abstract new (...args: never[]) => NodeSelection;
  AllSelection: new (doc: PMNode) => Selection;
  Selection: {
    atStart(doc: PMNode): Selection;
    atEnd(doc: PMNode): Selection;
  };
  EditorView: new (place: HTMLElement, props: DirectEditorProps) => EditorView;
  Decoration: {
    widget(pos: number, toDOM: () => globalThis.Node, spec?: { [key: string]: unknown }): Decoration;
    inline(from: number, to: number, attrs: { [name: string]: string }, spec?: { [key: string]: unknown }): Decoration;
  };
  DecorationSet: {
    create(doc: PMNode, decorations: readonly Decoration[]): DecorationSet;
    readonly empty: DecorationSet;
  };
  /** Added by vendor-src/prosemirror/build.mjs: what turns pasted HTML into markup the page's policy allows. */
  setClipboardHtml(f: (html: string) => unknown): void;
  baseKeymap: { readonly [key: string]: Command };
  toggleMark(type: MarkType, attrs?: Attrs | null): Command;
  setBlockType: unknown;
  chainCommands(...commands: Command[]): Command;
  exitCode: Command;
  selectParentNode: unknown;
  deleteSelection: unknown;
  keymap(bindings: { [key: string]: Command }): Plugin;
  history(config?: { depth?: number; newGroupDelay?: number }): Plugin;
  undo: Command;
  redo: Command;
  undoDepth(state: EditorState): number;
  redoDepth(state: EditorState): number;
  inputRules(config: { rules: readonly unknown[] }): Plugin;
  wrappingInputRule(regexp: RegExp, nodeType: NodeType, getAttrs?: Attrs | ((match: RegExpMatchArray) => Attrs | null), joinPredicate?: (match: RegExpMatchArray, node: PMNode) => boolean): unknown;
  InputRule: unknown;
  undoInputRule: unknown;
  sinkListItem(itemType: NodeType): Command;
  liftListItem(itemType: NodeType): Command;
  splitListItem(itemType: NodeType, itemAttrs?: Attrs): Command;
  wrapInList(listType: NodeType, attrs?: Attrs | null): Command;
  tableEditing(options?: { allowTableNodeSelection?: boolean }): Plugin;
  columnResizing(options?: { handleWidth?: number; cellMinWidth?: number; View?: new (node: PMNode, cellMinWidth: number, view: EditorView) => NodeView; lastColumnResizable?: boolean }): Plugin;
  TableView: new (node: PMNode, cellMinWidth: number) => TableNodeView;
  goToNextCell(direction: 1 | -1): Command;
  addRowAfter: Command;
  addRowBefore: Command;
  deleteRow: Command;
  addColumnAfter: Command;
  addColumnBefore: Command;
  deleteColumn: Command;
  mergeCells: Command;
  splitCell: Command;
  deleteTable: Command;
  setCellAttr(name: string, value: unknown): Command;
  isInTable(state: EditorState): boolean;
  selectedRect: unknown;
  CellSelection: unknown;
  fixTables: unknown;
  TableMap: { get(table: PMNode): TableMap };
  dropCursor(options?: { color?: string | false; width?: number; class?: string }): Plugin;
  gapCursor(): Plugin;
}

/** The bundle as the window loads it: one property for each name it exports, each typed as above. */
export type ProseMirrorBundle = { readonly [K in ProseMirrorName]: Typed[K] };

// Last in the file: test/p3-vendor-names.test.ts reads the names from here to the end.
export type ProseMirrorName =
  | 'Schema' | 'DOMParser' | 'DOMSerializer' | 'Node' | 'Fragment' | 'Slice' | 'Mark' | 'EditorState'
  | 'Plugin' | 'PluginKey' | 'TextSelection' | 'NodeSelection' | 'AllSelection' | 'Selection' | 'EditorView' | 'Decoration'
  | 'DecorationSet' | 'setClipboardHtml' | 'baseKeymap' | 'toggleMark' | 'setBlockType' | 'chainCommands' | 'exitCode' | 'selectParentNode'
  | 'deleteSelection' | 'keymap' | 'history' | 'undo' | 'redo' | 'undoDepth' | 'redoDepth' | 'inputRules'
  | 'wrappingInputRule' | 'InputRule' | 'undoInputRule' | 'sinkListItem' | 'liftListItem' | 'splitListItem' | 'wrapInList' | 'tableEditing'
  | 'columnResizing' | 'TableView' | 'goToNextCell' | 'addRowAfter' | 'addRowBefore' | 'deleteRow' | 'addColumnAfter' | 'addColumnBefore'
  | 'deleteColumn' | 'mergeCells' | 'splitCell' | 'deleteTable' | 'setCellAttr' | 'isInTable' | 'selectedRect' | 'CellSelection'
  | 'fixTables' | 'TableMap' | 'dropCursor' | 'gapCursor';
