// The picture view_image sends: what shows in Photo Editor (flattened) or Pictures, made small in the browser before it
// goes anywhere, so a 50-megapixel photo never travels and the runner never unpacks a giant. PNG first (sharp lines and
// words stay sharp); a picture whose PNG is too big goes as JPEG on white, then smaller, until it fits. The server checks
// it all again (server/lib/aipicture.php: PNG or JPEG only, 1 MB and 2048 pixels a side at most).

/** The longest side sent. */
export const PICTURE_SIDE = 1024;
/** The most bytes sent (the server takes up to 1,000,000). */
export const PICTURE_BYTES = 900_000;

export interface Picture {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
  width: number;
  height: number;
}

/** A size made to fit `max` on its longest side, its shape kept (never made bigger). */
export function fitSide(width: number, height: number, max = PICTURE_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The bytes base64 letters stand for. */
export function base64Bytes(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

/** The drawing calls canvasPicture makes. */
export interface PictureContext {
  fillStyle: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: 'low' | 'medium' | 'high';
  fillRect(x: number, y: number, w: number, h: number): void;
  drawImage(source: CanvasImageSource, x: number, y: number, w: number, h: number): void;
}

/** What canvasPicture draws on and reads back (a stand-in in Node tests). */
export interface PictureCanvas {
  width: number;
  height: number;
  getContext(kind: '2d'): PictureContext | null;
  toDataURL(type?: string, quality?: number): string;
}

const browserCanvas = (): PictureCanvas => document.createElement('canvas') as unknown as PictureCanvas;

/**
 * The source (a canvas or a showing <img>, width × height pixels) as a small picture: PNG when it fits PICTURE_BYTES,
 * else JPEG on white at 0.85, then 0.7, then at half the size, and so on. Null when the browser will not read it back.
 */
export function canvasPicture(source: CanvasImageSource, width: number, height: number, make: () => PictureCanvas = browserCanvas): Picture | null {
  if (!(width > 0 && height > 0)) return null;
  let side = PICTURE_SIDE;
  for (let tries = 0; tries < 6; tries++, side = Math.round(side / 2)) {
    const size = fitSide(width, height, side);
    const draw = (white: boolean) => {
      const c = make();
      c.width = size.width;
      c.height = size.height;
      const x = c.getContext('2d');
      if (!x) return null;
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'high';
      if (white) {
        // JPEG has no see-through: what is see-through shows as white, as on the page.
        x.fillStyle = '#ffffff';
        x.fillRect(0, 0, size.width, size.height);
      }
      x.drawImage(source, 0, 0, size.width, size.height);
      return c;
    };
    const read = (c: PictureCanvas | null, type: Picture['mime'], quality?: number): Picture | null => {
      if (!c) return null;
      let url: string;
      try {
        url = c.toDataURL(type, quality);
      } catch {
        return null; // A picture the browser will not let be read back.
      }
      const at = url.indexOf(';base64,');
      if (!url.startsWith(`data:${type};`) || at < 0) return null;
      const base64 = url.slice(at + 8);
      return base64Bytes(base64) <= PICTURE_BYTES ? { mime: type, base64, ...size } : null;
    };
    const png = read(draw(false), 'image/png');
    if (png) return png;
    const flat = draw(true);
    for (const q of [0.85, 0.7]) {
      const jpeg = read(flat, 'image/jpeg', q);
      if (jpeg) return jpeg;
    }
  }
  return null;
}
