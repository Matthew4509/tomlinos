// The names the ProseMirror bundle exports (public/vendor/prosemirror.js, built from vendor-src/prosemirror/entry.js), for type checking
// only: nothing here runs, and the bundle is not changed. A name it does not export is a type error, not undefined
// when the window runs (test/p3-vendor-names.test.ts keeps this list the same as the bundle's). Each name is still
// typed `any`: typing the editor's own classes and functions is the next step.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type ProseMirrorName =
  | 'Schema' | 'DOMParser' | 'DOMSerializer' | 'Node' | 'Fragment' | 'Slice' | 'Mark' | 'EditorState'
  | 'Plugin' | 'PluginKey' | 'TextSelection' | 'NodeSelection' | 'AllSelection' | 'Selection' | 'EditorView' | 'Decoration'
  | 'DecorationSet' | 'setClipboardHtml' | 'baseKeymap' | 'toggleMark' | 'setBlockType' | 'chainCommands' | 'exitCode' | 'selectParentNode'
  | 'deleteSelection' | 'keymap' | 'history' | 'undo' | 'redo' | 'undoDepth' | 'redoDepth' | 'inputRules'
  | 'wrappingInputRule' | 'InputRule' | 'undoInputRule' | 'sinkListItem' | 'liftListItem' | 'splitListItem' | 'wrapInList' | 'tableEditing'
  | 'columnResizing' | 'TableView' | 'goToNextCell' | 'addRowAfter' | 'addRowBefore' | 'deleteRow' | 'addColumnAfter' | 'addColumnBefore'
  | 'deleteColumn' | 'mergeCells' | 'splitCell' | 'deleteTable' | 'setCellAttr' | 'isInTable' | 'selectedRect' | 'CellSelection'
  | 'fixTables' | 'TableMap' | 'dropCursor' | 'gapCursor';

/** The bundle as the window loads it (one property for each name it exports). */
export type ProseMirrorBundle = { readonly [K in ProseMirrorName]: any };
