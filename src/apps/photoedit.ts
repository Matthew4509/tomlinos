// Photo Editor: a light GIMP. Layers (blend modes, see-through amount, lock, editable text layers), selections
// (rectangle, ellipse, lasso, magic wand, soft edges), painting (brush, eraser, shapes, fill, gradient, with size,
// hardness, opacity, spacing and pen pressure), retouching (clone, heal, smudge, dodge / burn, blur / sharpen), colour
// (levels, curves, hue / saturation, colour balance, threshold, posterise, desaturate), move / scale / turn, crop,
// resize, canvas size, filters with settings (blurs, sharpen, noise, pixelate, emboss, edges, vignette), undo and redo; text with an outline; Meme (bars and text boxes, photoedit/meme.ts);
// opens and saves PNG, JPEG, WebP and OpenRaster (.ora, layers kept). The desktop's menu bar and toolbars
// (shell/menubar.ts, shell/toolbars.ts): Standard, Tools (down the left) and Tool options, kept per person.
// All our own code; the sums are in photoedit/*.ts. A picture is only ever drawn into a canvas, so nothing inside a
// file (an SVG's script, say) can run.
import { css, h, on } from '../core/dom.ts';
import { formatSize } from '../core/format.ts';
import { baseName, nameKey, parentPath, splitExtension, uniqueName } from '../fs/names.ts';
import { pickFile, pickSave, type FileTypeChoice } from '../shell/filepicker.ts';
import { extensionOf } from '../shell/filetypes.ts';
import type { AppDef, AppHandle } from '../shell/types.ts';
import type { MenuItem } from '../shell/menu.ts';
import { classicBar, type BarItem, type ClassicBar, type ToolButton } from '../shell/menubar.ts';
import type { ToolbarSpec } from '../shell/toolbars.ts';
import { toolIcon, type ToolIconId } from '../shell/toolicons.ts';
import { mediaTypeOf } from './media.ts';
import { MAX_PICTURE_PIXELS, pictureTooBig } from '../core/imagesize.ts';
import { APPS } from './catalog.ts';
import { createDocWindow, type DocSnapshot, type DocTarget } from '../shell/docwindow.ts';
import { createRecovery } from '../shell/recovery.ts';
import { settingsFile } from '../shell/jsonfile.ts';
import { factsOf, openedFile, overOpened, type OpenedFile } from './photoedit/fileinfo.ts';
import { BLUR, convolve3, floodFill, hexToRgba, keepShape, mixPixel, rgbToHex, SHARPEN } from './photoedit/pixels.ts';
import { desaturate, invert, sepia } from './photoedit/colour.ts';
import { Doc, makeCanvas, makeLayer, makeMask, maskToAlpha, paintText, surfaceOf, textBounds, type Layer } from './photoedit/doc.ts';
import { clipRect, group, PixelPatch, TILE, unionRect, type HistoryMark, type Rect } from './photoedit/history.ts';
import { combine, cropMask, ellipseMask, feather, flipMaskIn, invertMask, polygonMask, rectMask, rectSize, wandMask, type Combine, type Mask, type Point } from './photoedit/selection.ts';
import { blurSharpenDab, cloneDab, DabPath, dabRect, dodgeBurnDab, healDab, makeCarry, makeStroke, smudgeDab, type Carry, type Dab, type StrokeState } from './photoedit/retouch.ts';
import { blendInfo, copyName, moveItem, nextName, noRoomForLayer } from './photoedit/layers.ts';
import { buildOra, MAX_SIDE, openOra, OraProblem, thumbSize, type OraLayer, type TextOutline, type TextSpec } from './photoedit/ora.ts';
import { boxBounds, corners, dragBox, HANDLES, handlePoint, hitHandle, isIdentity, type Box, type Handle } from './photoedit/transform.ts';
import { autoOutline, FONT_FAMILIES } from './photoedit/text.ts';
import { adjust, ADJUST_TITLES, type AdjustKind } from './photoedit/adjust-ui.ts';
import { FILTER_TITLES, runFilterWindow, type FilterKind } from './photoedit/filter-ui.ts';
import { layersPanel } from './photoedit/layers-ui.ts';
import { barsOn, carryBars, keepBarsOn, memePanel, readBars, readSavedBars, savedBars, type BarsSettings } from './photoedit/meme.ts';

const MAX_FILE = 60 * 1024 * 1024;
/** Beyond this many pixels a picture is refused (about 200 MB once decoded, for one layer). */
const MAX_PIXELS = MAX_PICTURE_PIXELS;
/** The most letters a text layer holds. */
const MAX_TEXT = 10000;
const SAVE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', ora: 'image/openraster' };
const OPEN_EXTS = ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico', 'ora'];
/** The kinds Save as offers, in the window's list. */
const SAVE_CHOICES: FileTypeChoice[] = [
  { label: 'PNG picture', ext: ['png'] },
  { label: 'JPEG picture', ext: ['jpg', 'jpeg'] },
  { label: 'WebP picture', ext: ['webp'] },
  { label: 'OpenRaster with layers', ext: ['ora'] },
];
/** The kinds Open offers: every picture first, then each kind on its own. */
const OPEN_CHOICES: FileTypeChoice[] = [
  { label: 'All pictures', ext: OPEN_EXTS },
  { label: 'PNG picture', ext: ['png'] },
  { label: 'JPEG picture', ext: ['jpg', 'jpeg', 'jfif'] },
  { label: 'GIF picture', ext: ['gif'] },
  { label: 'WebP picture', ext: ['webp'] },
  { label: 'AVIF picture', ext: ['avif'] },
  { label: 'BMP picture', ext: ['bmp'] },
  { label: 'SVG drawing', ext: ['svg'] },
  { label: 'Icon', ext: ['ico'] },
  { label: 'OpenRaster with layers', ext: ['ora'] },
];
const ZOOMS = [0.05, 0.1, 0.17, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];

type Tool =
  | 'move' | 'rselect' | 'eselect' | 'lasso' | 'wand' | 'crop' | 'brush' | 'eraser' | 'fill' | 'gradient' | 'line' | 'arrow'
  | 'rect' | 'ellipse' | 'text' | 'picker' | 'clone' | 'heal' | 'smudge' | 'dodge' | 'blur' | 'hand';
/** id, picture (toolicons.ts), name, key (a capital letter means with Shift). */
const TOOLS: Array<[Tool, ToolIconId, string, string]> = [
  ['move', 'move', 'Move, stretch and turn', 'v'], ['rselect', 'select-rect', 'Select a rectangle', 'm'],
  ['eselect', 'select-ellipse', 'Select an ellipse', 'M'], ['lasso', 'lasso', 'Lasso: drag freely, or click corner by corner', 'f'],
  ['wand', 'magic-wand', 'Magic wand: select by colour', 'w'], ['crop', 'crop', 'Crop', 'c'],
  ['brush', 'brush', 'Brush', 'b'], ['eraser', 'eraser', 'Eraser (to see-through)', 'e'],
  ['fill', 'fill-bucket', 'Fill (paint bucket)', 'g'], ['gradient', 'gradient', 'Gradient', 'G'],
  ['line', 'line', 'Line', 'l'], ['arrow', 'arrow-line', 'Arrow', 'a'],
  ['rect', 'rectangle', 'Rectangle', 'r'], ['ellipse', 'ellipse', 'Ellipse', 'o'],
  ['text', 'text', 'Text', 't'], ['picker', 'eyedropper', 'Pick a colour from the picture', 'i'],
  ['clone', 'clone-stamp', 'Clone stamp (Alt+click where to copy from)', 's'], ['heal', 'heal', 'Heal (Alt+click where to copy from)', 'j'],
  ['smudge', 'smudge', 'Smudge', 'u'], ['dodge', 'dodge-burn', 'Dodge / burn (lighten / darken)', 'n'],
  ['blur', 'blur-sharpen', 'Blur / sharpen brush', 'y'], ['hand', 'hand', 'Move around (or hold Space)', 'h'],
];
/** Where the toolbars' places are kept per person. */
const SETTINGS = '/System/photoedit.json';
const keyName = (k: string) => (k === k.toUpperCase() && k !== k.toLowerCase() ? `Shift+${k}` : k.toUpperCase());
const PAINT_TOOLS: Tool[] = ['brush', 'eraser', 'clone', 'heal', 'smudge', 'dodge', 'blur'];
const RETOUCH: Tool[] = ['clone', 'heal', 'smudge', 'dodge', 'blur'];
const SHAPES: Tool[] = ['line', 'arrow', 'rect', 'ellipse'];
const SELECTS: Tool[] = ['rselect', 'eselect', 'lasso', 'wand'];

export const photoEditApp: AppDef = {
  ...APPS.photoedit,
  launch: (app, arg) => run(app, arg),
};

/** What the clipboard holds when it was copied here, with where it came from. `png` is the size of the PNG put on the
 *  system clipboard too, so a paste can tell it is our own copy and put it back in the same place. */
let internalClip: { canvas: HTMLCanvasElement; x: number; y: number; png: number } | null = null;

/** What a save writes, taken as it starts: the file's bytes, where they go, and how the picture stood then (a change
 *  made while the save is on its way stays unsaved; layers put into a flat file leave the picture unsaved). */
type PictureSnapshot = DocSnapshot & { dest: string; edits: number; at: HistoryMark; flatLayers: boolean };

