// Colours for the Images tools, as small models write them: a plain name ("red", "sky blue", "light grey"), any of the
// browser's own colour names ("cornflowerblue"), or hex ("#87ceeb", "#fc0"). Read into hex for Photo Editor; and the
// other way, a colour in a picture named in the plain words a model knows ("sky blue 45%"), so image_info can say what
// is there without the model seeing the picture.

/** The plain names, read first (so "brown" is a house-roof brown, not the browser's reddish one) and used to name colours. */
export const PLAIN_COLOURS: ReadonlyArray<readonly [string, string]> = [
  ['black', '#000000'], ['white', '#ffffff'], ['grey', '#808080'], ['light grey', '#d3d3d3'], ['dark grey', '#404040'],
  ['red', '#e01010'], ['dark red', '#8b0000'], ['pink', '#ffc0cb'], ['hot pink', '#ff69b4'], ['maroon', '#800000'],
  ['orange', '#ff8c00'], ['yellow', '#ffe000'], ['gold', '#ffd700'], ['light yellow', '#ffffe0'], ['cream', '#fffdd0'],
  ['green', '#2e9e2e'], ['light green', '#90ee90'], ['lime', '#00ff00'], ['dark green', '#006400'], ['olive', '#808000'],
  ['blue', '#1e50dc'], ['light blue', '#add8e6'], ['sky blue', '#87ceeb'], ['dark blue', '#00008b'], ['navy', '#000080'],
  ['teal', '#008080'], ['cyan', '#00ffff'], ['turquoise', '#40e0d0'], ['purple', '#800080'], ['violet', '#ee82ee'],
  ['magenta', '#ff00ff'], ['lavender', '#e6e6fa'], ['brown', '#8b4513'], ['light brown', '#c08040'], ['dark brown', '#5c3317'],
  ['tan', '#d2b48c'], ['beige', '#f5f5dc'], ['silver', '#c0c0c0'],
];

/** The browser's own colour names (CSS), for any a model knows beyond the plain ones. */
const CSS = 'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff bisque ffe4c4 blanchedalmond ffebcd blueviolet 8a2be2 burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c darkcyan 008b8b darkgoldenrod b8860b darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff goldenrod daa520 greenyellow adff2f honeydew f0fff0 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightsteelblue b0c4de limegreen 32cd32 linen faf0e6 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead oldlace fdf5e6 olivedrab 6b8e23 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f plum dda0dd powderblue b0e0e6 rebeccapurple 663399 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d skyblue 87ceeb slateblue 6a5acd slategray 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 thistle d8bfd8 tomato ff6347 wheat f5deb3 whitesmoke f5f5f5 yellowgreen 9acd32';

/** Every name, squashed (no spaces, "gray" read as "grey"), to its hex. */
const NAMES = (() => {
  const m = new Map<string, string>();
  const parts = CSS.split(' ');
  for (let i = 0; i < parts.length; i += 2) m.set(squash(parts[i]), `#${parts[i + 1]}`);
  for (const [name, hex] of PLAIN_COLOURS) m.set(squash(name), hex);
  return m;
})();

function squash(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '').replace(/gray/g, 'grey');
}

/** Words that mean "no colour". */
const NONE = new Set(['none', 'no', 'transparent', 'clear', 'seethrough', 'nothing', 'off']);

/**
 * A colour as hex (#rrggbb), 'none' for no colour, or null when the words are not a colour. Takes a plain or browser
 * name in any case and spacing, and #rgb or #rrggbb hex (with or without the #).
 */
export function readColour(words: string): string | 'none' | null {
  const w = words.trim().replace(/^["']|["']$/g, '');
  if (!w) return null;
  const key = squash(w);
  if (NONE.has(key)) return 'none';
  const named = NAMES.get(key);
  if (named) return named;
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(w);
  if (hex && (w.startsWith('#') || /[0-9]/.test(hex[1]))) {
    const h = hex[1].toLowerCase();
    return `#${h.length === 3 ? [...h].map(c => c + c).join('') : h}`;
  }
  return null;
}

const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** The plain name nearest a colour (by a distance weighted as the eye sees, roughly). */
export function colourName(hex: string): string {
  const [r, g, b] = rgbOf(hex);
  let best = PLAIN_COLOURS[0][0];
  let far = Infinity;
  for (const [name, h] of PLAIN_COLOURS) {
    const [r2, g2, b2] = rgbOf(h);
    const mr = (r + r2) / 2;
    const d = (2 + mr / 256) * (r - r2) ** 2 + 4 * (g - g2) ** 2 + (2 + (255 - mr) / 256) * (b - b2) ** 2;
    if (d < far) {
      far = d;
      best = name;
    }
  }
  return best;
}

/** A colour for the words of a card or a result: its plain name, with the hex when it is not that name's own. */
export function colourWords(hex: string): string {
  const name = colourName(hex);
  return NAMES.get(squash(name)) === hex ? name : `${name} (${hex})`;
}

/**
 * A picture's main colours, named: shares of the same plain name added together, the biggest first, those under 2%
 * left out. `colours` are the picture's own (from its surface), each with its share from 0 to 1.
 */
export function namedColours(colours: ReadonlyArray<{ hex: string | null; share: number }>, most = 6): Array<{ name: string; share: number }> {
  const by = new Map<string, number>();
  for (const c of colours) {
    const name = c.hex === null ? 'see-through' : colourName(c.hex);
    by.set(name, (by.get(name) ?? 0) + c.share);
  }
  return [...by].map(([name, share]) => ({ name, share })).filter(c => c.share >= 0.02).sort((a, b) => b.share - a.share).slice(0, most);
}

/** The side of the small copy of a picture its colours are counted in (image_info: about 4,000 pixels, quick on any photo). */
export const COUNT_SIDE = 64;

/**
 * A picture's main colours from its pixels (RGBA, usually a small copy of it): alike colours counted together, each
 * with its share from 0 to 1, the biggest first; see-through pixels counted as null.
 */
export function countColours(data: Uint8ClampedArray, most = Infinity): Array<{ hex: string | null; share: number }> {
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  let clear = 0;
  const total = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) {
      clear++;
      continue;
    }
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    const bin = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bin.n++;
    bin.r += data[i];
    bin.g += data[i + 1];
    bin.b += data[i + 2];
    bins.set(key, bin);
  }
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
  const out: Array<{ hex: string | null; share: number }> = [...bins.values()].map(b => ({ hex: `#${hex(b.r / b.n)}${hex(b.g / b.n)}${hex(b.b / b.n)}`, share: b.n / total }));
  if (clear) out.push({ hex: null, share: clear / total });
  return out.sort((a, b) => b.share - a.share).slice(0, most);
}
