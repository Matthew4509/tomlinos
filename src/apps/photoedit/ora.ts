// OpenRaster (.ora): the layered picture file GIMP, Krita and MyPaint open. It is a zip holding "mimetype" first and
// unpacked (the words "image/openraster"), "stack.xml" (the layers, top first), one PNG per layer in data/, the
// whole picture as "mergedimage.png" and a small "Thumbnails/thumbnail.png" (256 pixels at most).
// OpenRaster has no layer masks. A masked layer's own PNG is written with the mask applied, so GIMP and Krita show it
// as it looks here; two more PNGs (the layer before masking, and the mask) are named in attributes only this editor
// reads, so the mask comes back to be edited again.
// A file from outside is untrusted: entries, sizes and pixels are capped BEFORE anything is decoded.
import { zipStore } from '../../core/zip.ts';
import { child, escapeAttr, parseXml, XmlProblem, type XmlEl } from '../../core/xml.ts';
import { ArchiveError, readZip, safeParts, type ArchiveEntry } from '../../core/unzip.ts';
import { imageSize, MAX_PICTURE_PIXELS } from '../../core/imagesize.ts';
import { blendFromOra, blendInfo, LAYER_BUDGET, MAX_LAYERS, type BlendMode } from './layers.ts';

export const ORA_TYPE = 'image/openraster';
/** stack.xml bigger than this is refused (a real one is a few kilobytes). */
const MAX_STACK_XML = 1024 * 1024;
const MAX_ENTRIES = 1000;
/** One packed layer PNG may be at most this big. */
const MAX_LAYER_FILE = 100 * 1024 * 1024;
/** The longest side Photo Editor makes or opens (some browsers cannot draw a canvas past 32,767 pixels on a side). */
export const MAX_SIDE = 20000;

export class OraProblem extends Error {}

/** Settings an editable text layer keeps (saved inside stack.xml as one attribute this editor reads back). */
export interface TextSpec {
  text: string;
  family: string;
  size: number;
  colour: string;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  x: number;
  y: number;
  /** An outline drawn behind the letters (white text with a black edge). Width 0: worked out from the size. */
  outline?: TextOutline;
  /** A text box (Meme): the words are wrapped to its width and stand in its middle; x and y are its top left. */
  box?: TextBox;
}

export interface TextBox {
  w: number;
  h: number;
  /** The size is worked out so the words fill the box (the size above is then not used). */
  fit: boolean;
  /** Kept at the top or bottom of the picture (in a bar when there is one); dragging the box lets it go. */
  dock?: 'top' | 'bottom';
  /** Its colours follow where it is: white with a black outline on the picture, black on a bar. Choosing a colour or
   *  the outline by hand ends that. */
  auto?: boolean;
}

export interface TextOutline {
  colour: string;
  /** Pixels outside the letters, 1 to 20; 0 means one twelfth of the text size. */
  width: number;
}

export interface OraLayer {
  name: string;
  /** Path inside the zip, e.g. "data/layer1.png". */
  src: string;
  x: number;
  y: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  mode: BlendMode;
  text?: TextSpec;
  /** Paths of this editor's mask parts: the mask itself (grey), and the layer before masking. */
  mask?: { mask: string; unmasked: string };
  /** This layer is a meme's bars: how they were made, as saved (checked on reading by meme.ts readSavedBars). */
  bars?: unknown;
}

export interface OraStack {
  width: number;
  height: number;
  /** Top layer first, as in the file. */
  layers: OraLayer[];
}

const NS = 'urn:tomlinos:openraster:1';