async function run(app: AppHandle, arg: string | undefined): Promise<void> {
  const shell = app.shell;
  app.root.classList.add('pe');
  /** The file the window has open (kept in step by the document window below, `file`). */
  let path: string | null = null;
  let dirty = false;
  /** Bumped by each Open: only the last one chosen may land. */
  let openGen = 0;
  /** Where the undo history stood when the picture was last saved or opened (null: no such place, as after a flat
   *  save of layers), so undoing or redoing back to it is "saved" again. */
  let clean: HistoryMark | null = null;
  /** Counts changes, so a change made while a save is on its way stays marked unsaved. */
  let edits = 0;
  const maskCount = () => doc.layers.filter(l => l.mask).length;
  /** A recovered picture's old name and folder, offered when it is saved (it has no file of its own yet). */
  let recoveredName: string | null = null;
  let recoveredFolder: string | null = null;
  /** True while an Adjust or Filter window is open: its preview is drawn on the layer itself, not yet applied. */
  let previewing = false;
  // A copy of unsaved work every two minutes, offered back if the page stops before it is saved. The copy is
  // OpenRaster (.ora), so the layers come back too.
  const recovery = createRecovery(shell, app.signal, {
    appId: 'photoedit', folder: '/System/photoedit-recovery', ext: '.ora',
    appName: 'Photo Editor', one: 'picture', many: 'pictures',
    unsaved: () => dirty,
    token: () => edits,
    snapshot: () => encode('ora'),
    note: () => ({ label: path ? baseName(path) : recoveredName ?? 'Untitled.png', path }),
    // Not while a preview is on the layer: the copy would hold a change never applied, with no undo step for it.
    canKeep: () => !previewing,
  });
  let zoom = 1;
  let tool: Tool = 'brush';
  /** Paths for which the person agreed that a flat file (PNG, JPEG, WebP) drops the layers. */
  const flatAgreed = new Set<string>();
  /** Paths for which the person agreed that a JPEG turns see-through parts white. */
  const whiteAgreed = new Set<string>();
  /** The file opened, if it moves (more frames than the first), holds what saving over it would take out, or (an .ora)
   *  was changed by opening it. */
  let opened: OpenedFile | null = null;

  // ---- The picture: layers drawn together into one canvas, and one on top for outlines and handles ----
  const display = h('canvas', { class: 'pe-doc', width: 800, height: 600 });
  const over = h('canvas', { class: 'pe-over', width: 800, height: 600, 'aria-hidden': 'true' });
  const octx = over.getContext('2d')!;
  const doc = new Doc(display, 800, 600);
  let [strokeCanvas, strokeCtx] = makeCanvas(800, 600);
  const sheet = h('div', { class: 'pe-sheet' }, display, over);
  const stage = h('div', { class: 'pe-stage', tabindex: '0', 'aria-label': 'Picture' }, sheet);

  // ---- Controls (the menu bar and toolbars are made further down, once everything they reach is there) ----
  const tool$ = (label: string, title: string, extra: Record<string, string> = {}) => h('button', { type: 'button', class: 'tool wide', title, ...extra }, label);
  let bar: ClassicBar | null = null;

  const colour = h('input', { type: 'color', value: '#d62828', 'aria-label': 'Colour', title: 'Colour' });
  const colour2 = h('input', { type: 'color', value: '#ffffff', 'aria-label': 'Second colour', title: 'Second colour (gradients, Edit > Fill with the second colour)' });
  const swapBtn = h('button', { type: 'button', class: 'tool pe-swap', title: 'Swap the two colours (X)', 'aria-label': 'Swap colours' }, toolIcon('swap-colours'));
  const range = (label: string, min: number, max: number, value: number, unit: string, title: string) => {
    const input = h('input', { type: 'range', min, max, value, 'aria-label': label, title });
    const out = h('span', { class: 'pe-num' }, `${value}${unit}`);
    on(input, 'input', () => (out.textContent = `${input.value}${unit}`), app.signal);
    const wrap = h('label', { class: 'pe-opt', title }, label, input, out);
    return { input, out, wrap, unit, get value() {
      return Number(input.value);
    }, set(v: number) {
      input.value = String(v);
      out.textContent = `${input.value}${unit}`;
    } };
  };
  const size = range('Size', 1, 400, 8, ' px', 'Brush and line size ([ and ] change it)');
  const hardness = range('Hardness', 0, 100, 100, '%', 'How sharp the brush edge is (0 = soft all the way)');
  const opacity = range('Opacity', 1, 100, 100, '%', 'How strongly the tool paints');
  const spacing = range('Spacing', 1, 100, 10, '%', 'How far apart the brush touches along a stroke (as a share of its size)');
  const fillBox = h('input', { type: 'checkbox', 'aria-label': 'Filled shape' });
  const fillLabel = h('label', { class: 'pe-opt' }, fillBox, 'Filled');
  const tolerance = range('Tolerance', 0, 255, 32, '', 'How different a colour may be and still count');
  const joined = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Joined areas only' });
  const joinedLabel = h('label', { class: 'pe-opt', title: 'Untick to pick every pixel of that colour, wherever it is' }, joined, 'Joined areas only');
  const featherBox = h('input', { type: 'number', class: 'field num', min: 0, max: 200, value: 0, 'aria-label': 'Soft edge (pixels)' });
  const featherLabel = h('label', { class: 'pe-opt', title: 'Softens the edge of each new selection by this many pixels' }, 'Soft edge', featherBox);
  const gradShape = h('select', { class: 'field', 'aria-label': 'Gradient shape' }, h('option', { value: 'linear' }, 'Straight'), h('option', { value: 'radial' }, 'Round'));
  const gradClear = h('input', { type: 'checkbox', 'aria-label': 'To see-through' });
  const gradLabel = h('span', { class: 'pe-opt' }, gradShape, h('label', { class: 'pe-opt' }, gradClear, 'To see-through'));
  const dodgeMode = h('select', { class: 'field', 'aria-label': 'Dodge or burn' }, h('option', { value: 'dodge' }, 'Dodge (lighten)'), h('option', { value: 'burn' }, 'Burn (darken)'));
  const blurMode = h('select', { class: 'field', 'aria-label': 'Blur or sharpen' }, h('option', { value: 'blur' }, 'Blur'), h('option', { value: 'sharpen' }, 'Sharpen'));
  const hint = h('span', { class: 'pe-hint' });
  const cropApply = tool$('Crop to the box', 'Crop (Enter)');
  const cropCancel = tool$('Cancel', 'Cancel (Escape)');
  const cropBar = h('span', { class: 'pe-opt pe-cropbar', hidden: true }, cropApply, cropCancel);
  const xfApply = tool$('Apply', 'Apply the move (Enter)');
  const xfCancel = tool$('Cancel', 'Put it back (Escape)');
  const xfBar = h('span', { class: 'pe-opt pe-cropbar', hidden: true }, xfApply, xfCancel);
  // The Text tool's outline, for the next words written (a text layer's own is in its Change the text window).
  const outlineOn = h('input', { type: 'checkbox', 'aria-label': 'Outline round the letters' });
  const outlineCol = h('input', { type: 'color', value: '#000000', 'aria-label': 'Outline colour', title: 'Outline colour' });
  const outlineW = h('input', { type: 'number', class: 'field num', min: 1, max: 20, placeholder: 'auto', 'aria-label': 'Outline width in pixels (empty: a twelfth of the text size)', title: 'Outline width in pixels, 1 to 20 (empty: a twelfth of the text size)' });
  const outlinePreset = tool$('White with black outline', 'White letters with a black outline: sets both colours');
  const outlineOpts = h('span', { class: 'pe-opt pe-outline' }, h('label', { class: 'pe-opt', title: 'Draw an outline round the letters, behind them' }, outlineOn, 'Outline'), outlineCol,
    h('label', { class: 'pe-opt' }, 'Width', outlineW), outlinePreset);
  /** The outline the Text tool's options ask for (none when it is off). */
  const outlineChosen = (): { outline?: TextOutline } => {
    if (!outlineOn.checked) return {};
    const w = Number(outlineW.value);
    return { outline: { colour: outlineCol.value, width: outlineW.value.trim() && Number.isFinite(w) ? Math.min(20, Math.max(1, Math.round(w))) : 0 } };
  };
  on(outlinePreset, 'click', () => {
    colour.value = '#ffffff';
    outlineOn.checked = true;
    outlineCol.value = '#000000';
  }, app.signal);
  const options = h('div', { class: 'pe-options' }, colour, swapBtn, colour2, size.wrap, hardness.wrap, opacity.wrap, spacing.wrap, fillLabel,
    tolerance.wrap, joinedLabel, featherLabel, gradLabel, dodgeMode, blurMode, outlineOpts, cropBar, xfBar, hint);

  const status = h('div', { class: 'statusbar pe-status', role: 'status' });
  const where = h('span', { class: 'pe-where' });

  // ---- Layers ----
  const panel = layersPanel(doc, {
    activate: layer => {
      settle();
      doc.active = layer;
      panel.refresh();
      refresh();
    },
    editMask: (layer, on) => {
      settle();
      doc.active = layer;
      setMaskEdit(on);
    },
    add: () => addLayer(),
    duplicate: () => duplicateLayer(),
    remove: () => deleteLayer(),
    raise: () => shiftLayer(1),
    lower: () => shiftLayer(-1),
    mergeDown: () => mergeDown(),
    rename: layer => void renameLayer(layer),
    setVisible: (layer, visible) => {
      settle();
      doc.setMeta(visible ? 'Show layer' : 'Hide layer', layer, { visible });
    },
    setOpacity: (layer, value, from) => {
      settle();
      layer.opacity = from;
      if (value !== from) doc.setMeta('Layer opacity', layer, { opacity: value });
      else doc.render();
    },
    setMode: (layer, mode) => {
      settle();
      doc.setMeta('Blend mode', layer, { mode });
    },
    setLocked: (layer, locked) => {
      settle();
      doc.setMeta(locked ? 'Lock layer' : 'Unlock layer', layer, { locked });
    },
    moveTo: (layer, index) => {
      settle();
      const from = doc.indexOf(layer);
      if (from === index) return;
      doc.setLayers('Move layer', moveItem(doc.layers, from, index), layer);
    },
  }, app.signal);

  const settingsKept = settingsFile(shell.fs, SETTINGS);
  /**
   * Keeps one setting in /System/photoedit.json; whatever else is kept there (by another window) stays. A file that
   * cannot be read just now is not written over: the setting is simply not kept this time.
   */
  function keepSetting(key: 'toolbars' | 'meme', value: unknown): void {
    settingsKept.keep({ [key]: value }).catch(() => {
      // Not kept this time; the window still works.
    });
  }

  // ---- Meme: bars and text boxes (photoedit/meme.ts), in a panel beside the picture ----
  /** The bars last chosen (kept per person with the toolbars' places). */
  let memeBars: BarsSettings = readBars(null);
  const meme = memePanel({
    doc, signal: app.signal,
    resizeCanvas: (label, nw, nh, ox, oy) => resizeCanvas(label, nw, nh, ox, oy),
    noRoom: extra => noRoomForLayer(doc.width, doc.height, doc.withMasks().length + extra - 1, maskCount()),
    alert: (title, text) => void shell.dialogs.alert(title, text),
    settle: () => settle(),
    redraw: () => drawOverlay(),
    refresh: () => {
      panel.refresh();
      refresh();
    },
    zoom: () => zoom,
    get bars() {
      return memeBars;
    },
    keepBars: s => {
      memeBars = s;
      keepSetting('meme', s);
    },
    onClose: () => {
      css(over, { cursor: null });
      stage.focus({ preventScroll: true });
    },
  });

  const body = h('div', { class: 'pe-body' }, stage, meme.el, panel.el);
  const foot = h('div', { class: 'pe-foot' }, status, where);

  // ---- Showing ----
  function paintZoom() {
    const w = Math.max(1, Math.round(doc.width * zoom));
    const hgt = Math.max(1, Math.round(doc.height * zoom));
    for (const c of [display, over]) css(c, { width: w, height: hgt });
    css(sheet, { width: w, height: hgt });
    // Big zoom shows the pixels; small zoom smooths them.
    display.classList.toggle('pixelated', zoom >= 2);
    drawOverlay();
    refresh();
  }
  /** True until the person zooms by hand: the picture then follows the window's size. */
  let autoFit = true;
  function fit() {
    autoFit = true;
    if (!stage.clientWidth) return void requestAnimationFrame(() => stage.clientWidth && fit());
    const w = stage.clientWidth - 24;
    const hgt = stage.clientHeight - 24;
    zoom = Math.max(0.02, Math.min(1, w / doc.width, hgt / doc.height));
    paintZoom();
  }
  function actualSize() {
    autoFit = false;
    zoom = 1;
    paintZoom();
  }
  function stepZoom(dir: 1 | -1) {
    const next = dir > 0 ? ZOOMS.find(z => z > zoom + 1e-6) : [...ZOOMS].reverse().find(z => z < zoom - 1e-6);
    if (next) {
      autoFit = false;
      zoom = next;
      paintZoom();
    }
  }
  function refresh() {
    // The toolbars ask their getters again (Undo and Redo greyed, the tool pressed); Undo and Redo say what they take.
    bar?.refresh();
    const std = bar?.toolbarEl('standard');
    const undoEl = std?.querySelector<HTMLElement>('[data-tool="undo"]');
    const redoEl = std?.querySelector<HTMLElement>('[data-tool="redo"]');
    if (undoEl) undoEl.title = doc.history.undoList.length ? `Undo ${doc.history.undoList[doc.history.undoList.length - 1].label} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
    if (redoEl) redoEl.title = doc.history.redoList.length ? `Redo ${doc.history.redoList[doc.history.redoList.length - 1].label} (Ctrl+Y)` : 'Redo (Ctrl+Y)';
    const name = path ? baseName(path) : recoveredName ?? 'Untitled.png';
    // A move not yet applied is a change too (closing the window asks first).
    const unsaved = dirty || !!xf;
    if (!unsaved) recovery.drop();
    // No star here: the taskbar marks a window with unsaved changes itself (one star, not two).
    app.setTitle(`${name} - Photo Editor`);
    app.setDirty(unsaved);
    const on = doc.onMask ? `on the mask of “${doc.active.name}”` : `on “${doc.active.name}”`;
    const layers = doc.layers.length > 1 ? `  ·  ${doc.layers.length} layers, ${on}` : doc.onMask ? `  ·  ${on}` : '';
    status.textContent = `${name}  ·  ${doc.width} × ${doc.height} pixels${layers}  ·  ${Math.round(zoom * 100)}%${unsaved ? '  ·  not saved' : ''}`;
  }
  function note(text: string) {
    hint.textContent = text;
  }

  doc.onStep = () => {
    dirty = !doc.history.isAt(clean);
    edits++;
    refresh();
  };
  doc.onChange = what => {
    if (what === 'size') {
      over.width = doc.width;
      over.height = doc.height;
      [strokeCanvas, strokeCtx] = makeCanvas(doc.width, doc.height);
      // Anything drawn over the picture belonged to the old size (a crop box, a lasso): gone, before the redraw.
      cropBox = null;
      cropBar.hidden = true;
      if (!xf) xfBar.hidden = true;
      lasso = null;
      selBox = null;
      preview = (tool === 'clone' || tool === 'heal') && cloneSrc ? cloneMarker : null;
      antsPath = null;
      fit();
      panel.refresh();
      meme.sync();
    } else if (what === 'layers') {
      panel.refresh();
      meme.sync();
      refresh();
    } else if (what === 'selection') {
      antsPath = null;
      drawOverlay();
    } else panel.refreshThumbs();
  };

  // ---- The outline layer: marching ants, boxes, handles ----
  let antsPath: Path2D | null = null;
  let antsPhase = 0;
  /** What the current tool draws over the picture (a box being dragged, a lasso, handles). */
  let preview: ((c: CanvasRenderingContext2D, px: number) => void) | null = null;
  function drawOverlay() {
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, over.width, over.height);
    const px = 1 / zoom;
    if (doc.edges.length) {
      if (!antsPath) {
        antsPath = new Path2D();
        const e = doc.edges;
        for (let i = 0; i < e.length; i += 4) {
          antsPath.moveTo(e[i], e[i + 1]);
          antsPath.lineTo(e[i + 2], e[i + 3]);
        }
      }
      octx.lineWidth = px;
      octx.strokeStyle = '#000000';
      octx.setLineDash([]);
      octx.stroke(antsPath);
      octx.strokeStyle = '#ffffff';
      octx.setLineDash([4 * px, 4 * px]);
      octx.lineDashOffset = -antsPhase * px;
      octx.stroke(antsPath);
      octx.setLineDash([]);
    }
    preview?.(octx, px);
    meme.drawOverlay(octx, px);
  }
  const ants = window.setInterval(() => {
    // A selection with a huge outline (a magic wand on a noisy photo) is drawn once, not animated.
    if (!doc.edges.length || doc.edges.length > 400_000 || !app.root.isConnected) return;
    antsPhase = (antsPhase + 1) % 8;
    drawOverlay();
  }, 200);
  app.signal.addEventListener('abort', () => clearInterval(ants));

  // ---- Undo ----
  function undo() {
    if (xf) return cancelTransform();
    if (lasso) return endLasso();
    // Words being typed into a Meme box are a step of their own first.
    meme.commitTyping();
    // A stroke or drag still under the pointer is finished first, so Undo takes back that (not the step before it).
    finishGesture();
    doc.cancelPending();
    // A size shown for what was undone would be wrong now.
    where.textContent = '';
    if (doc.history.undo()) changed();
  }
  function redo() {
    settle();
    if (doc.history.redo()) changed();
  }
  function changed() {
    dirty = !doc.history.isAt(clean);
    edits++;
    panel.refresh();
    meme.sync();
    refresh();
    drawOverlay();
  }

  // ---- Opening and saving ----
  function blank(w: number, hgt: number, white: boolean) {
    const layer = makeLayer(w, hgt, 'Background');
    if (white) {
      layer.ctx.fillStyle = '#ffffff';
      layer.ctx.fillRect(0, 0, w, hgt);
    }
    xf = null;
    cropBox = null;
    lasso = null;
    preview = null;
    doc.reset(w, hgt, [layer]);
    file.open(null);
    dirty = false;
    clean = doc.history.mark();
    recoveredName = null;
    recoveredFolder = null;
    opened = null;
    flatAgreed.clear();
    panel.refresh();
    fit();
  }

  async function decode(bytes: Uint8Array, name: string): Promise<CanvasImageSource & { width: number; height: number }> {
    const type = mediaTypeOf(name) ?? (name.toLowerCase().endsWith('.png') ? 'image/png' : 'application/octet-stream');
    const blob = new Blob([bytes as BlobPart], { type });
    if (type !== 'image/svg+xml') {
      try {
        // A phone photo turned by its EXIF note opens upright.
        return await createImageBitmap(blob, { imageOrientation: 'from-image' });
      } catch {
        // Fall through to an <img>, which knows a few more kinds.
      }
    }
    // An <img> never runs an SVG's scripts or loads what it links to.
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const closeImage = (img: CanvasImageSource) => {
    if ('close' in img && typeof img.close === 'function') img.close();
  };

  /** Opens an .ora into the editor; the changes opening it made (said to the person here) are returned. `still`: false
   *  once read means the window no longer wants it (null is returned, the picture left as it is). `land`: tells the
   *  document window, at the moment the picture is replaced, which file it now holds (none, for a recovered copy). */
  async function openOraFile(bytes: Uint8Array, still: () => boolean | Promise<boolean> = () => true, land: () => void = () => file.open(null)): Promise<string[] | null> {
    const ora = await openOra(bytes);
    const notes = [...ora.notes];
    const { width: w, height: hgt } = ora.stack;
    const layers: Layer[] = [];
    // The file lists the top layer first; the editor keeps the bottom first.
    for (const l of [...ora.stack.layers].reverse()) {
      const layer = makeLayer(w, hgt, l.name, { visible: l.visible, opacity: l.opacity, mode: l.mode, locked: l.locked, text: l.text ?? null });
      // A layer saved here with a mask: its pixels before masking, and the mask, so the mask can be edited again.
      let masked = false;
      if (l.mask) {
        let full: Awaited<ReturnType<typeof decode>> | null = null;
        try {
          full = await decode(await ora.partPng(l.mask.unmasked, l), 'layer.png');
          const grey = await decode(await ora.partPng(l.mask.mask, l), 'mask.png');
          layer.ctx.drawImage(full, Math.round(l.x), Math.round(l.y));
          layer.mask = makeLayer(w, hgt, 'Mask');
          layer.mask.ctx.drawImage(grey, Math.round(l.x), Math.round(l.y));
          closeImage(grey);
          masked = true;
        } catch {
          layer.ctx.clearRect(0, 0, w, hgt);
          layer.mask = null;
          // Its words would draw again over what the mask hid: kept as the pixels seen.
          layer.text = null;
          notes.push(`The mask of “${l.name}” could not be read: the layer is kept as it looked, without a mask.`);
        } finally {
          if (full) closeImage(full);
        }
      }
      if (!masked) {
        const img = await decode(await ora.layerPng(l), 'layer.png');
        layer.ctx.drawImage(img, Math.round(l.x), Math.round(l.y));
        if (l.x < 0 || l.y < 0 || l.x + img.width > w || l.y + img.height > hgt) notes.push(`Part of “${l.name}” reaches past the edge of the picture: that part was cut off.`);
        closeImage(img);
      }
      // A meme's bars saved for this size are bars again, so choosing bars once more changes them, not adds a pair.
      const bars = readSavedBars(l.bars, w, hgt);
      if (bars) keepBarsOn(layer.canvas, bars);
      layers.push(layer);
    }
    if (!(await still())) return null;
    xf = null;
    doc.reset(w, hgt, layers);
    land();
    if (notes.length) await shell.dialogs.alert('Opened, with changes', `Photo Editor opened this layered picture, but:\n\n• ${notes.join('\n• ')}`);
    return notes;
  }

  async function openPath(p: string): Promise<boolean> {
    // A picture still loading when New, another Open or a paste as a new picture replaced it is dropped when it lands.
    const mine = ++openGen, gen = file.generation, editsAt = edits;
    const stale = () => mine !== openGen || !file.current(gen);
    const dropped = () => {
      if (!file.current(gen) && mine === openGen) shell.toast(`“${baseName(p)}” was not opened: another picture was started while it was loading.`);
      if (mine === openGen) refresh();
      return false;
    };
    try {
      const entry = await shell.fs.stat(p);
      if (!entry || entry.kind !== 'file') throw new Error('gone');
      if (stale()) return dropped();
      if (entry.size > MAX_FILE) {
        await shell.dialogs.alert('Too big to open', `“${entry.name}” is ${formatSize(entry.size)}. Photo Editor opens pictures up to ${formatSize(MAX_FILE)}. It is safe where it is.`);
        return false;
      }
      status.textContent = 'Opening...';
      const bytes = await shell.fs.readFile(p);
      if (stale()) return dropped();
      const facts = factsOf(bytes);
      /** Drawing done on this picture while the file was loading is asked about, never thrown away without a word. */
      const mayReplace = async (): Promise<boolean> => {
        if (stale()) return false;
        if (dirty && edits !== editsAt) {
          const lose = await shell.dialogs.confirm({ title: 'Not saved', text: `This picture was changed while “${entry.name}” was opening. Open it anyway and lose those changes?`, ok: 'Lose the changes', danger: true, cancel: 'Keep editing' });
          if (!lose) {
            refresh();
            return false;
          }
        }
        return !stale();
      };
      // An .ora from GIMP or Krita may be changed by opening it (groups opened out...): Save asks before making that for good.
      let oraNotes: string[] = [];
      if (extensionOf(entry.name) === 'ora') {
        const notes = await openOraFile(bytes, mayReplace, () => file.open(p, entry.id));
        if (!notes) return dropped();
        oraNotes = notes;
      } else {
        // A small file can declare a huge picture: refused from its header, before any decoding.
        const tooBig = pictureTooBig(bytes);
        if (tooBig) {
          await shell.dialogs.alert('Too many pixels', tooBig);
          refresh();
          return false;
        }
        const img = await decode(bytes, entry.name);
        if (stale()) {
          closeImage(img);
          return dropped();
        }
        const w = img.width || 300;
        const hgt = img.height || 150;
        if (w * hgt > MAX_PIXELS || w > MAX_SIDE || hgt > MAX_SIDE) {
          closeImage(img);
          await shell.dialogs.alert('Too many pixels', `This picture is ${w} × ${hgt} pixels. Photo Editor opens pictures up to ${MAX_PIXELS / 1e6} million pixels and ${MAX_SIDE.toLocaleString()} on a side, so it does not run out of memory. It is safe where it is.`);
          refresh();
          return false;
        }
        const layer = makeLayer(w, hgt, 'Background');
        layer.ctx.drawImage(img, 0, 0, w, hgt);
        closeImage(img);
        // An SVG holding web content (a foreignObject) marks the canvas unreadable: nothing could be painted or saved.
        try {
          layer.ctx.getImageData(0, 0, 1, 1);
        } catch {
          await shell.dialogs.alert('Cannot edit this picture', extensionOf(entry.name) === 'svg'
            ? 'This SVG holds web content that Photo Editor cannot edit; open it in Photos to view it, or save it as PNG from the program that made it.'
            : `“${entry.name}” holds content this browser does not let Photo Editor change. It is safe where it is.`);
          refresh();
          return false;
        }
        if (!(await mayReplace())) return dropped();
        xf = null;
        doc.reset(w, hgt, [layer]);
        file.open(p, entry.id);
      }
      dirty = false;
      clean = doc.history.mark();
      recoveredName = null;
      recoveredFolder = null;
      flatAgreed.clear();
      opened = openedFile(p, facts, oraNotes);
      if (facts.animated) shell.toast(`“${entry.name}” moves: Photo Editor shows its first frame only. Saving makes a new file, so the moving picture stays as it is.`);
      panel.refresh();
      fit();
      return true;
    } catch (error) {
      await shell.dialogs.alert('Could not open that', error instanceof Error && error.message === 'gone'
        ? 'That file is not there any more. It may have been moved or deleted.'
        : error instanceof OraProblem
          ? `“${baseName(p)}” could not be opened as a layered picture. ${error.message} It is safe where it is.`
          : `“${baseName(p)}” could not be read as a picture. It may be damaged, or a kind this browser does not know. It is safe where it is.`);
      refresh();
      return false;
    }
  }

  const toPng = async (c: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Uint8Array> => {
    const blob = await new Promise<Blob | null>(resolve => c.toBlob(resolve, type, quality));
    if (!blob) throw new Error('The picture could not be turned into a file (it may be too big for this browser).');
    if (blob.type && blob.type !== type) throw new Error(`This browser cannot write ${type.replace('image/', '').toUpperCase()} pictures. Save it as .png or .jpg instead.`);
    return new Uint8Array(await blob.arrayBuffer());
  };

  async function encode(ext: string): Promise<Uint8Array> {
    const type = SAVE_TYPES[ext] ?? 'image/png';
    if (type === 'image/openraster') {
      const top = [...doc.layers].reverse();
      const layers: OraLayer[] = top.map((l, i) => ({
        name: l.name, src: `data/layer${top.length - 1 - i}.png`, x: 0, y: 0, opacity: l.opacity, visible: l.visible, locked: l.locked, mode: l.mode,
        ...(l.text ? { text: l.text } : {}),
        ...(l.mask ? { mask: { mask: `data/layer${top.length - 1 - i}-mask.png`, unmasked: `data/layer${top.length - 1 - i}-unmasked.png` } } : {}),
        ...(barsOn(l.canvas) ? { bars: savedBars(barsOn(l.canvas)!, doc.width, doc.height) } : {}),
      }));
      // Every picture is started before the first wait: a canvas is copied when its file is asked for, so an edit, New
      // or Open while the files are being made cannot put two different pictures into one save.
      // A masked layer's own PNG has the mask applied (as other programs show it); its parts go in as well.
      const pngs: Array<Promise<Uint8Array>> = [];
      const extra: Array<{ name: string; data: Promise<Uint8Array> }> = [];
      for (const [i, l] of top.entries()) {
        pngs.push(toPng(doc.maskedCanvas(l)));
        const m = layers[i].mask;
        if (l.mask && m) extra.push({ name: m.unmasked, data: toPng(l.canvas) }, { name: m.mask, data: toPng(l.mask.canvas) });
      }
      const { width, height } = doc;
      const flat = doc.flatten();
      const [tw, th] = thumbSize(width, height);
      const [tc, tx] = makeCanvas(tw, th);
      tx.imageSmoothingQuality = 'high';
      tx.drawImage(flat, 0, 0, tw, th);
      const merged = toPng(flat), thumbnail = toPng(tc);
      // (Every one is waited for, so a failure is not left unhandled while another is waited on.)
      const done = await Promise.all([...pngs, ...extra.map(e => e.data), merged, thumbnail]);
      return buildOra({
        stack: { width, height, layers },
        layerPngs: done.slice(0, pngs.length),
        merged: done[done.length - 2],
        thumbnail: done[done.length - 1],
        extra: extra.map((e, i) => ({ name: e.name, data: done[pngs.length + i] })),
      });
    }
    let source = doc.flatten();
    if (type === 'image/jpeg') {
      // JPEG has no see-through parts: put the picture on white first, as other editors do.
      const [c, x] = makeCanvas(doc.width, doc.height);
      x.fillStyle = '#ffffff';
      x.fillRect(0, 0, doc.width, doc.height);
      x.drawImage(source, 0, 0);
      source = c;
    }
    return toPng(source, type, 0.92);
  }

  /** A flat file drops the layers: asked once per file name. False = do not save. */
  async function flatOk(dest: string): Promise<boolean | 'ora'> {
    if (extensionOf(dest) === 'ora') return true;
    const extra = doc.layers.length > 1 || doc.layers.some(l => l.text || l.mask || l.mode !== 'normal' || !l.visible);
    if (extra && !flatAgreed.has(dest)) {
      const hidden = doc.layers.filter(l => !l.visible).length;
      const masks = doc.layers.filter(l => l.mask).length;
      const also = [
        hidden ? `${hidden} hidden layer${hidden === 1 ? '' : 's'} left out` : '',
        masks ? `${masks === 1 ? 'the mask' : `${masks} masks`} applied (what ${masks === 1 ? 'it hides is' : 'they hide is'} gone from the file)` : '',
      ].filter(Boolean);
      const answer = await shell.dialogs.ask<'flat' | 'ora' | 'no'>({
        title: 'Layers are not kept in this file',
        text: `A .${extensionOf(dest)} file holds one flat picture. “${baseName(dest)}” will have this picture as you see it, with its ${doc.layers.length} layer${doc.layers.length === 1 ? '' : 's'} joined${also.length ? `, ${also.join(', ')}` : ''}, and text no longer editable. To keep the layers, save a copy as .ora (OpenRaster; GIMP and Krita open it too).`,
        buttons: [{ label: 'Save flat', value: 'flat', primary: true }, { label: 'Save as .ora instead...', value: 'ora' }, { label: 'Cancel', value: 'no' }],
        cancel: 'no',
      });
      if (answer !== 'flat') return answer === 'ora' ? 'ora' : false;
      flatAgreed.add(dest);
    }
    const ext = extensionOf(dest);
    if ((ext === 'jpg' || ext === 'jpeg') && !whiteAgreed.has(dest) && seeThrough(doc.flatten())) {
      const ok = await shell.dialogs.confirm({
        title: 'See-through parts become white',
        text: `A JPEG has no see-through parts: in “${baseName(dest)}” they become white. Save as .png or .ora to keep them.`,
        ok: 'Save with white',
        cancel: 'Cancel',
      });
      if (!ok) return false;
      whiteAgreed.add(dest);
    }
    return true;
  }
  /** True when any pixel is not fully solid. */
  function seeThrough(c: HTMLCanvasElement): boolean {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
    return false;
  }

  /** Save as (the document window's pickTarget): the name and kind, then the questions about that file. A Save
   *  turned into a Save as by one of them offers a free name ("Photo (2).jpg", a copy) or the .ora kind. */
  let asCopy = false;
  let asOra = false;
  async function pickPictureTarget(): Promise<DocTarget | null> {
    let preferOra = asOra;
    let copy = asCopy;
    asOra = asCopy = false;
    for (;;) {
      const [stem, ext] = splitExtension(path ? baseName(path) : recoveredName ?? 'Untitled.png');
      const layered = doc.layers.length > 1 || doc.layers.some(l => l.text || l.mask);
      const keep = preferOra || (layered && !path) ? '.ora' : SAVE_TYPES[ext.slice(1).toLowerCase()] ? ext : '.png';
      const folder = path ? parentPath(path) : recoveredFolder ?? '/Pictures';
      let name = stem + keep;
      if (copy) {
        let taken: string[] = [];
        try {
          taken = (await shell.fs.list(folder, true)).map(e => e.name);
        } catch {
          // Saving will say the folder is gone.
        }
        name = uniqueName(name, taken);
      }
      // The kind offered in the name comes first, so the window starts on it.
      const first = SAVE_CHOICES.findIndex(t => t.ext.includes(keep.slice(1).toLowerCase()));
      const types = first > 0 ? [SAVE_CHOICES[first], ...SAVE_CHOICES.filter((_, i) => i !== first)] : SAVE_CHOICES;
      const target = await pickSave(shell, { title: 'Save picture as', folder, name, accept: OPEN_EXTS, types });
      if (!target) return null;
      let dest = target.path;
      let replace = target.replace;
      // The copy the person agreed to replace: a save made to that file after the question is asked about before it is
      // written over (the questions below can stay open a while).
      let id = target.id;
      if (!SAVE_TYPES[extensionOf(dest)]) {
        dest += layered ? '.ora' : '.png';
        const existing = await shell.fs.stat(dest).catch(() => null);
        replace = !!existing;
        id = existing?.id;
        if (replace && !(await shell.dialogs.confirm({ title: 'Replace it?', text: `“${baseName(dest)}” already exists. Replace it?`, ok: 'Replace', danger: true }))) return null;
      }
      const flat = await flatOk(dest);
      if (flat === 'ora') {
        preferOra = true;
        continue;
      }
      if (!flat) return null;
      // However the opened file's name was reached (Save as with its own name and Replace too), its checks run before
      // it is written over. Onto the window's own file the window makes this a Save, which asks them itself.
      if (!(replace && file.path !== null && nameKey(dest) === nameKey(file.path))) {
        const over = await overOpenedOk(dest);
        if (over === 'copy') {
          copy = true;
          preferOra = false;
          continue;
        }
        if (!over) return null;
      }
      aim = dest;
      return { path: dest, replace, id };
    }
  }

  /**
   * Writing over the file opened: a moving picture never is (a copy is made instead), and what saving would take out
   * of it is asked about first. True = go on; 'copy' = choose a name for a copy; false = do not save.
   */
  async function overOpenedOk(dest: string): Promise<boolean | 'copy'> {
    const why = overOpened(opened, dest);
    if (why === 'moves') {
      await shell.dialogs.alert('Save as a new file', `“${baseName(dest)}” moves (it has more frames than the first). Photo Editor keeps the first frame only, so the file stays as it is; choose a name for the edited copy next.`);
      return 'copy';
    }
    if (why === 'losses' && opened) {
      const answer = await shell.dialogs.ask<'copy' | 'over' | null>({
        title: `Save over “${baseName(dest)}”?`,
        text: `The file holds what Photo Editor does not keep:\n\n• ${opened.losses.join('\n• ')}\n\nSaving over it puts in the picture as Photo Editor has it, so ${opened.losses.length === 1 ? 'that is' : 'these are'} lost from the file for good. Save a copy to keep the file as it is.`,
        buttons: [{ label: 'Save a copy', value: 'copy', primary: true }, { label: 'Save over it', value: 'over', danger: true }, { label: 'Cancel', value: null }],
        cancel: null,
      });
      if (answer === null) return false;
      if (answer === 'copy') return 'copy';
    }
    return true;
  }

  /** Where the save on its way writes: set by prepare (Save) or pickTarget (Save as), read by snapshot. */
  let aim = '';
  /** The last save put layers into a flat file (said when it is done). */
  let flatSaved = false;
  // The picture's file, and Save and Save as one at a time (shell/docwindow.ts): a second Save while one is on its way
  // waits its turn, and a picture replaced meanwhile (New, Open, a paste as a new picture) keeps its own name and mark.
  const file = createDocWindow<PictureSnapshot>(shell, {
    async prepare(asNew) {
      settle();
      if (asNew || file.path === null) return true;
      const dest = file.path;
      if (!SAVE_TYPES[extensionOf(dest)]) {
        await shell.dialogs.alert('Save as a new file', `Photo Editor saves PNG, JPEG, WebP and OpenRaster (.ora). “${baseName(dest)}” stays as it is; choose a name for the edited copy next.`);
        return 'saveAs';
      }
      // Asked before the flat-file question, so a copy is offered first.
      const over = await overOpenedOk(dest);
      if (over === 'copy') {
        asCopy = true;
        return 'saveAs';
      }
      if (!over) return false;
      const flat = await flatOk(dest);
      if (flat === 'ora') {
        asOra = true;
        return 'saveAs';
      }
      if (!flat) return false;
      aim = dest;
      return true;
    },
    pickTarget: () => pickPictureTarget(),
    async snapshot() {
      const dest = aim;
      // Taken before the wait: a change made while the file is being made stays unsaved.
      const edited = edits;
      const at = doc.history.mark();
      // Layers (or text, or a mask) put into a flat file: the file is saved, the picture as it is here is not.
      const flatLayers = extensionOf(dest) !== 'ora' && (doc.layers.length > 1 || doc.layers.some(l => l.text || l.mask));
      return { dest, edits: edited, at, flatLayers, bytes: await encode(extensionOf(dest)) };
    },
    async check(snap) {
      // A file bigger than Photo Editor opens would not open again: not written, and the picture stays unsaved here.
      if (snap.bytes.length <= MAX_FILE) return true;
      await shell.dialogs.alert('Too big to save', `This picture would make a file of ${formatSize(snap.bytes.length)}. Photo Editor opens pictures up to ${formatSize(MAX_FILE)}, so it was not saved. The picture is still here: save it as .jpg or .webp, or make it smaller.`);
      return false;
    },
    saved(snap) {
      if (opened?.path === snap.dest) opened = null;
      if (edits === snap.edits && !snap.flatLayers) {
        dirty = false;
        clean = snap.at;
      } else clean = null;
      flatSaved = snap.flatLayers;
      refresh();
    },
    moved(p) {
      path = p;
      app.setPath?.(p);
    },
    done(entry) {
      shell.toast(flatSaved
        ? `Saved “${entry.name}” (${formatSize(entry.size)}) as one flat picture. The layers are not saved: save as .ora to keep them.`
        : `Saved “${entry.name}” (${formatSize(entry.size)}).`);
    },
    failed: async error => void (await shell.report('Could not save the picture', error)),
  });

  async function save(): Promise<boolean> {
    settle();
    // Unchanged: nothing is written (a JPEG or WebP saved again loses a little detail each time).
    if (path && SAVE_TYPES[extensionOf(path)] && !dirty && !xf) {
      shell.toast('No changes to save.');
      return true;
    }
    return file.save();
  }
  const saveAs = (): Promise<boolean> => file.saveAs();
  // The close question offers Save. A picture saved flat that still has its layers stays unsaved, so the window stays open.
  app.onSave?.(save);

  async function guard(): Promise<boolean> {
    if (!dirty) return true;
    return shell.dialogs.confirm({ title: 'Not saved', text: 'This picture has changes that are not saved. Carry on and lose them?', ok: 'Lose the changes', danger: true, cancel: 'Keep editing' });
  }

  // ---- Tools ----
  function setTool(t: Tool) {
    if (t !== tool) {
      settle();
      if (tool === 'crop') endCrop();
    }
    tool = t;
    bar?.refresh();
    stage.dataset.tool = t;
    const show = (el: HTMLElement, yes: boolean) => (el.hidden = !yes);
    const brushy = PAINT_TOOLS.includes(t);
    show(size.wrap, brushy || SHAPES.includes(t));
    show(hardness.wrap, brushy);
    show(spacing.wrap, brushy);
    show(opacity.wrap, brushy || SHAPES.includes(t) || t === 'gradient' || t === 'fill');
    opacity.wrap.firstChild!.textContent = RETOUCH.includes(t) ? 'Strength' : 'Opacity';
    show(fillLabel, t === 'rect' || t === 'ellipse');
    show(tolerance.wrap, t === 'fill' || t === 'wand');
    show(joinedLabel, t === 'wand');
    show(featherLabel, SELECTS.includes(t));
    show(gradLabel, t === 'gradient');
    show(dodgeMode, t === 'dodge');
    show(blurMode, t === 'blur');
    show(outlineOpts, t === 'text');
    show(colour2, t === 'gradient' || brushy || SHAPES.includes(t) || t === 'fill' || t === 'text' || t === 'picker');
    show(swapBtn, !colour2.hidden);
    cropBar.hidden = true;
    if (!xf && !lasso && !cropBox) preview = (t === 'clone' || t === 'heal') && cloneSrc ? cloneMarker : null;
    note(t === 'clone' || t === 'heal' ? (cloneSrc ? 'Paint to copy. Alt+click to choose a new place to copy from.' : 'First Alt+click (or Ctrl+click) where to copy from.')
      : SELECTS.includes(t) ? (t === 'lasso' ? 'Drag freely, or click corner by corner and double-click to close. ' : '') + 'Shift adds, Alt takes away.'
        : t === 'move' ? (doc.active.text ? 'Drag to move the text. Layer > Text to pixels lets you stretch or turn it.' : 'Drag inside to move, the squares to stretch (Shift keeps the shape), outside to turn. Enter applies; whatever then lies past the edge is cut off (Undo brings it back).')
          : t === 'text' ? 'Click to write; click on a text layer\'s words to change them.' : '');
    drawOverlay();
  }

  const toImage = (e: PointerEvent | MouseEvent): Point => {
    const r = display.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * doc.width) / r.width, y: ((e.clientY - r.top) * doc.height) / r.height };
  };

  /** May the active layer be changed? A locked layer says no; a text layer becomes pixels first (said once). */
  /** False (and says why) when `layer` is locked. A text layer becomes pixels unless `keepText`, or unless the tools
   *  are painting on its mask (`onMask`). */
  function editable(layer = doc.active, keepText = false, onMask = doc.onMask): boolean {
    if (layer.locked) {
      note(`“${layer.name}” is locked. Untick Locked in the Layers panel to change it.`);
      shell.toast(`“${layer.name}” is locked.`);
      return false;
    }
    // Painting on a text layer's mask leaves its words editable.
    if (layer.text && !keepText && !onMask) {
      doc.setMeta('Text to pixels', layer, { text: null });
      shell.toast(`“${layer.name}” is now pixels: its words can no longer be edited (Undo brings that back).`);
    }
    return true;
  }

  // Brush tips: one small picture per size / hardness / colour, stamped along the stroke.
  let tipKey = '';
  let tip: HTMLCanvasElement | null = null;
  function brushTip(diameter: number, hard: number, rgb: string): HTMLCanvasElement {
    const key = `${diameter}|${hard}|${rgb}`;
    if (tip && key === tipKey) return tip;
    const s = Math.max(1, Math.ceil(diameter));
    const [c, x] = makeCanvas(s, s);
    const r = diameter / 2;
    if (hard >= 1) {
      x.fillStyle = rgb;
      x.beginPath();
      x.arc(s / 2, s / 2, Math.max(0.5, r), 0, Math.PI * 2);
      x.fill();
    } else {
      const [cr, cg, cb] = hexToRgba(rgb);
      const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, Math.max(0.5, r));
      g.addColorStop(0, `rgba(${cr},${cg},${cb},1)`);
      g.addColorStop(Math.max(0.01, hard), `rgba(${cr},${cg},${cb},1)`);
      g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      x.fillStyle = g;
      x.fillRect(0, 0, s, s);
    }
    tip = c;
    tipKey = key;
    return c;
  }

  const pressureOf = (e: PointerEvent) => (e.pointerType === 'pen' && e.pressure > 0 ? Math.max(0.1, e.pressure) : 1);

  /** The tiles a stroke has touched, so undo keeps only those. */
  let touched: Rect[] = [];
  const tileSet = new Set<number>();
  function markTouched(r: Rect) {
    const c = clipRect(r, doc.width, doc.height);
    if (!c) return;
    const cols = Math.ceil(doc.width / TILE);
    for (let ty = Math.floor(c.y / TILE); ty <= Math.floor((c.y + c.h - 1) / TILE); ty++) {
      for (let tx = Math.floor(c.x / TILE); tx <= Math.floor((c.x + c.w - 1) / TILE); tx++) {
        const i = ty * cols + tx;
        if (tileSet.has(i)) continue;
        tileSet.add(i);
        touched.push({ x: tx * TILE, y: ty * TILE, w: TILE, h: TILE });
      }
    }
  }

  let queuedRect: Rect | null = null;
  function queueRender(r: Rect | null) {
    if (!r) return;
    const first = !queuedRect;
    queuedRect = unionRect(queuedRect, r);
    if (first) requestAnimationFrame(() => {
      const q = queuedRect;
      queuedRect = null;
      doc.render(q);
    });
  }

  // ---- Brush and eraser (drawn into a stroke canvas, joined to the layer when the stroke ends) ----
  let stroke: { path: DabPath; diameter: number } | null = null;
  function strokeTo(p: Point, pressure: number) {
    const pend = doc.pending;
    if (!stroke || !pend) return;
    const d = stroke.diameter * pressure;
    // On a mask the eraser paints white, showing the layer again (as in GIMP); on a layer it rubs out to see-through.
    const t = brushTip(stroke.diameter, hardness.value / 100, tool === 'eraser' ? (doc.onMask ? '#ffffff' : '#000000') : colour.value);
    let dirty: Rect | null = null;
    for (const q of stroke.path.to(p.x, p.y)) {
      const r = { x: q.x - d / 2, y: q.y - d / 2, w: d, h: d };
      strokeCtx.drawImage(t, r.x, r.y, d, d);
      const box = { x: Math.floor(r.x) - 1, y: Math.floor(r.y) - 1, w: Math.ceil(d) + 3, h: Math.ceil(d) + 3 };
      markTouched(box);
      dirty = unionRect(dirty, box);
    }
    pend.bounds = unionRect(pend.bounds, dirty);
    queueRender(dirty);
  }

  // ---- Shapes and gradients (redrawn on every move into the stroke canvas) ----
  function constrain(kind: Tool, a: Point, b: Point, shift: boolean): Point {
    if (!shift) return b;
    if (kind === 'rect' || kind === 'ellipse') {
      const s = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      return { x: a.x + Math.sign(b.x - a.x || 1) * s, y: a.y + Math.sign(b.y - a.y || 1) * s };
    }
    const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 12)) * (Math.PI / 12);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
  }
  function drawShape(c: CanvasRenderingContext2D, kind: Tool, a: Point, b: Point): Rect {
    const lw = size.value;
    c.save();
    c.strokeStyle = c.fillStyle = colour.value;
    c.lineWidth = lw;
    c.lineCap = c.lineJoin = 'round';
    c.beginPath();
    let pad = lw;
    if (kind === 'line' || kind === 'arrow') {
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      if (kind === 'arrow') {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const head = Math.max(10, lw * 3);
        pad = head + lw;
        c.beginPath();
        c.moveTo(b.x, b.y);
        c.lineTo(b.x - head * Math.cos(ang - 0.45), b.y - head * Math.sin(ang - 0.45));
        c.lineTo(b.x - head * Math.cos(ang + 0.45), b.y - head * Math.sin(ang + 0.45));
        c.closePath();
        c.fill();
      }
    } else if (kind === 'rect') {
      c.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      fillBox.checked ? c.fill() : c.stroke();
    } else if (kind === 'ellipse') {
      c.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
      fillBox.checked ? c.fill() : c.stroke();
    }
    c.restore();
    return { x: Math.floor(Math.min(a.x, b.x) - pad), y: Math.floor(Math.min(a.y, b.y) - pad), w: Math.ceil(Math.abs(b.x - a.x) + 2 * pad) + 1, h: Math.ceil(Math.abs(b.y - a.y) + 2 * pad) + 1 };
  }
  function drawGradient(c: CanvasRenderingContext2D, a: Point, b: Point) {
    const [r1, g1, b1] = hexToRgba(colour.value);
    const [r2, g2, b2] = hexToRgba(colour2.value);
    const end = gradClear.checked ? `rgba(${r1},${g1},${b1},0)` : `rgb(${r2},${g2},${b2})`;
    const g = gradShape.value === 'radial'
      ? c.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)))
      : c.createLinearGradient(a.x, a.y, b.x, b.y);
    g.addColorStop(0, `rgb(${r1},${g1},${b1})`);
    g.addColorStop(1, end);
    c.save();
    c.fillStyle = g;
    c.fillRect(0, 0, doc.width, doc.height);
    c.restore();
  }

  // ---- Retouching (works on the layer's pixels directly) ----
  let cloneSrc: Point | null = null;
  /** Where the clone stamp and healing copy from, shown while one of them is the tool. */
  const cloneMarker = (c: CanvasRenderingContext2D, px: number) => {
    if (!cloneSrc) return;
    c.strokeStyle = '#ffffff';
    c.lineWidth = 2 * px;
    c.beginPath();
    c.arc(cloneSrc.x, cloneSrc.y, Math.max(4 * px, size.value / 2), 0, Math.PI * 2);
    c.moveTo(cloneSrc.x - 6 * px, cloneSrc.y);
    c.lineTo(cloneSrc.x + 6 * px, cloneSrc.y);
    c.moveTo(cloneSrc.x, cloneSrc.y - 6 * px);
    c.lineTo(cloneSrc.x, cloneSrc.y + 6 * px);
    c.stroke();
  };
  let cloneOffset: Point | null = null;
  let retouch: {
    kind: Tool; label: string; layer: Layer; work: ImageData; source: { data: Uint8ClampedArray; width: number; height: number } | null;
    stroke: StrokeState | undefined; patch: PixelPatch; path: DabPath; carry: Carry | null; radius: number;
  } | null = null;
  function retouchTo(p: Point, pressure: number) {
    if (!retouch) return;
    const rt = retouch;
    const kind = rt.kind;
    const pix = { data: rt.work.data, width: rt.work.width, height: rt.work.height };
    let dirty: Rect | null = null;
    const mask = doc.selection;
    for (const q of rt.path.to(p.x, p.y)) {
      const d: Dab = { x: q.x, y: q.y, radius: Math.max(0.5, rt.radius * pressure), hardness: hardness.value / 100, strength: opacity.value / 100 };
      const r = dabRect(d, doc.width, doc.height);
      if (!r) continue;
      rt.patch.touch(r);
      if (kind === 'clone' && rt.source && cloneOffset) cloneDab(pix, rt.source, cloneOffset.x, cloneOffset.y, d, mask, rt.stroke);
      else if (kind === 'heal' && rt.source && cloneOffset) healDab(pix, rt.source, cloneOffset.x, cloneOffset.y, d, mask, rt.stroke);
      else if (kind === 'smudge' && rt.carry) smudgeDab(pix, rt.carry, d, mask);
      else if (kind === 'dodge') dodgeBurnDab(pix, d, dodgeMode.value as 'dodge' | 'burn', mask, rt.stroke);
      else if (kind === 'blur') blurSharpenDab(pix, d, blurMode.value as 'blur' | 'sharpen', mask);
      dirty = unionRect(dirty, r);
    }
    if (dirty) {
      rt.layer.ctx.putImageData(rt.work, 0, 0, dirty.x, dirty.y, dirty.w, dirty.h);
      queueRender(dirty);
    }
    if (kind === 'clone' || kind === 'heal') drawOverlay();
  }

  // ---- Selections ----
  let selBox: { a: Point; b: Point; how: Combine } | null = null;
  /** `fresh`: the press that started it is still down (a drag then closes the shape when let go). */
  let lasso: { pts: Point[]; how: Combine; dragging: boolean; downAt: Point; fresh: boolean } | null = null;
  const howOf = (e: PointerEvent | MouseEvent): Combine => (e.shiftKey && e.altKey ? 'intersect' : e.shiftKey ? 'add' : e.altKey ? 'subtract' : 'replace');
  function finishSelection(shape: Mask, how: Combine, label: string) {
    const soft = Number(featherBox.value) || 0;
    const m = soft > 0 ? feather(shape, doc.width, doc.height, soft) : shape;
    doc.setSelection(label, combine(doc.selection, m, how));
  }
  function endLasso() {
    lasso = null;
    preview = null;
    drawOverlay();
  }
  function closeLasso() {
    if (!lasso) return;
    const l = lasso;
    endLasso();
    if (l.pts.length >= 3) finishSelection(polygonMask(doc.width, doc.height, l.pts), l.how, 'Lasso selection');
  }
  function showLasso(cursor: Point | null) {
    const l = lasso;
    preview = l ? (c, px) => {
      c.lineWidth = px;
      c.strokeStyle = '#000000';
      c.beginPath();
      l.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      if (cursor) c.lineTo(cursor.x, cursor.y);
      c.stroke();
      c.strokeStyle = '#ffffff';
      c.setLineDash([4 * px, 4 * px]);
      c.stroke();
      c.setLineDash([]);
      const s = l.pts[0];
      c.strokeRect(s.x - 4 * px, s.y - 4 * px, 8 * px, 8 * px);
    } : null;
    drawOverlay();
  }

  // ---- Crop (the whole picture, every layer) ----
  let cropBox: { x: number; y: number; w: number; h: number } | null = null;
  /** The crop box with both corners kept inside the picture (dragged past an edge, it stops at that edge). */
  const normal = (b: { x: number; y: number; w: number; h: number }) => {
    const side = (a: number, len: number, max: number) => {
      const lo = Math.round(Math.min(max, Math.max(0, Math.min(a, a + len))));
      const hi = Math.round(Math.min(max, Math.max(0, Math.max(a, a + len))));
      return [lo, hi - lo];
    };
    const [x, w] = side(b.x, b.w, doc.width), [y, hh] = side(b.y, b.h, doc.height);
    return { x, y, w, h: hh };
  };
  function showCrop() {
    preview = cropBox ? (c, px) => {
      if (!cropBox) return;
      const { x, y, w, h: hh } = normal(cropBox);
      c.fillStyle = 'rgba(0, 0, 0, 0.45)';
      c.fillRect(0, 0, over.width, y);
      c.fillRect(0, y + hh, over.width, over.height - y - hh);
      c.fillRect(0, y, x, hh);
      c.fillRect(x + w, y, over.width - x - w, hh);
      c.strokeStyle = '#ffffff';
      c.lineWidth = px;
      c.setLineDash([6 * px, 4 * px]);
      c.strokeRect(x, y, w, hh);
      c.setLineDash([]);
      where.textContent = `Crop ${w} × ${hh}`;
    } : null;
    drawOverlay();
  }
  function endCrop() {
    cropBox = null;
    // The crop buttons hide, so keep the keyboard in this window (Ctrl+S, the tool keys).
    if (cropBar.contains(document.activeElement)) stage.focus({ preventScroll: true });
    cropBar.hidden = true;
    if (tool === 'crop') preview = null;
    drawOverlay();
  }
  function applyCrop() {
    if (!cropBox) return;
    const b = normal(cropBox);
    endCrop();
    if (b.w < 1 || b.h < 1) return;
    cropTo(b, 'Crop');
  }
  function cropTo(b: Rect, label: string) {
    const canvases = new Map<Layer, HTMLCanvasElement>();
    const texts = new Map<Layer, TextSpec | null>();
    for (const l of doc.withMasks()) {
      const [c, x] = makeCanvas(b.w, b.h);
      x.drawImage(l.canvas, -b.x, -b.y);
      canvases.set(l, c);
      texts.set(l, l.text ? { ...l.text, x: l.text.x - b.x, y: l.text.y - b.y } : null);
    }
    const sel = doc.selection ? cropMask(doc.selection, doc.width, b, b.w, b.h) : null;
    doc.replaceCanvases(label, b.w, b.h, canvases, sel, texts);
  }

  // ---- Move / stretch / turn ----
  let xf: { layer: Layer; orig: HTMLCanvasElement; base: HTMLCanvasElement; content: HTMLCanvasElement; box0: Box; box: Box; from: Rect; sel: Mask | null; drag: { handle: Handle; at: Point; start: Box } | null } | null = null;
  let textDrag: { layer: Layer; spec: TextSpec; at: Point } | null = null;

  function alphaBounds(c: HTMLCanvasElement): Rect | null {
    const d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) {
      const row = y * c.width * 4;
      for (let x = 0; x < c.width; x++) if (d[row + x * 4 + 3]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  function startTransform(): boolean {
    // While the mask is being edited, the move tool moves the mask (the layer stays put), as in GIMP.
    if (!editable(doc.active, doc.onMask)) return false;
    const layer = doc.paint;
    const r = doc.selBounds ?? alphaBounds(layer.canvas);
    if (!r) {
      note('This layer is empty here: nothing to move.');
      return false;
    }
    const [orig, ox] = makeCanvas(doc.width, doc.height);
    ox.drawImage(layer.canvas, 0, 0);
    const [base, bx] = makeCanvas(doc.width, doc.height);
    const sel = doc.selectionCanvas();
    if (sel) {
      bx.drawImage(layer.canvas, 0, 0);
      bx.globalCompositeOperation = 'destination-out';
      bx.drawImage(sel, 0, 0);
    }
    const content = doc.selectedPixels(layer)!.canvas;
    if (!sel) {
      const [c, cx] = makeCanvas(r.w, r.h);
      cx.drawImage(layer.canvas, -r.x, -r.y);
      xf = { layer, orig, base, content: c, box0: { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: r.w, h: r.h, angle: 0 }, box: { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: r.w, h: r.h, angle: 0 }, from: r, sel: null, drag: null };
    } else {
      xf = { layer, orig, base, content, box0: { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: r.w, h: r.h, angle: 0 }, box: { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: r.w, h: r.h, angle: 0 }, from: r, sel: doc.selection, drag: null };
    }
    xfBar.hidden = false;
    showTransform();
    refresh();
    return true;
  }
  function drawTransformed(c: CanvasRenderingContext2D, src: HTMLCanvasElement, b: Box) {
    c.save();
    c.translate(b.cx, b.cy);
    c.rotate(b.angle);
    c.imageSmoothingQuality = 'high';
    c.drawImage(src, -b.w / 2, -b.h / 2, b.w, b.h);
    c.restore();
  }
  function paintTransform(prev: Box) {
    if (!xf) return;
    const c = xf.layer.ctx;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'copy';
    c.drawImage(xf.base, 0, 0);
    c.restore();
    drawTransformed(c, xf.content, xf.box);
    doc.render(unionRect(unionRect(boxBounds(prev), boxBounds(xf.box)), xf.from));
  }
  function showTransform() {
    const x = xf;
    preview = x ? (c, px) => {
      const pts = corners(x.box);
      c.lineWidth = px;
      c.strokeStyle = '#1d4fb8';
      c.beginPath();
      pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.closePath();
      c.stroke();
      c.fillStyle = '#ffffff';
      for (const hnd of HANDLES) {
        const p = handlePoint(x.box, hnd);
        c.fillRect(p.x - 4 * px, p.y - 4 * px, 8 * px, 8 * px);
        c.strokeRect(p.x - 4 * px, p.y - 4 * px, 8 * px, 8 * px);
      }
      const b = x.box;
      where.textContent = `${Math.round(b.w)} × ${Math.round(b.h)}  ·  ${Math.round(((b.angle * 180) / Math.PI) % 360)}°`;
    } : null;
    drawOverlay();
  }
  function commitTransform() {
    const x = xf;
    if (!x) return;
    xf = null;
    xfBar.hidden = true;
    preview = null;
    if (isIdentity(x.box, x.box0)) {
      // Nothing moved: put the exact pixels back (drawing at the same place could still smooth them).
      const c = x.layer.ctx;
      c.save();
      c.globalCompositeOperation = 'copy';
      c.drawImage(x.orig, 0, 0);
      c.restore();
      doc.render(x.from);
      drawOverlay();
      refresh();
      return;
    }
    const touchedRect = unionRect(x.from, boxBounds(x.box))!;
    const patch = new PixelPatch(surfaceOf(x.orig.getContext('2d', { willReadFrequently: true })!));
    patch.touch(touchedRect);
    patch.surface = surfaceOf(x.layer.ctx);
    const steps = [doc.pixelStep('Move', x.layer, patch)];
    if (x.sel) {
      // The selection follows what was moved.
      const sel = doc.selectionCanvas();
      if (sel) {
        const [mc, mx] = makeCanvas(x.from.w, x.from.h);
        mx.drawImage(sel, -x.from.x, -x.from.y);
        const [, tx] = makeCanvas(doc.width, doc.height);
        drawTransformed(tx, mc, x.box);
        const a = tx.getImageData(0, 0, doc.width, doc.height).data;
        const m = new Uint8Array(doc.width * doc.height);
        for (let i = 0; i < m.length; i++) m[i] = a[i * 4 + 3];
        steps.push(doc.selectionStep(m));
        steps[1].redo();
      }
    }
    doc.push(steps.length > 1 ? group('Move', steps) : steps[0]);
    doc.onChange('pixels', touchedRect);
    drawOverlay();
  }
  function cancelTransform() {
    const x = xf;
    if (!x) return;
    xf = null;
    xfBar.hidden = true;
    preview = null;
    where.textContent = '';
    const c = x.layer.ctx;
    c.save();
    c.globalCompositeOperation = 'copy';
    c.drawImage(x.orig, 0, 0);
    c.restore();
    doc.render();
    drawOverlay();
    refresh();
  }

  /** Finishes whatever is half done (a stroke or drag under the pointer, a move, a lasso) before another command. */
  function settle() {
    meme.commitTyping();
    finishGesture();
    if (xf) commitTransform();
    if (lasso) endLasso();
    if (doc.pending) doc.cancelPending();
  }

  // ---- Text ----
  async function askText(spec: TextSpec | null, at: Point): Promise<TextSpec | null> {
    const t: TextSpec = spec ?? { text: '', family: FONT_FAMILIES[0][0], size: 32, colour: colour.value, bold: false, italic: false, align: 'left', x: Math.round(at.x), y: Math.round(at.y), ...outlineChosen() };
    // The box stops at the limit and says so, so no typed letter is dropped unseen.
    const words = h('textarea', { class: 'field pe-textarea', rows: 4, 'aria-label': 'Words', maxlength: MAX_TEXT }, t.text);
    const full = h('p', { class: 'hint' });
    const fullHint = () => (full.textContent = words.value.length >= MAX_TEXT ? 'Text holds up to 10,000 letters.' : '');
    fullHint();
    on(words, 'input', fullHint, app.signal);
    const family = h('select', { class: 'field', 'aria-label': 'Font' }, ...FONT_FAMILIES.map(([name]) => h('option', { value: name, selected: name === t.family }, name)));
    const sizeIn = h('input', { type: 'number', class: 'field num', min: 4, max: 2000, value: t.size, 'aria-label': 'Text size' });
    const col = h('input', { type: 'color', value: t.colour, 'aria-label': 'Text colour' });
    const bold = h('input', { type: 'checkbox', checked: t.bold, 'aria-label': 'Bold' });
    const italic = h('input', { type: 'checkbox', checked: t.italic, 'aria-label': 'Italic' });
    const align = h('select', { class: 'field', 'aria-label': 'Alignment' }, ...([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] as const).map(([v, l]) => h('option', { value: v, selected: v === t.align }, l)));
    // The outline: on or off, its colour, and its width (left empty, a twelfth of the size, shown as the hint).
    const oOn = h('input', { type: 'checkbox', checked: !!t.outline, 'aria-label': 'Outline round the letters' });
    const oCol = h('input', { type: 'color', value: t.outline?.colour ?? outlineCol.value, 'aria-label': 'Outline colour' });
    const oW = h('input', { type: 'number', class: 'field num', min: 1, max: 20, value: t.outline?.width ? t.outline.width : '', 'aria-label': 'Outline width in pixels (empty: a twelfth of the text size)' });
    const autoHint = () => (oW.placeholder = `auto (${autoOutline(Number(sizeIn.value) || t.size)})`);
    autoHint();
    on(sizeIn, 'input', autoHint, app.signal);
    const preset = h('button', { type: 'button', class: 'tool wide', title: 'White letters with a black outline: sets both colours' }, 'White with black outline');
    on(preset, 'click', () => {
      col.value = '#ffffff';
      oOn.checked = true;
      oCol.value = '#000000';
    }, app.signal);
    const widthOk = () => oW.value.trim() === '' || (Number(oW.value) >= 1 && Number(oW.value) <= 20);
    const ok = await shell.dialogs.ask({
      title: spec ? 'Change the text' : 'Text',
      body: h('div', { class: 'pe-form' }, words, full,
        h('div', { class: 'pe-row3' }, h('label', {}, 'Font ', family), h('label', {}, 'Size ', sizeIn)),
        h('div', { class: 'pe-row3' }, h('label', {}, 'Colour ', col), h('label', {}, bold, ' Bold'), h('label', {}, italic, ' Italic')),
        h('div', { class: 'pe-row3' }, h('label', {}, 'Alignment ', align)),
        h('div', { class: 'pe-row3' }, h('label', {}, oOn, ' Outline'), h('label', {}, 'Colour ', oCol), h('label', {}, 'Width ', oW), preset)),
      buttons: [{ label: spec ? 'Change' : 'Add', value: true, primary: true }, { label: 'Cancel', value: false }],
      cancel: false,
      primaryEnabled: () => words.value.trim() !== '' && Number(sizeIn.value) >= 4 && Number(sizeIn.value) <= 2000 && widthOk(),
      focus: () => words,
    });
    if (!ok) return null;
    // Text already longer than the limit (from a saved file) is cut, and the person is told.
    if (words.value.length > MAX_TEXT) note(`The text was cut to its first 10,000 letters: a text layer holds up to 10,000.`);
    const out: TextSpec = { ...t, text: words.value.slice(0, MAX_TEXT), family: family.value, size: Math.round(Number(sizeIn.value)), colour: col.value, bold: bold.checked, italic: italic.checked, align: align.value as TextSpec['align'] };
    delete out.outline;
    if (oOn.checked) out.outline = { colour: oCol.value, width: oW.value.trim() ? Math.round(Number(oW.value)) : 0 };
    return out;
  }
  /** Changes the words of this text layer (Layer > Change the text, or a click on its words). */
  async function editText(layer: Layer) {
    settle();
    if (!layer.text) return;
    if (layer.locked) return void editable(layer);
    const spec = await askText(layer.text, { x: layer.text.x, y: layer.text.y });
    if (!spec || !doc.layers.includes(layer)) return;
    doc.active = layer;
    doc.setMeta('Change text', layer, { text: spec, name: spec.text.split('\n')[0].slice(0, 40) || layer.name });
  }
  async function textAt(p: Point) {
    settle();
    // On the words of a text layer: change them. Else a new text layer.
    const hit = [...doc.layers].reverse().find(l => {
      const b = l.visible && l.text ? textBounds(l) : null;
      return b && p.x >= b.x - 4 && p.x <= b.x + b.w + 4 && p.y >= b.y - 4 && p.y <= b.y + b.h + 4;
    });
    if (hit) return editText(hit);
    const why = noRoomForLayer(doc.width, doc.height, doc.withMasks().length, maskCount());
    if (why) return void (await shell.dialogs.alert('No room for another layer', why));
    const spec = await askText(null, p);
    if (!spec) return;
    const layer = makeLayer(doc.width, doc.height, spec.text.split('\n')[0].slice(0, 40) || 'Text', { text: spec });
    paintText(layer);
    const at = doc.indexOf(doc.active) + 1;
    doc.setLayers('Add text', [...doc.layers.slice(0, at), layer, ...doc.layers.slice(at)], layer);
  }

  // ---- Pointer ----
  /** A press being dragged; `kind` is the tool it started with (a key can change the tool before it ends). */
  type Drag = { kind: Tool; start: Point; last: Point; moved: boolean; scroll?: { x: number; y: number; cx: number; cy: number } };
  let drag: Drag | null = null;
  let spaceHeld = false;
  /**
   * What each tool does with the pointer. `press` takes a press the tool deals with whole (a click, or a drag it keeps
   * itself) and says true; otherwise the pointer is captured, `drag` is set, and `begin` starts the tool's drag.
   * `drag` follows the pointer while the button is down; `end` finishes it (let go, or another command first).
   */
  interface ToolActs {
    press?(e: PointerEvent, p: Point): boolean;
    begin?(e: PointerEvent, p: Point): void;
    drag?(e: PointerEvent, p: Point, d: Drag): void;
    end?(d: Drag): void;
  }
  const paintActs = (t: 'brush' | 'eraser'): ToolActs => ({
    begin(e, p) {
      if (!editable()) return void (drag = null);
      touched = [];
      tileSet.clear();
      doc.beginPending(strokeCanvas, opacity.value / 100, t === 'eraser' && !doc.onMask ? 'destination-out' : 'source-over');
      stroke = { path: new DabPath(Math.max(0.5, (size.value * spacing.value) / 100)), diameter: size.value };
      strokeTo(p, pressureOf(e));
    },
    drag(e) {
      if (!stroke) return;
      for (const ev of e.getCoalescedEvents?.() ?? [e]) strokeTo(toImage(ev), pressureOf(ev));
    },
    end() {
      if (!stroke) return;
      stroke = null;
      doc.commitPending(t === 'eraser' ? 'Eraser' : 'Brush', touched);
    },
  });
  const retouchActs = (t: 'clone' | 'heal' | 'smudge' | 'dodge' | 'blur'): ToolActs => ({
    press(e, p) {
      if ((t === 'clone' || t === 'heal') && (e.altKey || e.ctrlKey)) {
        cloneSrc = { x: p.x, y: p.y };
        cloneOffset = null;
        setTool(t);
        return true;
      }
      return false;
    },
    begin(e, p) {
      if ((t === 'clone' || t === 'heal') && !cloneSrc) {
        note('First Alt+click (or Ctrl+click) where to copy from.');
        shell.toast('Alt+click (or Ctrl+click) where to copy from first.');
        return void (drag = null);
      }
      if (!editable()) return void (drag = null);
      if ((t === 'clone' || t === 'heal') && cloneSrc && !cloneOffset) cloneOffset = { x: cloneSrc.x - p.x, y: cloneSrc.y - p.y };
      const work = doc.paint.ctx.getImageData(0, 0, doc.width, doc.height);
      const pix = { data: work.data, width: work.width, height: work.height };
      // Clone, heal and dodge / burn remember the layer as the stroke began, so overlapping dabs never go past the
      // strength; clone and heal copy from that same starting picture.
      const memory = t === 'clone' || t === 'heal' || t === 'dodge' ? makeStroke(pix) : undefined;
      const names: Partial<Record<Tool, string>> = { clone: 'Clone', heal: 'Heal', smudge: 'Smudge', dodge: dodgeMode.value === 'dodge' ? 'Dodge' : 'Burn', blur: blurMode.value === 'blur' ? 'Blur brush' : 'Sharpen brush' };
      retouch = {
        kind: t, label: names[t] ?? 'Retouch', layer: doc.paint, work, patch: new PixelPatch(surfaceOf(doc.paint.ctx)),
        path: new DabPath(Math.max(0.5, (size.value * spacing.value) / 100)),
        source: memory && (t === 'clone' || t === 'heal') ? { data: memory.base, width: work.width, height: work.height } : null,
        stroke: memory, carry: t === 'smudge' ? makeCarry(pix, p.x, p.y, size.value / 2) : null, radius: size.value / 2,
      };
      retouchTo(p, pressureOf(e));
    },
    drag(e) {
      if (!retouch) return;
      for (const ev of e.getCoalescedEvents?.() ?? [e]) retouchTo(toImage(ev), pressureOf(ev));
    },
  });
  /** Shapes and the gradient draw on the stroke canvas while dragged; letting go makes them one undo step. */
  const pendingBegin = () => {
    if (!editable()) return void (drag = null);
    touched = [];
    tileSet.clear();
    doc.beginPending(strokeCanvas, opacity.value / 100, 'source-over');
  };
  const shapeActs = (t: 'line' | 'arrow' | 'rect' | 'ellipse'): ToolActs => ({
    begin: pendingBegin,
    drag(e, p, d) {
      if (!doc.pending) return;
      const pend = doc.pending;
      const prev = pend.bounds;
      if (prev) strokeCtx.clearRect(prev.x, prev.y, prev.w, prev.h);
      pend.bounds = clipRect(drawShape(strokeCtx, t, d.start, constrain(t, d.start, p, e.shiftKey)), doc.width, doc.height);
      queueRender(unionRect(prev, pend.bounds));
    },
    end(d) {
      if (doc.pending && d.moved) {
        const b = doc.pending.bounds;
        if (b) markTouched(b);
        doc.commitPending(t === 'line' ? 'Line' : t === 'arrow' ? 'Arrow' : t === 'rect' ? 'Rectangle' : 'Ellipse', touched);
      } else doc.cancelPending();
    },
  });
  const boxSelectActs = (t: 'rselect' | 'eselect'): ToolActs => ({
    press() {
      settle();
      return false;
    },
    begin(e, p) {
      selBox = { a: p, b: p, how: howOf(e) };
    },
    drag(e, p) {
      if (!selBox) return;
      selBox.b = constrain('rect', selBox.a, p, e.shiftKey && selBox.how === 'replace');
      const sb = selBox;
      preview = (c, px) => {
        c.lineWidth = px;
        c.strokeStyle = '#000000';
        c.setLineDash([4 * px, 4 * px]);
        c.beginPath();
        const x = Math.min(sb.a.x, sb.b.x), y = Math.min(sb.a.y, sb.b.y), w = Math.abs(sb.b.x - sb.a.x), hh = Math.abs(sb.b.y - sb.a.y);
        if (t === 'eselect') c.ellipse(x + w / 2, y + hh / 2, w / 2, hh / 2, 0, 0, Math.PI * 2);
        else c.rect(x, y, w, hh);
        c.stroke();
        c.setLineDash([]);
        // The size the selection will have: each edge rounded as the mask rounds it.
        const size = rectSize(doc.width, doc.height, { x, y, w, h: hh });
        where.textContent = `${size.w} × ${size.h}`;
      };
      drawOverlay();
    },
    end(d) {
      if (!selBox) return;
      const sb = selBox;
      selBox = null;
      preview = null;
      if (!d.moved) {
        // A click without a drag lets go of the selection (as in GIMP).
        if (sb.how === 'replace') doc.setSelection('Select none', null);
        drawOverlay();
      } else {
        const r = { x: Math.min(sb.a.x, sb.b.x), y: Math.min(sb.a.y, sb.b.y), w: Math.abs(sb.b.x - sb.a.x), h: Math.abs(sb.b.y - sb.a.y) };
        finishSelection(t === 'eselect' ? ellipseMask(doc.width, doc.height, r) : rectMask(doc.width, doc.height, r), sb.how, t === 'eselect' ? 'Ellipse selection' : 'Rectangle selection');
      }
    },
  });
  const TOOL_ACTS: Record<Tool, ToolActs> = {
    hand: {
      press(e, p) {
        drag = { kind: 'hand', start: p, last: p, moved: false, scroll: { x: stage.scrollLeft, y: stage.scrollTop, cx: e.clientX, cy: e.clientY } };
        over.setPointerCapture(e.pointerId);
        return true;
      },
      drag(e, _p, d) {
        if (!d.scroll) return;
        stage.scrollLeft = d.scroll.x - (e.clientX - d.scroll.cx);
        stage.scrollTop = d.scroll.y - (e.clientY - d.scroll.cy);
      },
    },
    picker: {
      press(e, p) {
        const [r, g, b, a] = doc.display.getContext('2d')!.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
        if (a) (e.altKey ? colour2 : colour).value = rgbToHex(r, g, b);
        return true;
      },
    },
    text: {
      // The words box opens once the press is over: opened now, the press would then move the keyboard back to the
      // picture, so typed letters would pick tools and Escape would not reach the box.
      press(_e, p) {
        setTimeout(() => void textAt(p), 0);
        return true;
      },
    },
    fill: {
      press(_e, p) {
        if (!editable()) return true;
        const r = doc.selBounds ?? doc.full;
        const alpha = opacity.value / 100;
        const [fr, fg, fb] = hexToRgba(colour.value);
        doc.changePixels('Fill', px => {
          const before = alpha < 1 ? px.data.slice() : null;
          const n = floodFill(px, p.x - r.x, p.y - r.y, [fr, fg, fb, 255], tolerance.value);
          if (!n || !before) return;
          // Less than full opacity: mix the fill over what was there, counting colour by how solid it was.
          const after = px.data.slice();
          px.data.set(before);
          for (let i = 0; i < after.length; i += 4) {
            if (after[i] !== before[i] || after[i + 1] !== before[i + 1] || after[i + 2] !== before[i + 2] || after[i + 3] !== before[i + 3]) mixPixel(px.data, i, fr, fg, fb, 255, alpha);
          }
        }, r);
        return true;
      },
    },
    wand: {
      press(e, p) {
        settle();
        const layer = doc.paint.ctx.getImageData(0, 0, doc.width, doc.height);
        finishSelection(wandMask({ data: layer.data, width: doc.width, height: doc.height }, p.x, p.y, tolerance.value, joined.checked), howOf(e), 'Magic wand');
        return true;
      },
    },
    lasso: {
      press(e, p) {
        if (!lasso) lasso = { pts: [p], how: howOf(e), dragging: true, downAt: p, fresh: true };
        else {
          const s = lasso.pts[0];
          if (lasso.pts.length >= 3 && Math.hypot(s.x - p.x, s.y - p.y) * zoom < 8) {
            closeLasso();
            return true;
          }
          lasso.pts.push(p);
          lasso.dragging = true;
          lasso.downAt = p;
        }
        over.setPointerCapture(e.pointerId);
        showLasso(null);
        return true;
      },
    },
    move: {
      press(e, p) {
        if (doc.active.text && !doc.active.locked && !doc.onMask) {
          textDrag = { layer: doc.active, spec: { ...doc.active.text }, at: p };
          over.setPointerCapture(e.pointerId);
          return true;
        }
        if (!xf && !startTransform()) return true;
        const hnd = hitHandle(xf!.box, p, 7 / zoom);
        xf!.drag = { handle: hnd, at: p, start: { ...xf!.box } };
        over.setPointerCapture(e.pointerId);
        return true;
      },
    },
    crop: {
      begin(_e, p) {
        cropBox = { x: p.x, y: p.y, w: 0, h: 0 };
        cropBar.hidden = true;
      },
      drag(_e, p) {
        if (!cropBox) return;
        cropBox.w = p.x - cropBox.x;
        cropBox.h = p.y - cropBox.y;
        showCrop();
      },
      end() {
        cropBar.hidden = !cropBox || Math.abs(cropBox.w) < 2 || Math.abs(cropBox.h) < 2;
        if (cropBar.hidden) endCrop();
      },
    },
    rselect: boxSelectActs('rselect'),
    eselect: boxSelectActs('eselect'),
    brush: paintActs('brush'),
    eraser: paintActs('eraser'),
    line: shapeActs('line'),
    arrow: shapeActs('arrow'),
    rect: shapeActs('rect'),
    ellipse: shapeActs('ellipse'),
    gradient: {
      begin: pendingBegin,
      drag(_e, p, d) {
        if (!doc.pending) return;
        const pend = doc.pending;
        const prev = pend.bounds;
        if (prev) strokeCtx.clearRect(prev.x, prev.y, prev.w, prev.h);
        const a = d.start;
        drawGradient(strokeCtx, a, p);
        pend.bounds = doc.full;
        preview = (c, px) => {
          c.strokeStyle = '#ffffff';
          c.lineWidth = 2 * px;
          c.beginPath();
          c.moveTo(a.x, a.y);
          c.lineTo(p.x, p.y);
          c.stroke();
        };
        drawOverlay();
        queueRender(unionRect(prev, pend.bounds));
      },
      end(d) {
        preview = null;
        if (doc.pending && d.moved) {
          markTouched(doc.full);
          doc.commitPending('Gradient', touched);
        } else doc.cancelPending();
        drawOverlay();
      },
    },
    clone: retouchActs('clone'),
    heal: retouchActs('heal'),
    smudge: retouchActs('smudge'),
    dodge: retouchActs('dodge'),
    blur: retouchActs('blur'),
  };

  on(over, 'pointerdown', async (e: PointerEvent) => {
    if (e.button !== 0) return;
    // A canvas cannot take the keyboard itself; the picture area does, so the tool keys work after a click.
    stage.focus({ preventScroll: true });
    // A press that never got its release (the pointer went elsewhere) ends here first.
    finishGesture();
    const p = toImage(e);
    // While the Meme panel is open, a press picks, moves or stretches a text box (Space still moves the view).
    if (meme.isOpen && !spaceHeld) {
      meme.pointerDown(p);
      over.setPointerCapture(e.pointerId);
      return;
    }
    const t = spaceHeld ? 'hand' : tool;
    const acts = TOOL_ACTS[t];
    if (acts.press?.(e, p)) return;
    over.setPointerCapture(e.pointerId);
    drag = { kind: t, start: p, last: p, moved: false };
    acts.begin?.(e, p);
  }, app.signal);

  function hoverCursor(p: Point) {
    if (tool !== 'move' || !xf || xf.drag) return css(over, { cursor: null });
    const hnd = hitHandle(xf.box, p, 7 / zoom);
    const cursors: Record<Handle, string> = { move: 'move', rotate: 'alias', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize' };
    css(over, { cursor: cursors[hnd] });
  }

  on(over, 'pointermove', (e: PointerEvent) => {
    const p = toImage(e);
    if (!xf?.drag) where.textContent = `${Math.floor(p.x)}, ${Math.floor(p.y)}`;
    if (meme.isOpen && !drag) {
      css(over, { cursor: meme.pointerMove(p) });
      return;
    }
    hoverCursor(p);
    if (lasso) {
      const l = lasso;
      if (l.dragging && e.buttons & 1) {
        const last = l.pts[l.pts.length - 1];
        if (Math.hypot(last.x - p.x, last.y - p.y) * zoom >= 2) l.pts.push(p);
      }
      showLasso(l.dragging && e.buttons & 1 ? null : p);
      return;
    }
    if (textDrag) {
      const t = textDrag;
      const prev = textBounds(t.layer);
      const moved: TextSpec = { ...t.spec, x: Math.round(t.spec.x + p.x - t.at.x), y: Math.round(t.spec.y + p.y - t.at.y) };
      // A Meme box moved by hand is no longer kept at the top or bottom edge.
      if (moved.box?.dock) {
        moved.box = { ...moved.box };
        delete moved.box.dock;
      }
      t.layer.text = moved;
      paintText(t.layer);
      doc.render(unionRect(prev, textBounds(t.layer)));
      return;
    }
    if (xf?.drag) {
      const prev = { ...xf.box };
      xf.box = dragBox(xf.drag.start, xf.drag.handle, xf.drag.at, p, e.shiftKey);
      paintTransform(prev);
      showTransform();
      return;
    }
    if (!drag) return;
    if (Math.hypot(p.x - drag.start.x, p.y - drag.start.y) * zoom > 2) drag.moved = true;
    TOOL_ACTS[drag.kind].drag?.(e, p, drag);
    drag.last = p;
  }, app.signal);

  /** Escape while a text layer is being dragged: it goes back where the drag started, and no undo step is added. */
  function cancelTextDrag() {
    const t = textDrag;
    if (!t) return;
    textDrag = null;
    const prev = textBounds(t.layer);
    t.layer.text = t.spec;
    paintText(t.layer);
    doc.render(unionRect(prev, textBounds(t.layer)));
  }
  /**
   * Ends whatever press is under way, as if it were let go: a stroke, shape, gradient or retouch becomes its undo step,
   * a text drag or selection box is finished. Called when the press ends, and before any other command (a shortcut
   * pressed while the button is still down), so nothing is left half done or pointing at a layer that has changed.
   */
  function finishGesture() {
    if (textDrag) {
      const t = textDrag;
      textDrag = null;
      const moved = t.layer.text;
      t.layer.text = t.spec;
      paintText(t.layer);
      if (moved && doc.layers.includes(t.layer) && (moved.x !== t.spec.x || moved.y !== t.spec.y)) doc.setMeta('Move text', t.layer, { text: moved });
      else doc.render();
      return;
    }
    if (xf?.drag) {
      xf.drag = null;
      return;
    }
    if (retouch) {
      const rt = retouch;
      retouch = null;
      doc.pushPixels(rt.label, rt.layer, rt.patch);
    }
    if (!drag) return;
    const d = drag;
    drag = null;
    TOOL_ACTS[d.kind].end?.(d);
  }

  const endDrag = (e: PointerEvent) => {
    const p = toImage(e);
    if (lasso) {
      const l = lasso;
      // A press-drag-release draws a free shape and closes it; a click adds a corner and waits for the next
      // (double-click, Enter, or a click on the first corner closes it).
      if (l.fresh && e.type === 'pointerup' && l.pts.length > 3 && Math.hypot(l.downAt.x - p.x, l.downAt.y - p.y) * zoom > 4) closeLasso();
      else {
        l.dragging = false;
        l.fresh = false;
      }
      return;
    }
    if (meme.dragging) meme.pointerUp();
    finishGesture();
    refresh();
  };
  on(over, 'pointerup', endDrag, app.signal);
  on(over, 'pointercancel', endDrag, app.signal);
  on(over, 'dblclick', () => {
    if (lasso) closeLasso();
  }, app.signal);

  // ---- Whole-picture changes (every layer) ----
  /** `barsScale`: Meme bars stay bars, their heights scaled by it (a resize, a left-to-right flip); null: they become
   *  plain pixels (a turn, an upside-down flip), so taking the bars away never cuts the picture. */
  function everyLayer(label: string, w: number, hgt: number, draw: (c: CanvasRenderingContext2D, src: HTMLCanvasElement) => void, sel: Mask | null = null, barsScale: number | null = null) {
    settle();
    const hadText = doc.layers.filter(l => l.text).length;
    const canvases = new Map<Layer, HTMLCanvasElement>();
    const texts = new Map<Layer, TextSpec | null>();
    for (const l of doc.withMasks()) {
      const [c, x] = makeCanvas(w, hgt);
      x.imageSmoothingQuality = 'high';
      draw(x, l.canvas);
      if (barsScale !== null) carryBars(l.canvas, c, barsScale);
      canvases.set(l, c);
      // Turned, flipped or resized words are pixels from now on.
      texts.set(l, null);
    }
    doc.replaceCanvases(label, w, hgt, canvases, sel, texts);
    if (hadText) shell.toast(`${hadText === 1 ? 'The text layer is' : `The ${hadText} text layers are`} now pixels: words can no longer be edited (Undo brings that back).`);
  }
  const rotate = (dir: 1 | -1) => everyLayer(dir > 0 ? 'Rotate right' : 'Rotate left', doc.height, doc.width, (c, src) => {
    c.translate(dir > 0 ? src.height : 0, dir > 0 ? 0 : src.width);
    c.rotate((dir * Math.PI) / 2);
    c.drawImage(src, 0, 0);
  });
  const flipAll = (horizontal: boolean) => everyLayer(horizontal ? 'Flip' : 'Flip upside down', doc.width, doc.height, (c, src) => {
    c.translate(horizontal ? src.width : 0, horizontal ? 0 : src.height);
    c.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
    c.drawImage(src, 0, 0);
  }, null, horizontal ? 1 : null);

  // ---- Dialogs: new, resize, canvas size ----
  async function askNew() {
    settle();
    if (!(await guard())) return;
    const w = h('input', { type: 'number', class: 'field num', min: 1, max: 10000, value: 800, 'aria-label': 'Width' });
    const hh = h('input', { type: 'number', class: 'field num', min: 1, max: 10000, value: 600, 'aria-label': 'Height' });
    const white = h('input', { type: 'checkbox', checked: true });
    const why = h('p', { class: 'hint' });
    const sizeOk = () => [w, hh].every(i => Number(i.value) >= 1 && Number(i.value) <= 10000) && Number(w.value) * Number(hh.value) <= MAX_PIXELS;
    const say = () => {
      const n = Number(w.value) * Number(hh.value);
      why.textContent = n > MAX_PIXELS
        ? `That is ${Math.round(n / 1e6)} million pixels. Photo Editor holds up to ${MAX_PIXELS / 1e6} million (for example 8,000 × 6,000), so a picture it makes can always be opened again.`
        : 'Up to 10,000 pixels on a side.';
    };
    const ab = new AbortController();
    for (const i of [w, hh]) i.addEventListener('input', say, { signal: ab.signal });
    say();
    const ok = await shell.dialogs.ask({
      title: 'New picture',
      body: h('div', { class: 'pe-form' }, h('label', {}, 'Width (pixels) ', w), h('label', {}, 'Height (pixels) ', hh), why, h('label', {}, white, ' White background (untick for see-through)')),
      buttons: [{ label: 'Create', value: true, primary: true }, { label: 'Cancel', value: false }],
      cancel: false,
      primaryEnabled: sizeOk,
    });
    ab.abort();
    if (ok && sizeOk()) blank(Math.round(Number(w.value)), Math.round(Number(hh.value)), white.checked);
  }

  async function askResize() {
    settle();
    const w = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: doc.width, 'aria-label': 'Width' });
    const hh = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: doc.height, 'aria-label': 'Height' });
    const lock = h('input', { type: 'checkbox', checked: true });
    const pct = h('span', { class: 'pe-num' });
    const sync = (from: 'w' | 'h') => {
      // While the typed box is empty or 0 the other box is left alone (Resize stays off until both hold a size).
      const typed = Number((from === 'w' ? w : hh).value);
      if (!(typed >= 1)) {
        pct.textContent = '';
        return;
      }
      if (lock.checked) {
        const [nw, nh] = keepShape(doc.width, doc.height, from === 'w' ? typed : null, from === 'h' ? typed : null);
        w.value = String(nw);
        hh.value = String(nh);
      }
      pct.textContent = `${Math.round((Number(w.value) / doc.width) * 100)}%`;
    };
    const ab = new AbortController();
    w.addEventListener('input', () => sync('w'), { signal: ab.signal });
    hh.addEventListener('input', () => sync('h'), { signal: ab.signal });
    sync('w');
    const room = () => Number(w.value) * Number(hh.value) <= MAX_PIXELS && !noRoomForLayer(Number(w.value), Number(hh.value), doc.withMasks().length - 1, maskCount());
    const ok = await shell.dialogs.ask({
      title: 'Resize picture',
      body: h('div', { class: 'pe-form' }, h('label', {}, 'Width ', w), h('label', {}, 'Height ', hh), h('label', {}, lock, ' Keep the shape'), pct,
        doc.layers.length > 1 ? h('p', { class: 'hint' }, `Every layer (${doc.layers.length}) is resized.`) : null),
      buttons: [{ label: 'Resize', value: true, primary: true }, { label: 'Cancel', value: false }],
      cancel: false,
      primaryEnabled: () => [w, hh].every(i => Number(i.value) >= 1 && Number(i.value) <= 20000) && room(),
    });
    ab.abort();
    if (!ok) return;
    const nw = Math.round(Number(w.value));
    const nh = Math.round(Number(hh.value));
    everyLayer('Resize', nw, nh, (c, src) => {
      // Halving in steps keeps a big reduction smooth instead of grainy.
      let from: HTMLCanvasElement = src;
      while (from.width / 2 >= nw && from.height / 2 >= nh) {
        const [half, hc] = makeCanvas(Math.round(from.width / 2), Math.round(from.height / 2));
        hc.imageSmoothingQuality = 'high';
        hc.drawImage(from, 0, 0, half.width, half.height);
        from = half;
      }
      c.drawImage(from, 0, 0, nw, nh);
    }, null, nh / doc.height);
  }

  async function askCanvasSize() {
    settle();
    const w = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: doc.width, 'aria-label': 'New width' });
    const hh = h('input', { type: 'number', class: 'field num', min: 1, max: 20000, value: doc.height, 'aria-label': 'New height' });
    let anchor = 4;
    const grid = h('div', { class: 'pe-anchor', role: 'radiogroup', 'aria-label': 'Where the picture stays' });
    const cells = Array.from({ length: 9 }, (_, i) => {
      const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(i === anchor), 'aria-label': ['Top left', 'Top', 'Top right', 'Left', 'Middle', 'Right', 'Bottom left', 'Bottom', 'Bottom right'][i] }, i === anchor ? '●' : '');
      b.addEventListener('click', () => {
        anchor = i;
        cells.forEach((c, j) => {
          c.setAttribute('aria-checked', String(j === i));
          c.textContent = j === i ? '●' : '';
        });
      });
      return b;
    });
    grid.append(...cells);
    const ok = await shell.dialogs.ask({
      title: 'Canvas size',
      body: h('div', { class: 'pe-form' }, h('label', {}, 'Width ', w), h('label', {}, 'Height ', hh), h('div', {}, 'Where the picture stays:'), grid,
        h('p', { class: 'hint' }, 'Adds see-through space round the picture, or cuts its edges, without stretching it.')),
      buttons: [{ label: 'Change', value: true, primary: true }, { label: 'Cancel', value: false }],
      cancel: false,
      primaryEnabled: () => [w, hh].every(i => Number(i.value) >= 1 && Number(i.value) <= 20000) && Number(w.value) * Number(hh.value) <= MAX_PIXELS && !noRoomForLayer(Number(w.value), Number(hh.value), doc.withMasks().length - 1, maskCount()),
    });
    if (!ok) return;
    const nw = Math.round(Number(w.value)), nh = Math.round(Number(hh.value));
    const ax = anchor % 3, ay = Math.floor(anchor / 3);
    const ox = Math.round(((nw - doc.width) * ax) / 2), oy = Math.round(((nh - doc.height) * ay) / 2);
    resizeCanvas('Canvas size', nw, nh, ox, oy);
  }
  function resizeCanvas(label: string, nw: number, nh: number, ox: number, oy: number) {
    const canvases = new Map<Layer, HTMLCanvasElement>();
    const texts = new Map<Layer, TextSpec | null>();
    for (const l of doc.withMasks()) {
      const [c, x] = makeCanvas(nw, nh);
      x.drawImage(l.canvas, ox, oy);
      canvases.set(l, c);
      texts.set(l, l.text ? { ...l.text, x: l.text.x + ox, y: l.text.y + oy } : null);
    }
    const sel = doc.selection ? cropMask(doc.selection, doc.width, doc.full, nw, nh, ox, oy) : null;
    doc.replaceCanvases(label, nw, nh, canvases, sel, texts);
  }

  // ---- Layers ----
  function addLayer(name?: string): Layer | null {
    settle();
    const why = noRoomForLayer(doc.width, doc.height, doc.withMasks().length, maskCount());
    if (why) {
      void shell.dialogs.alert('No room for another layer', why);
      return null;
    }
    const layer = makeLayer(doc.width, doc.height, name ?? nextName(doc.layers.map(l => l.name)));
    const at = doc.indexOf(doc.active) + 1;
    doc.setLayers('New layer', [...doc.layers.slice(0, at), layer, ...doc.layers.slice(at)], layer);
    return layer;
  }
  function duplicateLayer() {
    settle();
    const why = noRoomForLayer(doc.width, doc.height, doc.withMasks().length, maskCount());
    if (why) return void shell.dialogs.alert('No room for another layer', why);
    const a = doc.active;
    if (a.mask) {
      const twice = noRoomForLayer(doc.width, doc.height, doc.withMasks().length + 1, maskCount() + 1);
      if (twice) return void shell.dialogs.alert('No room for another layer', twice);
    }
    const layer = makeLayer(doc.width, doc.height, copyName(doc.layers.map(l => l.name), a.name), { visible: a.visible, opacity: a.opacity, mode: a.mode, text: a.text ? { ...a.text } : null });
    layer.ctx.drawImage(a.canvas, 0, 0);
    if (a.mask) {
      layer.mask = makeLayer(doc.width, doc.height, 'Mask');
      layer.mask.ctx.drawImage(a.mask.canvas, 0, 0);
    }
    const at = doc.indexOf(a) + 1;
    doc.setLayers('Duplicate layer', [...doc.layers.slice(0, at), layer, ...doc.layers.slice(at)], layer);
  }
  function deleteLayer() {
    settle();
    if (doc.layers.length <= 1) return void shell.toast('A picture needs at least one layer.');
    const i = doc.indexOf(doc.active);
    const rest = doc.layers.filter(l => l !== doc.active);
    doc.setLayers('Delete layer', rest, rest[Math.max(0, i - 1)]);
  }
  function shiftLayer(dir: 1 | -1) {
    settle();
    const i = doc.indexOf(doc.active);
    if (i + dir < 0 || i + dir >= doc.layers.length) return;
    doc.setLayers(dir > 0 ? 'Raise layer' : 'Lower layer', moveItem(doc.layers, i, i + dir), doc.active);
  }
  function mergeDown() {
    settle();
    const i = doc.indexOf(doc.active);
    if (i <= 0) return void shell.toast('There is no layer below this one to merge into.');
    const top = doc.active, below = doc.layers[i - 1];
    if (below.locked) return void editable(below);
    // Merging joins what is seen: a hidden layer would either vanish or suddenly show, so it is asked about first.
    const hidden = [top, below].find(l => !l.visible);
    if (hidden) return void shell.dialogs.alert('Show the layer first', `“${hidden.name}” is hidden. Merge down joins the two layers as they look, so show it first (or delete it if it is not wanted).`);
    // Each layer goes in at its own see-through amount, so the picture looks the same after; the merged layer is then
    // fully solid and Normal (as in GIMP). A lower layer with its own blend mode cannot keep that look for the upper
    // layer's pixels too, so it is said.
    // Each goes in as it shows, with its mask applied; the merged layer has no mask.
    const merged = makeLayer(doc.width, doc.height, below.name);
    const c = merged.ctx;
    c.globalAlpha = below.opacity;
    c.drawImage(doc.maskedCanvas(below), 0, 0);
    c.globalAlpha = top.opacity;
    c.globalCompositeOperation = blendInfo(top.mode).canvas;
    c.drawImage(doc.maskedCanvas(top), 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    doc.setLayers('Merge down', [...doc.layers.slice(0, i - 1), merged, ...doc.layers.slice(i + 1)], merged);
    if (below.mode !== 'normal') shell.toast(`“${below.name}” used ${blendInfo(below.mode).label}; the merged layer is Normal, so it may look different. Undo puts both layers back.`);
  }
  function flattenAll() {
    settle();
    if (doc.layers.length === 1 && !doc.layers[0].text && !doc.layers[0].mask && doc.layers[0].visible && doc.layers[0].opacity === 1) return;
    const flat = makeLayer(doc.width, doc.height, 'Background');
    flat.ctx.drawImage(doc.flatten(), 0, 0);
    doc.setLayers('Flatten picture', [flat], flat);
  }
  // ---- Layer masks ----
  /** Paints on the active layer's mask (true) or on its pixels (false). */
  function setMaskEdit(on: boolean) {
    doc.maskEdit = on && !!doc.active.mask;
    panel.refresh();
    refresh();
    note(doc.onMask
      ? `Painting on the mask of “${doc.active.name}”: black hides the layer, white shows it, grey shows it partly.`
      : `Painting on “${doc.active.name}” itself.`);
  }
  function addMask(from: 'white' | 'black' | 'selection') {
    settle();
    const l = doc.active;
    if (l.mask) return void shell.toast(`“${l.name}” has a mask already.`);
    if (!editable(l, true)) return;
    if (from === 'selection' && !doc.selection) return void shell.toast('Select a part first: the mask shows the layer inside it.');
    const why = noRoomForLayer(doc.width, doc.height, doc.withMasks().length, maskCount());
    if (why) return void shell.dialogs.alert('No room for a mask', why);
    doc.setMask('Add layer mask', l, makeMask(doc.width, doc.height, from === 'selection' ? doc.selection! : from));
    setMaskEdit(true);
  }
  function invertLayerMask() {
    settle();
    const m = doc.active.mask;
    if (!m || !editable(doc.active, true)) return;
    // The value seen (a rubbed-out part counts as black) turned round, solid grey.
    doc.changePixels('Invert mask', p => {
      const d = p.data;
      maskToAlpha(d);
      for (let i = 0; i < d.length; i += 4) {
        d[i] = d[i + 1] = d[i + 2] = 255 - d[i + 3];
        d[i + 3] = 255;
      }
    }, undefined, m);
  }
  /** The mask's hiding becomes the layer's own see-through pixels, and the mask goes. */
  function applyMask() {
    settle();
    const l = doc.active;
    // A text layer's words become pixels first (with the mask applied they can no longer be drawn again).
    if (!l.mask || !editable(l, false, false)) return;
    const out = doc.maskedCanvas(l);
    const patch = new PixelPatch(surfaceOf(l.ctx));
    patch.touch(doc.full);
    l.ctx.clearRect(0, 0, doc.width, doc.height);
    l.ctx.drawImage(out, 0, 0);
    doc.setMask('Apply layer mask', l, null, [doc.pixelStep('Apply layer mask', l, patch)]);
    setMaskEdit(false);
  }
  function deleteMask() {
    settle();
    const l = doc.active;
    if (!l.mask || !editable(l, true)) return;
    doc.setMask('Delete layer mask', l, null);
    setMaskEdit(false);
  }

  async function renameLayer(layer: Layer) {
    const name = await shell.dialogs.prompt({ title: 'Rename layer', label: 'Layer name', value: layer.name, ok: 'Rename', check: v => (v.trim() ? (v.length > 200 ? 'Keep it under 200 letters.' : null) : 'Type a name first.') });
    if (name && name.trim() !== layer.name) doc.setMeta('Rename layer', layer, { name: name.trim() });
  }
  function flipLayer(horizontal: boolean) {
    settle();
    if (!editable(doc.active, doc.onMask)) return;
    // The mask while it is being edited, else the layer.
    const l = doc.paint;
    const label = horizontal ? 'Flip layer' : 'Flip layer upside down';
    const sel = doc.selectionCanvas();
    const r = doc.selBounds;
    if (!sel || !r || !doc.selection) {
      const [, x] = makeCanvas(doc.width, doc.height);
      x.translate(horizontal ? doc.width : 0, horizontal ? 0 : doc.height);
      x.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
      x.drawImage(l.canvas, 0, 0);
      doc.changePixels(label, p => {
        p.data.set(x.getImageData(0, 0, doc.width, doc.height).data);
      }, doc.full);
      return;
    }
    // The selected pixels are lifted out, mirrored inside the selection's box and put back; the rest stays.
    const part = doc.selectedPixels(l)!.canvas;
    const [, x] = makeCanvas(doc.width, doc.height);
    x.drawImage(l.canvas, 0, 0);
    x.globalCompositeOperation = 'destination-out';
    x.drawImage(sel, 0, 0);
    x.globalCompositeOperation = 'source-over';
    x.translate(horizontal ? 2 * r.x + r.w : 0, horizontal ? 0 : 2 * r.y + r.h);
    x.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
    x.drawImage(part, r.x, r.y);
    const patch = new PixelPatch(surfaceOf(l.ctx));
    patch.touch(r);
    l.ctx.putImageData(x.getImageData(r.x, r.y, r.w, r.h), r.x, r.y);
    const steps = [doc.pixelStep(label, l, patch), doc.selectionStep(flipMaskIn(doc.selection, doc.width, r, horizontal))];
    steps[1].redo();
    doc.push(group(label, steps));
    doc.render(r);
    doc.onChange('pixels', r);
  }

  // ---- Edit: clipboard, delete, fill ----
  function copy(cut: boolean) {
    settle();
    // What is seen: the mask itself while painting on it, else the layer with its mask applied.
    const got = doc.selectedPixels(doc.paint, true);
    if (!got) return;
    const clip = { ...got, png: -1 };
    internalClip = clip;
    void (async () => {
      try {
        const blob = await new Promise<Blob | null>(res => got.canvas.toBlob(res, 'image/png'));
        if (blob && navigator.clipboard && 'ClipboardItem' in window) {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          clip.png = blob.size;
        }
      } catch {
        // The system clipboard said no (no permission, or not focused): pasting here still works from our own copy.
      }
    })();
    if (cut) {
      if (!editable()) return;
      doc.changePixels('Cut', p => p.data.fill(0));
    }
    shell.toast(cut ? 'Cut.' : `Copied${doc.selection ? ' the selection' : ` “${doc.active.name}”`}.`);
  }
  function clearSelected() {
    settle();
    if (!editable()) return;
    doc.changePixels(doc.selection ? 'Delete' : 'Clear layer', p => p.data.fill(0));
  }
  function fillSelected(hex: string) {
    settle();
    if (!editable()) return;
    const [r, g, b] = hexToRgba(hex);
    doc.changePixels('Fill with colour', p => {
      for (let i = 0; i < p.data.length; i += 4) p.data.set([r, g, b, 255], i);
    });
  }
  async function pasteImage(source: CanvasImageSource & { width: number; height: number }, at: Point | null, asNew: boolean) {
    settle();
    const w = source.width, hgt = source.height;
    if (asNew) {
      if (!(await guard())) return;
      if (w * hgt > MAX_PIXELS || w > MAX_SIDE || hgt > MAX_SIDE) return void shell.dialogs.alert('Too many pixels', `The pasted picture is ${w} × ${hgt} pixels, more than Photo Editor holds.`);
      const layer = makeLayer(w, hgt, 'Background');
      layer.ctx.drawImage(source, 0, 0);
      xf = null;
      doc.reset(w, hgt, [layer]);
      file.open(null);
      dirty = true;
      clean = null;
      flatAgreed.clear();
      panel.refresh();
      fit();
      return;
    }
    // Making room, the new layer and letting go of the selection are one step: one Undo takes the paste back.
    const mark = doc.history.pushes;
    if (w > doc.width || hgt > doc.height) {
      const nw = Math.max(w, doc.width), nh = Math.max(hgt, doc.height);
      const grow = nw * nh <= MAX_PIXELS && nw <= MAX_SIDE && nh <= MAX_SIDE && !noRoomForLayer(nw, nh, doc.withMasks().length, maskCount()) && await shell.dialogs.ask({
        title: 'The pasted picture is bigger',
        text: `It is ${w} × ${hgt} pixels; this picture is ${doc.width} × ${doc.height}. Make this picture ${nw} × ${nh} so all of it fits?`,
        buttons: [{ label: 'Make it bigger', value: true, primary: true }, { label: 'Keep the size', value: false }],
        cancel: false,
      });
      if (grow) resizeCanvas('Make room to paste', nw, nh, 0, 0);
    }
    const why = noRoomForLayer(doc.width, doc.height, doc.withMasks().length, maskCount());
    if (why) {
      doc.history.squash(mark, 'Paste');
      return void shell.dialogs.alert('No room for another layer', why);
    }
    // The pixels go in before the layer is added, so the step holds the pasted layer as it is.
    const layer = makeLayer(doc.width, doc.height, 'Pasted');
    const x = at ? at.x : Math.round((doc.width - w) / 2), y = at ? at.y : Math.round((doc.height - hgt) / 2);
    layer.ctx.drawImage(source, Math.max(Math.min(x, doc.width - 1), 1 - w), Math.max(Math.min(y, doc.height - 1), 1 - hgt));
    const where = doc.indexOf(doc.active) + 1;
    doc.setLayers('Paste', [...doc.layers.slice(0, where), layer, ...doc.layers.slice(where)], layer);
    if (doc.selection) doc.setSelection('Select none', null);
    doc.history.squash(mark, 'Paste');
    refresh();
    setTool('move');
    shell.toast('Pasted as a new layer. Drag to place it; Enter when done.');
  }
  async function pasteFromSystem(asNew: boolean) {
    let blob: Blob | null = null;
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(t => t.startsWith('image/'));
        if (type) {
          blob = await item.getType(type);
          break;
        }
      }
    } catch {
      // No permission to read the clipboard, or nothing there: fall back to our own copy.
    }
    if (blob) return pasteBlob(blob, asNew);
    if (internalClip) return pasteImage(internalClip.canvas, asNew ? null : { x: internalClip.x, y: internalClip.y }, asNew);
    await shell.dialogs.alert('Nothing to paste', 'There is no picture on the clipboard. Copy a picture first (in Photo Editor, or a screenshot or a picture in another program), then paste. If the browser asked about the clipboard and you said no, Ctrl+V still works.');
  }
  /** A picture from the system clipboard: checked for size first; our own copy goes back where it came from. */
  async function pasteBlob(blob: Blob, asNew: boolean) {
    if (blob.size > MAX_FILE) return void shell.dialogs.alert('Too big to paste', `The picture on the clipboard is ${formatSize(blob.size)}; Photo Editor takes up to ${formatSize(MAX_FILE)}.`);
    const tooBig = pictureTooBig(new Uint8Array(await blob.arrayBuffer()));
    if (tooBig) return void shell.dialogs.alert('Too many pixels', tooBig);
    if (!asNew && internalClip && internalClip.png === blob.size) return pasteImage(internalClip.canvas, { x: internalClip.x, y: internalClip.y }, false);
    let img: ImageBitmap;
    try {
      img = await createImageBitmap(blob);
    } catch {
      return void shell.dialogs.alert('Could not paste that', 'The picture on the clipboard could not be read. Try copying it again, or save it as a file and open it.');
    }
    try {
      await pasteImage(img, null, asNew);
    } finally {
      img.close();
    }
  }
  on(app.root, 'paste', async (e: ClipboardEvent) => {
    const target = e.target as HTMLElement;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    const file = [...(e.clipboardData?.items ?? [])].find(i => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
    e.preventDefault();
    if (file) return pasteBlob(file, false);
    if (internalClip) await pasteImage(internalClip.canvas, { x: internalClip.x, y: internalClip.y }, false);
    else await shell.dialogs.alert('Nothing to paste', 'There is no picture on the clipboard. Copy a picture first, then press Ctrl+V here.');
  }, app.signal);

  // ---- Selections from the menu ----
  const selectAll = () => {
    settle();
    doc.setSelection('Select all', rectMask(doc.width, doc.height, doc.full));
  };
  const selectNone = () => {
    settle();
    doc.setSelection('Select none', null);
  };
  const selectInvert = () => {
    settle();
    doc.setSelection('Invert selection', invertMask(doc.selection, doc.width * doc.height));
  };
  async function askFeather() {
    settle();
    if (!doc.selection) return void shell.toast('Select something first.');
    const n = await shell.dialogs.prompt({ title: 'Soften the edge', label: 'Soft edge (pixels)', value: '10', ok: 'Soften', check: v => (Number(v) >= 1 && Number(v) <= 500 ? null : 'Type a number from 1 to 500.') });
    if (!n) return;
    doc.setSelection('Soften selection', feather(doc.selection, doc.width, doc.height, Number(n)));
  }
  const cropToSelection = () => {
    settle();
    if (!doc.selBounds) return void shell.toast('Select something first.');
    cropTo(doc.selBounds, 'Crop to selection');
  };

  // ---- Menus ----
  const applyFilter = (label: string, fn: Parameters<Doc['changePixels']>[1], reach = 0) => {
    settle();
    if (!editable()) return;
    // A filter that reads neighbours (blur, sharpen) gets the pixels just outside the selection's box to read; the
    // selection still keeps the change inside it.
    const b = doc.selBounds;
    doc.changePixels(label, fn, b && reach ? { x: b.x - reach, y: b.y - reach, w: b.w + 2 * reach, h: b.h + 2 * reach } : undefined);
  };
  const runAdjust = async (kind: AdjustKind) => {
    settle();
    // Only the lock is checked now: a text layer becomes pixels only if the change is applied (Cancel keeps the words).
    if (!editable(doc.active, true)) return;
    const mark = doc.history.pushes;
    const layer = doc.active;
    previewing = true;
    try {
      await adjust(shell, doc, kind, () => {
        if (layer.text) editable(layer);
      });
    } finally {
      previewing = false;
    }
    doc.history.squash(mark, ADJUST_TITLES[kind]);
    refresh();
  };
  const runFilter = async (kind: FilterKind) => {
    settle();
    if (!editable(doc.active, true)) return;
    const mark = doc.history.pushes;
    const layer = doc.active;
    previewing = true;
    // The filter is worked out in a worker while the desktop goes on: its result is used only for this same picture,
    // unchanged since the window opened.
    const gen = file.generation;
    const editsAt = edits;
    try {
      await runFilterWindow(shell, doc, kind, () => {
        if (layer.text) editable(layer);
      }, () => file.current(gen) && edits === editsAt && doc.active === layer);
    } finally {
      previewing = false;
    }
    doc.history.squash(mark, FILTER_TITLES[kind]);
    refresh();
  };
  // ---- The menu bar and the toolbars (the desktop's own: shell/menubar.ts and shell/toolbars.ts) ----
  const fileMenu = (): MenuItem[] => [
    { label: 'New...', action: () => void askNew() },
    { label: 'Open...', hint: 'Ctrl+O', action: () => void openPicked() },
    { separator: true },
    { label: 'Save', hint: 'Ctrl+S', action: () => void save() },
    { label: 'Save as...', hint: 'Ctrl+Shift+S', action: () => void saveAs() },
    { separator: true },
    { label: 'Close', action: () => app.close() },
  ];
  const editMenu = (): MenuItem[] => [
    { label: 'Undo', hint: 'Ctrl+Z', disabled: !doc.history.undoList.length, action: undo },
    { label: 'Redo', hint: 'Ctrl+Y', disabled: !doc.history.redoList.length, action: redo },
    { separator: true },
    { label: 'Cut', hint: 'Ctrl+X', action: () => copy(true) },
    { label: 'Copy', hint: 'Ctrl+C', action: () => copy(false) },
    { label: 'Paste as a new layer', hint: 'Ctrl+V', action: () => void pasteFromSystem(false) },
    { label: 'Paste as a new picture', action: () => void pasteFromSystem(true) },
    { separator: true },
    { label: doc.selection ? 'Delete the selected part' : 'Clear the layer', hint: 'Delete', action: clearSelected },
    { label: 'Fill with the colour', action: () => fillSelected(colour.value) },
    { label: 'Fill with the second colour', action: () => fillSelected(colour2.value) },
  ];
  const viewMenu = (): MenuItem[] => [
    { label: 'Zoom in', hint: '+', action: () => stepZoom(1) },
    { label: 'Zoom out', hint: '-', action: () => stepZoom(-1) },
    { label: 'Fit the window', hint: '0', action: fit },
    { label: 'Actual size', hint: '1', action: actualSize },
    { separator: true },
    { label: 'Layers panel', hint: 'F7', checked: !panel.el.hidden, action: () => showPanel(panel.el.hidden === true) },
  ];
  const imageMenu = (): MenuItem[] => [
    { label: 'Resize picture...', action: () => void askResize() },
    { label: 'Canvas size...', action: () => void askCanvasSize() },
    { label: 'Crop to selection', disabled: !doc.selection, action: cropToSelection },
    { separator: true },
    { label: 'Rotate left', action: () => rotate(-1) },
    { label: 'Rotate right', action: () => rotate(1) },
    { label: 'Flip left to right', action: () => flipAll(true) },
    { label: 'Flip upside down', action: () => flipAll(false) },
    { separator: true },
    { label: 'Flatten picture (join all layers)', disabled: doc.layers.length < 2, action: flattenAll },
    { separator: true },
    { label: 'Meme...', checked: meme.isOpen, action: () => meme.toggle() },
  ];
  const layerMenu = (): MenuItem[] => [
    { label: 'New layer', action: () => void addLayer() },
    { label: 'Duplicate layer', action: duplicateLayer },
    { label: 'Delete layer', disabled: doc.layers.length < 2, action: deleteLayer },
    { separator: true },
    { label: 'Raise layer', disabled: doc.indexOf(doc.active) >= doc.layers.length - 1, action: () => shiftLayer(1) },
    { label: 'Lower layer', disabled: doc.indexOf(doc.active) <= 0, action: () => shiftLayer(-1) },
    { label: 'Merge down', hint: 'Ctrl+E', disabled: doc.indexOf(doc.active) <= 0, action: mergeDown },
    { label: 'Flatten picture', disabled: doc.layers.length < 2, action: flattenAll },
    { separator: true },
    { label: 'Rename layer...', action: () => void renameLayer(doc.active) },
    { label: 'Change the text...', disabled: !doc.active.text, action: () => void editText(doc.active) },
    { label: 'Text to pixels', disabled: !doc.active.text, action: () => doc.setMeta('Text to pixels', doc.active, { text: null }) },
    { separator: true },
    { label: 'Add mask (white: all shows)', disabled: !!doc.active.mask, action: () => addMask('white') },
    { label: 'Add mask (black: all hidden)', disabled: !!doc.active.mask, action: () => addMask('black') },
    { label: 'Add mask from the selection', disabled: !!doc.active.mask || !doc.selection, action: () => addMask('selection') },
    { label: 'Paint on the mask', checked: doc.onMask, disabled: !doc.active.mask, action: () => setMaskEdit(!doc.onMask) },
    { label: 'Invert the mask', disabled: !doc.active.mask, action: invertLayerMask },
    { label: 'Apply the mask', disabled: !doc.active.mask, action: applyMask },
    { label: 'Delete the mask', disabled: !doc.active.mask, action: deleteMask },
    { separator: true },
    { label: 'Flip layer left to right', action: () => flipLayer(true) },
    { label: 'Flip layer upside down', action: () => flipLayer(false) },
  ];
  const selectMenu = (): MenuItem[] => [
    { label: 'All', hint: 'Ctrl+A', action: selectAll },
    { label: 'None', hint: 'Ctrl+Shift+A', disabled: !doc.selection, action: selectNone },
    { label: 'Invert', hint: 'Ctrl+I', action: selectInvert },
    { separator: true },
    { label: 'Soften the edge...', disabled: !doc.selection, action: () => void askFeather() },
    { label: 'Crop to selection', disabled: !doc.selection, action: cropToSelection },
  ];
  const toolsMenu = (): MenuItem[] => TOOLS.map(([id, , name, key]) => ({ label: name, hint: keyName(key), checked: tool === id, action: () => setTool(id) }));
  const colourMenu = (): MenuItem[] => [
    { label: 'Brightness and contrast...', action: () => void runAdjust('brightness') },
    { label: 'Levels...', hint: 'Ctrl+L', action: () => void runAdjust('levels') },
    { label: 'Curves...', hint: 'Ctrl+M', action: () => void runAdjust('curves') },
    { label: 'Hue and saturation...', hint: 'Ctrl+U', action: () => void runAdjust('hue') },
    { label: 'Colour balance...', action: () => void runAdjust('balance') },
    { separator: true },
    { label: 'Threshold...', action: () => void runAdjust('threshold') },
    { label: 'Posterise...', action: () => void runAdjust('posterise') },
    { label: 'Desaturate...', action: () => void runAdjust('desaturate') },
    { label: 'Invert colours', action: () => applyFilter('Invert colours', invert) },
  ];
  const filterMenu = (): MenuItem[] => [
    { label: 'Greyscale', action: () => applyFilter('Greyscale', p => desaturate(p, 'luminance')) },
    { label: 'Sepia', action: () => applyFilter('Sepia', sepia) },
    { separator: true },
    { label: 'Blur a little', action: () => applyFilter('Blur a little', p => convolve3(p, BLUR), 1) },
    { label: 'Sharpen a little', action: () => applyFilter('Sharpen a little', p => convolve3(p, SHARPEN), 1) },
    { separator: true },
    { label: 'Gaussian blur...', action: () => void runFilter('gaussian') },
    { label: 'Motion blur...', action: () => void runFilter('motion') },
    { separator: true },
    { label: 'Sharpen (unsharp mask)...', action: () => void runFilter('unsharp') },
    { label: 'High pass...', action: () => void runFilter('highpass') },
    { separator: true },
    { label: 'Reduce noise...', action: () => void runFilter('median') },
    { label: 'Add noise...', action: () => void runFilter('noise') },
    { separator: true },
    { label: 'Pixelate...', action: () => void runFilter('pixelate') },
    { label: 'Emboss...', action: () => void runFilter('emboss') },
    { label: 'Find edges...', action: () => void runFilter('edges') },
    { label: 'Vignette...', action: () => void runFilter('vignette') },
  ];
  const helpMenu = (): MenuItem[] => [
    { label: 'What Photo Editor does and leaves out', action: () => void showHelp() },
    { label: 'Keys', action: () => void showKeys() },
  ];
  /** The menus as the bar has them (each made afresh as it opens). */
  const barItems = (items: MenuItem[]): BarItem[] => items.map(i => (i.separator ? { separator: true } : {
    label: i.label, shortcut: i.hint, danger: i.danger, action: i.action,
    enabled: i.disabled ? () => false : undefined,
    checked: i.checked === undefined ? undefined : () => !!i.checked,
    submenu: i.submenu ? barItems(i.submenu) : undefined,
  }));
  const btn = (id: string, icon: ToolIconId, label: string, action: () => void, more: Partial<ToolButton> = {}): ToolButton => ({ id, icon, label, action, ...more });
  const toolbars: ToolbarSpec[] = [
    { id: 'standard', name: 'Standard', tools: [
      btn('new', 'new', 'New...', () => void askNew()),
      btn('open', 'open', 'Open...', () => void openPicked(), { shortcut: 'Ctrl+O' }),
      btn('save', 'save', 'Save', () => void save(), { shortcut: 'Ctrl+S' }),
      btn('save-as', 'save-as', 'Save as...', () => void saveAs(), { shortcut: 'Ctrl+Shift+S' }), '|',
      btn('undo', 'undo', 'Undo', undo, { shortcut: 'Ctrl+Z', enabled: () => doc.history.undoList.length > 0 }),
      btn('redo', 'redo', 'Redo', redo, { shortcut: 'Ctrl+Y', enabled: () => doc.history.redoList.length > 0 }), '|',
      btn('zoom-out', 'zoom-out', 'Zoom out', () => stepZoom(-1), { shortcut: '-' }),
      btn('zoom-fit', 'zoom-fit', 'Fit the window', fit, { shortcut: '0' }),
      btn('zoom-actual', 'zoom-actual', 'Actual size', actualSize, { shortcut: '1' }),
      btn('zoom-in', 'zoom-in', 'Zoom in', () => stepZoom(1), { shortcut: '+' }), '|',
      btn('rotate-left', 'rotate-left', 'Rotate left', () => rotate(-1)),
      btn('rotate-right', 'rotate-right', 'Rotate right', () => rotate(1)),
      btn('flip-horizontal', 'flip-horizontal', 'Flip left to right', () => flipAll(true)),
      btn('flip-vertical', 'flip-vertical', 'Flip upside down', () => flipAll(false)), '|',
      btn('layers', 'layers', 'Layers', () => showPanel(panel.el.hidden === true), { shortcut: 'F7', pressed: () => !panel.el.hidden }),
    ] },
    { id: 'tools', name: 'Tools', side: 'left', columns: 2, tools: [
      ...TOOLS.map(([id, icon, name, key]) => btn(`tool-${id}`, icon, name, () => setTool(id), { shortcut: keyName(key), pressed: () => tool === id })), '|',
      btn('meme', 'meme', 'Meme: bars and text boxes', () => meme.toggle(), { pressed: () => meme.isOpen }),
    ] },
    { id: 'options', name: 'Tool options', tools: [{ widget: options }] },
  ];
  // Nothing kept yet (or not readable just now): the usual places.
  const kept = await settingsKept.load();
  memeBars = readBars(kept.meme);
  bar = classicBar({
    menus: [
      { label: 'File', items: () => barItems(fileMenu()) },
      { label: 'Edit', items: () => barItems(editMenu()) },
      { label: 'View', items: () => barItems(viewMenu()) },
      { label: 'Image', items: () => barItems(imageMenu()) },
      { label: 'Layer', items: () => barItems(layerMenu()) },
      { label: 'Select', items: () => barItems(selectMenu()) },
      { label: 'Tools', items: () => barItems(toolsMenu()) },
      { label: 'Colours', items: () => barItems(colourMenu()) },
      { label: 'Filters', items: () => barItems(filterMenu()) },
      { label: 'Help', items: () => barItems(helpMenu()) },
    ],
    toolbars,
  }, {
    layer: shell.menus, signal: app.signal, scope: app.root, doc: () => stage, label: 'Photo Editor menus',
    layout: { saved: kept.toolbars, save: v => keepSetting('toolbars', v) },
  });
  app.root.replaceChildren(bar.el, bar.dock(body), foot);

  async function showHelp() {
    await shell.dialogs.alert('Photo Editor', [
      'Layer masks (Layer menu): add one white, black or from the selection, then paint on it: black hides the layer, white shows it, grey shows it partly; the eraser shows it again. Click the mask’s small picture in the Layers panel (or Layer > Paint on the mask) to paint on it; click the layer’s to paint on the layer. Invert, apply or delete a mask. Saved in .ora: other programs see the layer as it looks here, and Photo Editor gets the mask back.',
      'Layers: add, copy, delete, rename, drag to reorder, hide, see-through amount, 16 blend modes, lock, merge down, flatten. Text layers stay editable until merged, turned into pixels, painted on or changed with a colour window or filter, or turned, flipped or resized with the whole picture (each says so, and Undo brings the words back).',
      'Text: click with the Text tool to write; an outline can go round the letters (on or off, its colour and width; "White with black outline" sets both colours at once). The words stay editable, outline and all, in .ora files.',
      'Meme (Image > Meme..., or the Meme button): white bars at the top, the bottom or both, added to the picture (it grows) or laid over it; text boxes whose words fit the box, white with a black outline on the picture and black on a bar. Drag a box to move it, its squares to stretch it; the arrow keys nudge it and Delete takes it away (with the picture clicked, not while typing). Done closes the panel; empty boxes go.',
      'Selections: rectangle, ellipse, lasso, magic wand; add (Shift), take away (Alt); invert; soft edges. Painting, fills, filters and colour changes stay inside the selection.',
      'Painting: brush and eraser (size, hardness, opacity, spacing, pen pressure), line, arrow, rectangle, ellipse, fill, gradient. Retouching: clone, heal, smudge, dodge / burn, blur / sharpen.',
      'Colour: brightness and contrast, levels, curves, hue and saturation, colour balance, threshold, posterise, desaturate, invert. Filters: greyscale, sepia, blur a little, sharpen a little; and with settings and a preview: Gaussian blur, motion blur, sharpen (unsharp mask), high pass, reduce noise, add noise, pixelate, emboss, find edges, vignette. On a big photo a filter can take a few seconds.',
      'Move, stretch and turn a layer or a selection; crop, resize, canvas size, rotate, flip.',
      'Files: opens PNG, JPEG, GIF (first frame), WebP, AVIF, BMP, SVG, ICO and OpenRaster (.ora). Saves PNG, JPEG and WebP as one flat picture, and .ora with the layers (GIMP and Krita open it). JPEG and WebP lose a little detail each time they are saved (PNG and .ora do not), so Save does nothing when there are no changes. Saving over a photo asks first when the file holds what is not kept (camera details, print size, colour profile, 16-bit or CMYK colour); a moving GIF, PNG or WebP keeps its first frame only and is always saved as a new file.',
      'Left out: opening GIMP .xcf or Photoshop .psd files with their layers (flatten them elsewhere first, or save as .ora in GIMP); masks in an .ora from GIMP or Krita (the layer opens as it looks); layer groups (an .ora with groups opens as one list); paths and Bézier curves; perspective and warp; camera RAW, CMYK, 16-bit colour and colour profiles; most of GIMP\'s filters; scripts, plug-ins and batch work; animation.',
      `Limits: pictures up to ${MAX_PIXELS / 1e6} million pixels and ${MAX_SIDE.toLocaleString()} on a side; all layers together up to about 150 million pixels (for example 12 layers of 12 megapixels; a mask counts as a layer), and 100 layers at most. Undo keeps the most recent steps up to about 256 MB.`,
    ].join('\n\n'));
  }
  async function showKeys() {
    await shell.dialogs.alert('Photo Editor keys', [
      'Tools: ' + TOOLS.map(([, , name, key]) => `${keyName(key)} ${name.split(' (')[0].split(':')[0]}`).join(' · '),
      'Space (held): move around · + and - zoom · 0 fit · 1 actual size · [ and ] brush size · X swap colours',
      'Ctrl+Z undo · Ctrl+Y redo · Ctrl+X / C / V cut, copy, paste · Delete clear · Ctrl+A select all · Ctrl+Shift+A select none · Ctrl+I invert · Ctrl+E merge down · Ctrl+L levels · Ctrl+M curves · Ctrl+U hue and saturation · F7 Layers panel',
      'Enter applies a crop or a move, closes a lasso · Escape cancels them',
    ].join('\n\n'));
  }

  // ---- Wiring ----
  const openPicked = async () => {
    settle();
    if (!(await guard())) return;
    const p = await pickFile(shell, { title: 'Open picture', folder: path ? parentPath(path) : '/Pictures', accept: OPEN_EXTS, types: OPEN_CHOICES });
    if (p) await openPath(p);
  };
  on(cropApply, 'click', applyCrop, app.signal);
  on(cropCancel, 'click', endCrop, app.signal);
  on(xfApply, 'click', () => {
    commitTransform();
    stage.focus({ preventScroll: true });
  }, app.signal);
  on(xfCancel, 'click', () => {
    cancelTransform();
    stage.focus({ preventScroll: true });
  }, app.signal);
  on(swapBtn, 'click', () => ([colour.value, colour2.value] = [colour2.value, colour.value]), app.signal);
  const showPanel = (yes: boolean) => {
    panel.el.hidden = !yes;
    bar?.refresh();
    if (autoFit) requestAnimationFrame(fit);
  };
  on(stage, 'wheel', (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1 : -1);
  }, app.signal, { passive: false });
  on(app.root, 'keydown', (e: KeyboardEvent) => {
    const t = e.target;
    const typing = (t instanceof HTMLInputElement && !['range', 'checkbox', 'color', 'radio'].includes(t.type)) || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
    // A focused button, tick box or slider keeps Enter, Space, Delete and Backspace for itself.
    const control = t instanceof HTMLButtonElement || t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const act = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    if (ctrl && k === 's') return act(() => void (e.repeat ? undefined : e.shiftKey ? saveAs() : save()));
    if (ctrl && k === 'o') return act(() => void (e.repeat ? undefined : openPicked()));
    // In a box being typed in, Ctrl+Z undoes the typing, not the picture.
    if (typing) return;
    if (ctrl && k === 'z') return act(() => (e.shiftKey ? redo() : undo()));
    if (ctrl && k === 'y') return act(redo);
    if (ctrl && k === 'a') return act(e.shiftKey ? selectNone : selectAll);
    if (ctrl && k === 'd') return act(selectNone);
    if (ctrl && k === 'i') return act(selectInvert);
    if (ctrl && k === 'c') return act(() => copy(false));
    if (ctrl && k === 'x') return act(() => copy(true));
    if (ctrl && k === 'e') return act(mergeDown);
    if (ctrl && k === 'l') return act(() => void runAdjust('levels'));
    if (ctrl && k === 'm') return act(() => void runAdjust('curves'));
    if (ctrl && k === 'u') return act(() => void runAdjust('hue'));
    if (e.key === 'F7') return act(() => showPanel(panel.el.hidden === true));
    if (ctrl || e.altKey) return;
    if (e.key === 'Enter' && !control) {
      if (cropBox) return act(applyCrop);
      if (xf) return act(commitTransform);
      if (lasso) return act(closeLasso);
    }
    if (e.key === 'Escape') {
      if (textDrag) return act(cancelTextDrag);
      if (cropBox) return act(endCrop);
      if (xf) return act(cancelTransform);
      if (lasso) return act(endLasso);
    }
    // The Delete key clears a selection only. With nothing selected (or in the Layers list) it leaves the pixels alone:
    // clearing the whole layer is Edit > Clear the layer.
    // Meme: with the picture holding the keyboard (never a field), the arrows nudge the chosen box, Delete takes it away.
    if (meme.isOpen && t === stage && meme.key(e)) return act(() => undefined);
    if ((e.key === 'Delete' || e.key === 'Backspace') && !control) {
      if (t instanceof Element && t.closest('.pe-layers')) return act(() => undefined);
      if (!doc.selection) return act(() => note('Nothing is selected: Delete clears a selection. To clear the whole layer, use Edit > Clear the layer.'));
      return act(clearSelected);
    }
    if (e.key === ' ' && !spaceHeld && !control) {
      spaceHeld = true;
      stage.dataset.tool = 'hand';
      return act(() => undefined);
    }
    if (e.key === '+' || e.key === '=') return act(() => stepZoom(1));
    if (e.key === '-') return act(() => stepZoom(-1));
    if (e.key === '0') return act(fit);
    if (e.key === '1') return act(actualSize);
    if (e.key === '[' || e.key === ']') return act(() => size.set(Math.max(1, Math.min(400, Math.round(size.value * (e.key === ']' ? 1.25 : 0.8)) + (e.key === ']' ? 1 : 0)))));
    if (k === 'x' && !e.shiftKey) return act(() => swapBtn.click());
    const hit = TOOLS.find(([, , , key]) => key === (e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase()) && (e.shiftKey === (key !== key.toLowerCase())));
    if (hit) act(() => setTool(hit[0]));
  }, app.signal);
  // Space let go anywhere (another window, the taskbar) ends the hand, or every click after would pan.
  const letGoOfSpace = () => {
    if (!spaceHeld) return;
    spaceHeld = false;
    stage.dataset.tool = tool;
  };
  on(document, 'keyup', (e: KeyboardEvent) => e.key === ' ' && letGoOfSpace(), app.signal);
  on(window, 'blur', letGoOfSpace, app.signal);
  on(app.root, 'focusout', (e: FocusEvent) => !app.root.contains(e.relatedTarget as Node | null) && letGoOfSpace(), app.signal);
  const sizeWatch = new ResizeObserver(() => autoFit && fit());
  sizeWatch.observe(stage);
  app.signal.addEventListener('abort', () => sizeWatch.disconnect());

  setTool('brush');
  blank(800, 600, true);
  // A narrow window starts with the Layers panel hidden (the toolbar button brings it back).
  if (app.root.clientWidth && app.root.clientWidth < 700) showPanel(false);
  if (arg && recovery.owns(arg)) {
    try {
      await openOraFile(await shell.fs.readFile(arg));
      const was = await recovery.adopt(arg);
      recoveredName = was.label;
      recoveredFolder = was.path ? parentPath(was.path) : null;
      // It starts unsaved: Save asks where.
      dirty = true;
      clean = null;
      edits++;
      panel.refresh();
      fit();
      refresh();
      shell.toast(`Recovered “${was.label}”: a copy kept before it was saved. Save it to keep it (Save asks where).`);
    } catch {
      await shell.dialogs.alert('Could not open that', 'This recovery copy could not be read: it may have been cut short while it was being kept. Nothing else was changed.');
      refresh();
    }
  } else {
    if (arg) await openPath(arg);
    void recovery.offer(false, { untouched: () => !path && !dirty && !recoveredName, close: () => app.close() });
  }
  stage.focus();
}
