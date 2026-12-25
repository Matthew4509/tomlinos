// The names the CodeMirror bundle exports (public/vendor/codemirror.js, built from vendor-src/codemirror/entry.js), for type checking
// only: nothing here runs, and the bundle is not changed. A name it does not export is a type error, not undefined
// when the window runs (test/p3-vendor-names.test.ts keeps this list the same as the bundle's). Each name is still
// typed `any`: typing the editor's own classes and functions is the next step.
/* eslint-disable @typescript-eslint/no-explicit-any */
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

/** The bundle as the window loads it (one property for each name it exports). */
export type CodeMirrorBundle = { readonly [K in CodeMirrorName]: any };
