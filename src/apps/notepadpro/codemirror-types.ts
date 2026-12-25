// The CodeMirror bundle (public/vendor/codemirror.js, built from vendor-src/codemirror/entry.js), for type checking
// only: nothing here runs, and the bundle is not changed. The names are exactly the ones the bundle exports
// (test/p3-vendor-names.test.ts keeps the list the same as the bundle's), so a name it does not have is a type error,
// not undefined when the window runs. The classes and functions Light Code uses are declared with the parts of them
// it uses, written from the libraries' own documentation (no type files of theirs are in this tree); a name Light Code
// does not use yet is `unknown` until it does.

// ---- The text and its state (@codemirror/state) -------------------------------------------------------------------

export interface Line {
  readonly from: number;
  readonly to: number;
  readonly number: number;
  readonly text: string;
}

export interface TextIterator {
  next(skip?: number): this;
  readonly value: string;
  readonly done: boolean;
  readonly lineBreak: boolean;
}

/** A text (never changed in place: a change makes a new one). */
export interface Text {
  readonly length: number;
  readonly lines: number;
  lineAt(pos: number): Line;
  line(n: number): Line;
  sliceString(from: number, to?: number): string;
  eq(other: Text): boolean;
  iter(dir?: 1 | -1): TextIterator;
  toString(): string;
}

export interface SelectionRange {
  readonly from: number;
  readonly to: number;
  readonly anchor: number;
  readonly head: number;
  readonly empty: boolean;
}

export interface EditorSelection {
  readonly ranges: readonly SelectionRange[];
  readonly main: SelectionRange;
}

export interface ChangeDesc {
  mapPos(pos: number, assoc?: number): number;
}

/** What makes an editor what it is: a field, a facet's value, a compartment, a key map... or a list of them. */
export type Extension = { readonly extension: Extension } | readonly Extension[];

export interface StateEffectType<V> {
  of(value: V): StateEffect<V>;
}

export interface StateEffect<V> {
  readonly value: V;
  is<T>(type: StateEffectType<T>): this is StateEffect<T>;
}

export interface StateField<V> {
  readonly extension: Extension;
  /** (Only to tell fields apart by their value's type.) */
  readonly __value?: V;
}

export interface Facet<Input, Output = readonly Input[]> {
  of(value: Input): Extension;
  compute(deps: readonly unknown[], get: (state: EditorState) => Input): Extension;
  /** (Only to tell facets apart by what they give.) */
  readonly __output?: Output;
}

export interface Compartment {
  of(ext: Extension): Extension;
  reconfigure(ext: Extension): StateEffect<unknown>;
}

export interface ChangeSpec {
  from: number;
  to?: number;
  insert?: string;
}

export interface TransactionSpec {
  changes?: ChangeSpec | readonly ChangeSpec[];
  selection?: SelectionRange | EditorSelection | { anchor: number; head?: number };
  effects?: StateEffect<unknown> | readonly StateEffect<unknown>[];
  scrollIntoView?: boolean;
  userEvent?: string;
}

export interface Transaction {
  readonly startState: EditorState;
  readonly state: EditorState;
  readonly changes: ChangeDesc;
  readonly effects: readonly StateEffect<unknown>[];
  readonly docChanged: boolean;
  readonly newDoc: Text;
}

export interface EditorState {
  readonly doc: Text;
  readonly selection: EditorSelection;
  readonly readOnly: boolean;
  readonly tabSize: number;
  field<T>(field: StateField<T>): T;
  field<T>(field: StateField<T>, require: false): T | undefined;
  facet<O>(facet: Facet<unknown, O>): O;
  update(...specs: TransactionSpec[]): Transaction;
  changeByRange(f: (range: SelectionRange) => { range: SelectionRange; changes?: ChangeSpec | readonly ChangeSpec[] }): TransactionSpec;
  sliceDoc(from?: number, to?: number): string;
}

export interface Range<T> {
  readonly from: number;
  readonly to: number;
  readonly value: T;
}

export interface RangeCursor<T> {
  readonly value: T | null;
  readonly from: number;
  readonly to: number;
  next(): void;
}