export function writeStack(s: OraStack): string {
  const layers = s.layers.map(l => {
    const attrs: Array<[string, string]> = [
      ['name', l.name], ['src', l.src], ['x', String(Math.round(l.x))], ['y', String(Math.round(l.y))],
      ['opacity', String(Math.round(l.opacity * 1000) / 1000)], ['visibility', l.visible ? 'visible' : 'hidden'],
      ['composite-op', blendInfo(l.mode).ora],
    ];
    if (l.locked) attrs.push(['edit-locked', 'true']);
    if (l.text) attrs.push(['tomlinos:text', JSON.stringify(l.text)]);
    if (l.mask) attrs.push(['tomlinos:mask', l.mask.mask], ['tomlinos:unmasked', l.mask.unmasked]);
    if (l.bars) attrs.push(['tomlinos:bars', JSON.stringify(l.bars)]);
    return `  <layer ${attrs.map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ')}/>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.5" w="${s.width}" h="${s.height}" xmlns:tomlinos="${NS}">\n <stack>\n${layers.join('\n')}\n </stack>\n</image>\n`;
}

/** What reading a stack turned up that this editor could not keep exactly. */
export interface StackRead {
  stack: OraStack;
  notes: string[];
}

function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) ? n : fallback;
}

/** A text layer's outline as saved; anything not plainly an outline is left off (files from before it have none). */
function readOutline(raw: unknown): { outline?: TextOutline } {
  if (!raw || typeof raw !== 'object') return {};
  const o = raw as Partial<TextOutline>;
  const width = Number(o.width);
  if (!/^#[0-9a-f]{6}$/i.test(String(o.colour)) || !Number.isFinite(width)) return {};
  return { outline: { colour: String(o.colour), width: Math.min(20, Math.max(0, Math.round(width))) } };
}

/** A text box as saved; one that is not plainly a box is left off (the words then stand as plain text). */
function readBox(raw: unknown): { box?: TextBox } {
  if (!raw || typeof raw !== 'object') return {};
  const b = raw as Partial<TextBox>;
  const w = Number(b.w), hgt = Number(b.h);
  if (!Number.isFinite(w) || !Number.isFinite(hgt) || w < 1 || hgt < 1) return {};
  const box: TextBox = { w: Math.min(MAX_SIDE, Math.round(w)), h: Math.min(MAX_SIDE, Math.round(hgt)), fit: b.fit !== false };
  if (b.dock === 'top' || b.dock === 'bottom') box.dock = b.dock;
  if (b.auto === true) box.auto = true;
  return { box };
}

function readText(raw: string | undefined): TextSpec | undefined {
  if (!raw) return undefined;
  try {
    const t = JSON.parse(raw) as Partial<TextSpec>;
    if (typeof t.text !== 'string' || typeof t.family !== 'string') return undefined;
    return {
      text: t.text.slice(0, 10000), family: t.family.slice(0, 100), size: Math.min(2000, Math.max(1, num(String(t.size), 32))),
      colour: /^#[0-9a-f]{6}$/i.test(String(t.colour)) ? String(t.colour) : '#000000', bold: !!t.bold, italic: !!t.italic,
      align: t.align === 'center' || t.align === 'right' ? t.align : 'left', x: num(String(t.x), 0), y: num(String(t.y), 0),
      ...readOutline(t.outline),
      ...readBox(t.box),
    };
  } catch {
    return undefined;
  }
}

export function readStack(xml: string): StackRead {
  let root: XmlEl;
  try {
    root = parseXml(xml);
  } catch (error) {
    if (error instanceof XmlProblem) throw new OraProblem(`Its list of layers (stack.xml) is damaged: ${error.message}`);
    throw error;
  }
  if (root.name !== 'image') throw new OraProblem('Its list of layers (stack.xml) does not start with <image>.');
  const width = Math.round(num(root.attrs.w, 0));
  const height = Math.round(num(root.attrs.h, 0));
  if (!(width >= 1 && height >= 1)) throw new OraProblem('It does not say how big the picture is.');
  const notes = new Set<string>();
  const layers: OraLayer[] = [];
  // Groups are opened out into one list (this editor has no groups); a group's own opacity and mode are not kept.
  const walk = (stack: XmlEl, ox: number, oy: number, hidden: boolean, depth: number) => {
    for (const el of stack.kids) {
      if (layers.length > MAX_LAYERS) return;
      if (el.name === 'stack') {
        if (depth > 0 || el.attrs.name) notes.add('Layer groups were opened out into one list of layers; a group\'s own see-through amount and blend mode were not kept.');
        if (depth > 20) {
          notes.add('Layers inside more than 20 groups, one inside another, were left out.');
          continue;
        }
        walk(el, ox + num(el.attrs.x, 0), oy + num(el.attrs.y, 0), hidden || el.attrs.visibility === 'hidden', depth + 1);
      } else if (el.name === 'layer') {
        const src = el.attrs.src ?? '';
        if (!src) continue;
        let mode = blendFromOra(el.attrs['composite-op']);
        if (!mode) {
          notes.add(`A blend mode this editor does not have (${String(el.attrs['composite-op']).slice(0, 40)}) was read as Normal.`);
          mode = 'normal';
        }
        const layer: OraLayer = {
          name: (el.attrs.name ?? '').slice(0, 200) || `Layer ${layers.length + 1}`,
          src, x: ox + num(el.attrs.x, 0), y: oy + num(el.attrs.y, 0),
          opacity: Math.min(1, Math.max(0, num(el.attrs.opacity, 1))),
          visible: !hidden && el.attrs.visibility !== 'hidden',
          locked: el.attrs['edit-locked'] === 'true',
          mode,
        };
        const text = readText(el.attrs['tomlinos:text']);
        if (text) layer.text = text;
        const mask = el.attrs['tomlinos:mask'], unmasked = el.attrs['tomlinos:unmasked'];
        if (mask && unmasked) layer.mask = { mask: mask.slice(0, 500), unmasked: unmasked.slice(0, 500) };
        const bars = el.attrs['tomlinos:bars'];
        if (bars && bars.length <= 1000) {
          try {
            layer.bars = JSON.parse(bars);
          } catch {
            // Not bars this editor wrote: the layer is plain pixels.
          }
        }
        layers.push(layer);
      } else if (el.name === 'text' || el.name === 'filter') {
        notes.add('A text or filter element in the stack was left out (only picture layers are read).');
      }
    }
  };
  const top = child(root, 'stack');
  if (!top) throw new OraProblem('Its list of layers (stack.xml) has no <stack>.');
  walk(top, 0, 0, false, 0);
  if (layers.length > MAX_LAYERS) throw new OraProblem(`It has more than ${MAX_LAYERS} layers, the most Photo Editor holds.`);
  if (!layers.length) throw new OraProblem('It has no layers.');
  return { stack: { width, height, layers }, notes: [...notes] };
}

export interface OraParts {
  stack: OraStack;
  /** PNG bytes for each layer, in the same order as stack.layers. */
  layerPngs: Uint8Array[];
  merged: Uint8Array;
  thumbnail: Uint8Array;
  /** More parts (a masked layer's mask and unmasked pixels), each under the path its layer names. */
  extra?: Array<{ name: string; data: Uint8Array }>;
}

/** The .ora file. mimetype goes first and unpacked (readers check it at a fixed place); PNGs are already packed, so
 *  everything is stored as it is. */
export function buildOra(p: OraParts): Uint8Array<ArrayBuffer> {
  const now = Date.now();
  const enc = new TextEncoder();
  return zipStore([
    { name: 'mimetype', data: enc.encode(ORA_TYPE), modified: now },
    { name: 'stack.xml', data: enc.encode(writeStack(p.stack)), modified: now },
    ...p.stack.layers.map((l, i) => ({ name: l.src, data: p.layerPngs[i], modified: now })),
    ...(p.extra ?? []).map(e => ({ name: e.name, data: e.data, modified: now })),
    { name: 'mergedimage.png', data: p.merged, modified: now },
    { name: 'Thumbnails/thumbnail.png', data: p.thumbnail, modified: now },
  ]);
}

/** The size of the thumbnail: the picture's shape, 256 pixels at most on the long side. */
export function thumbSize(w: number, h: number): [number, number] {
  const k = Math.min(1, 256 / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

export interface OraOpened {
  stack: OraStack;
  notes: string[];
  /** The PNG bytes of a layer, checked for size first. */
  layerPng(layer: OraLayer): Promise<Uint8Array>;
  /** Another PNG the stack names for this layer (its mask parts), checked the same way. */
  partPng(path: string, layer: OraLayer): Promise<Uint8Array>;
  /** The whole picture as one PNG (mergedimage.png), checked the same way: what Layer > Add picture as layer puts in. */
  mergedPng(): Promise<Uint8Array>;
}

/** Opens the zip and reads stack.xml; every layer's PNG is checked (packed size, declared pixels) before decoding. */
export async function openOra(bytes: Uint8Array): Promise<OraOpened> {
  let entries: ArchiveEntry[];
  try {
    entries = readZip(bytes);
  } catch (error) {
    if (error instanceof ArchiveError) throw new OraProblem(error.message);
    throw error;
  }
  if (entries.length > MAX_ENTRIES) throw new OraProblem(`It holds more than ${MAX_ENTRIES} parts, far more than a layered picture needs.`);
  const byPath = new Map(entries.filter(e => !e.folder).map(e => [e.parts.join('/'), e]));
  const read = async (path: string, max: number): Promise<Uint8Array> => {
    // Looked up the way the zip's own names were cleaned ("./data/a.png", "data/a:b.png", accents spelt two ways).
    const e = byPath.get(safeParts(path).join('/'));
    if (!e) throw new OraProblem(`A part it lists (${path.slice(0, 80)}) is missing from the file.`);
    if (e.size > max) throw new OraProblem(`A part (${path.slice(0, 80)}) unpacks to more than ${Math.round(max / 1024 / 1024)} MB, which is not opened.`);
    try {
      return await e.read();
    } catch (error) {
      if (error instanceof ArchiveError) throw new OraProblem(error.message);
      throw error;
    }
  };
  const mime = byPath.get('mimetype');
  if (mime && new TextDecoder().decode(await read('mimetype', 100)).trim() !== ORA_TYPE) throw new OraProblem('It says it is not an OpenRaster picture.');
  const { stack, notes } = readStack(new TextDecoder('utf-8').decode(await read('stack.xml', MAX_STACK_XML)));
  if (stack.width * stack.height > MAX_PICTURE_PIXELS || stack.width > MAX_SIDE || stack.height > MAX_SIDE) {
    throw new OraProblem(`It says it is ${stack.width.toLocaleString()} × ${stack.height.toLocaleString()} pixels, more than Photo Editor opens (${MAX_PICTURE_PIXELS / 1e6} million pixels, ${MAX_SIDE.toLocaleString()} on a side).`);
  }
  // A mask holds as much as a layer.
  const held = stack.layers.length + stack.layers.filter(l => l.mask).length;
  if (held * stack.width * stack.height > LAYER_BUDGET) {
    throw new OraProblem(`It has ${stack.layers.length} layers at ${stack.width.toLocaleString()} × ${stack.height.toLocaleString()}, more than this browser can hold safely.`);
  }
  const png = async (path: string, l: OraLayer): Promise<Uint8Array> => {
    const bytes = await read(path, MAX_LAYER_FILE);
    const size = imageSize(bytes);
    if (!size) throw new OraProblem(`The layer “${l.name}” is not a PNG picture.`);
    if (size.width * size.height > MAX_PICTURE_PIXELS || size.width > stack.width * 4 + 16384 || size.height > stack.height * 4 + 16384) {
      throw new OraProblem(`The layer “${l.name}” says it is ${size.width.toLocaleString()} × ${size.height.toLocaleString()} pixels, far more than the picture; it was not opened.`);
    }
    return bytes;
  };
  const whole: OraLayer = { name: 'mergedimage.png', src: 'mergedimage.png', x: 0, y: 0, opacity: 1, visible: true, locked: false, mode: 'normal' };
  return { stack, notes, layerPng: l => png(l.src, l), partPng: png, mergedPng: () => png(whole.src, whole) };
}
