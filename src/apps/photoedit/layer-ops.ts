// Photo Editor's layer commands that need only the picture and a few of the window's helpers: a layer mask added,
// painted on, inverted, applied or deleted, and a layer renamed or flipped. Each is one Undo step, as before.
import type { Shell } from '../../shell/types.ts';
import { makeCanvas, makeMask, maskToAlpha, surfaceOf, type Doc, type Layer } from './doc.ts';
import { group, PixelPatch } from './history.ts';
import { noRoomForLayer } from './layers.ts';
import { flipMaskIn } from './selection.ts';

/** What the layer commands need of their Photo Editor window. */
export interface LayerOpsWindow {
  doc: Doc;
  shell: Shell;
  /** The Layers panel, drawn again after a change. */
  panel: { refresh(): void };
  /** Draws the picture and its controls again. */
  refresh: () => void;
  /** Says something in the status line. */
  note: (text: string) => void;
  /** Ends what the current tool is part way through first. */
  settle: () => void;
  /** Whether that layer (or its mask) can be changed now; says why not when it cannot. */
  editable: (layer: Layer, keepText?: boolean, onMask?: boolean) => boolean;
  /** How many layers have a mask. */
  maskCount: () => number;
}

export function layerOps(w: LayerOpsWindow) {
  const { doc, shell, panel, refresh, note, settle, editable, maskCount } = w;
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

  return { setMaskEdit, addMask, invertLayerMask, applyMask, deleteMask, renameLayer, flipLayer };
}