export interface RangeSet<T> {
  map(changes: ChangeDesc): RangeSet<T>;
  between(from: number, to: number, f: (from: number, to: number, value: T) => void | false): void;
  update(spec: { add?: readonly Range<T>[]; filter?(from: number, to: number, value: T): boolean }): RangeSet<T>;
  iter(from?: number): RangeCursor<T>;
}

export interface RangeSetBuilder<T> {
  add(from: number, to: number, value: T): void;
  finish(): RangeSet<T>;
}

// ---- The editor on the page (@codemirror/view) --------------------------------------------------------------------

export interface Decoration {
  range(from: number, to?: number): Range<Decoration>;
}

export interface GutterMarker {
  toDOM?(view: EditorView): globalThis.Node;
  range(from: number, to?: number): Range<GutterMarker>;
}

export interface ViewUpdate {
  readonly view: EditorView;
  readonly state: EditorState;
  readonly docChanged: boolean;
  readonly selectionSet: boolean;
}

export interface EditorView {
  readonly state: EditorState;
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;
  dispatch(tr: Transaction): void;
  dispatch(...specs: TransactionSpec[]): void;
  setState(state: EditorState): void;
  focus(): void;
  destroy(): void;
}

/** A command on the editor: true when it did something. */
export type Command = (view: EditorView) => boolean;

export interface KeyBinding {
  key?: string;
  run?: Command;
  shift?: Command;
  preventDefault?: boolean;
}

/** A colouring for the old stream modes (assembly, shell, settings files), made into a language by StreamLanguage. */
export interface StreamParser {
  readonly token: unknown;
}

/** What a transaction filter gives back: the transaction, or it with more after it. */
type Filtered = Transaction | TransactionSpec | readonly (Transaction | TransactionSpec)[];

// ---- The bundle ---------------------------------------------------------------------------------------------------

interface Typed {
  EditorState: {
    create(config?: { doc?: string | Text; selection?: EditorSelection | { anchor: number; head?: number }; extensions?: Extension }): EditorState;
    readonly transactionFilter: Facet<(tr: Transaction) => Filtered>;
    readonly allowMultipleSelections: Facet<boolean, boolean>;
    readonly readOnly: Facet<boolean, boolean>;
  };
  Compartment: new () => Compartment;
  StateField: {
    define<V>(config: { create(state: EditorState): V; update(value: V, tr: Transaction): V }): StateField<V>;
  };
  StateEffect: {
    define<V = null>(spec?: { map?(value: V, mapping: ChangeDesc): V | undefined }): StateEffectType<V>;
  };
  EditorSelection: {
    cursor(pos: number): SelectionRange;
    range(anchor: number, head: number): SelectionRange;
    single(anchor: number, head?: number): EditorSelection;
    create(ranges: readonly SelectionRange[], mainIndex?: number): EditorSelection;
  };
  RangeSet: { readonly empty: RangeSet<never> };
  RangeSetBuilder: new <T>() => RangeSetBuilder<T>;
  EditorView: {
    new (config: { parent?: HTMLElement; state?: EditorState }): EditorView;
    readonly decorations: Facet<RangeSet<Decoration> | ((view: EditorView) => RangeSet<Decoration>)>;
    readonly updateListener: Facet<(update: ViewUpdate) => void>;
    readonly contentAttributes: Facet<{ [name: string]: string }>;
    readonly lineWrapping: Extension;
    theme(spec: { [selector: string]: { [property: string]: string } }, options?: { dark?: boolean }): Extension;
  };
  keymap: Facet<readonly KeyBinding[]>;
  lineNumbers(): Extension;
  highlightActiveLine(): Extension;
  highlightActiveLineGutter(): Extension;
  highlightWhitespace(): Extension;
  highlightSpecialChars(): Extension;
  drawSelection(): Extension;
  dropCursor(): Extension;
  rectangularSelection(): Extension;
  crosshairCursor(): Extension;
  gutter(config: { class?: string; markers?: (view: EditorView) => RangeSet<GutterMarker> }): Extension;
  GutterMarker: new () => GutterMarker;
  Decoration: {
    line(spec: { class?: string; attributes?: { [name: string]: string } }): Decoration;
  };
  ViewPlugin: unknown;
  defaultKeymap: readonly KeyBinding[];
  history(): Extension;
  historyKeymap: readonly KeyBinding[];
  indentWithTab: KeyBinding;
  undo: Command;
  redo: Command;
  selectAll: Command;
  search(config?: { top?: boolean }): Extension;
  searchKeymap: readonly KeyBinding[];
  highlightSelectionMatches(): Extension;
  openSearchPanel: Command;
  closeSearchPanel: Command;
  SearchQuery: new (config: { search: string; caseSensitive?: boolean; regexp?: boolean; wholeWord?: boolean; replace?: string }) => SearchQuery;
  setSearchQuery: StateEffectType<SearchQuery>;
  gotoLine: Command;
  findNext: Command;
  findPrevious: Command;
  replaceAll: Command;
  syntaxHighlighting(style: HighlightStyle, options?: { fallback?: boolean }): Extension;
  defaultHighlightStyle: HighlightStyle;
  HighlightStyle: unknown;
  bracketMatching(): Extension;
  foldGutter(): Extension;
  foldKeymap: readonly KeyBinding[];
  indentOnInput(): Extension;
  StreamLanguage: { define(parser: StreamParser): Extension };
  indentUnit: Facet<string, string>;
  closeBrackets(): Extension;
  closeBracketsKeymap: readonly KeyBinding[];
  tags: unknown;
  javascript(config?: { jsx?: boolean; typescript?: boolean }): Extension;
  json(): Extension;
  html(): Extension;
  css(): Extension;
  markdown(): Extension;
  python(): Extension;
  php(): Extension;
  sql(): Extension;
  xml(): Extension;
  yaml(): Extension;
  gas: StreamParser;
  shell: StreamParser;
  properties: StreamParser;
  /** The Markdown parser (its type, MarkdownParser, is in markdown.ts, which reads its trees). */
  markdownParser: { configure(extension: unknown): unknown };
  GFM: unknown;
}

/** A search the Find panel runs (a pattern, or words). */
export interface SearchQuery {
  readonly search: string;
  readonly caseSensitive: boolean;
  readonly regexp: boolean;
  readonly wholeWord: boolean;
  readonly replace: string;
  /** False for an empty search or a pattern that does not compile (it is then never run). */
  readonly valid: boolean;
}

/** A way of colouring the text (opaque here). */
export interface HighlightStyle {
  readonly module: unknown;
}

/** The bundle as the window loads it: one property for each name it exports, each typed as above. */
export type CodeMirrorBundle = { readonly [K in CodeMirrorName]: Typed[K] };

// Last in the file: test/p3-vendor-names.test.ts reads the names from here to the end.
export type CodeMirrorName =
  | 'EditorState' | 'Compartment' | 'StateField' | 'StateEffect' | 'EditorSelection' | 'RangeSet' | 'RangeSetBuilder' | 'EditorView'
  | 'keymap' | 'lineNumbers' | 'highlightActiveLine' | 'highlightActiveLineGutter' | 'highlightWhitespace' | 'highlightSpecialChars' | 'drawSelection' | 'dropCursor'
  | 'rectangularSelection' | 'crosshairCursor' | 'gutter' | 'GutterMarker' | 'Decoration' | 'ViewPlugin' | 'defaultKeymap' | 'history'
  | 'historyKeymap' | 'indentWithTab' | 'undo' | 'redo' | 'selectAll' | 'search' | 'searchKeymap' | 'highlightSelectionMatches'
  | 'openSearchPanel' | 'closeSearchPanel' | 'SearchQuery' | 'setSearchQuery' | 'gotoLine' | 'findNext' | 'findPrevious' | 'replaceAll'
  | 'syntaxHighlighting' | 'defaultHighlightStyle' | 'HighlightStyle' | 'bracketMatching' | 'foldGutter' | 'foldKeymap' | 'indentOnInput' | 'StreamLanguage'
  | 'indentUnit' | 'closeBrackets' | 'closeBracketsKeymap' | 'tags' | 'javascript' | 'json' | 'html' | 'css'
  | 'markdown' | 'python' | 'php' | 'sql' | 'xml' | 'yaml' | 'gas' | 'shell'
  | 'properties' | 'markdownParser' | 'GFM';
