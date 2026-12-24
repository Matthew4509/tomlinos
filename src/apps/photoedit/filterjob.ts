// The sums of Photo Editor's filter windows, as one job a worker can run (filterworker.ts): which filter, its settings
// and the pixels, nothing of the page. The window (filter-ui.ts) reads and writes the layer's pixels; only this part,
// which can take seconds on a big photo, runs in the worker, so the desktop stays usable and Cancel can stop it.
import {
  addNoise, emboss, findEdges, gaussianBlur, highPass, median, motionBlur, pixelate, unsharpMask, vignette,
} from './filters.ts';
import type { Pixels } from './pixels.ts';

export type FilterKind = 'gaussian' | 'unsharp' | 'highpass' | 'motion' | 'median' | 'noise' | 'pixelate' | 'emboss' | 'edges' | 'vignette';
export type FilterValues = Record<string, number>;

/** One filter run: the pixels go to the worker and come back changed (handed over, not copied). */
export interface FilterJob {
  kind: FilterKind;
  /** The window's settings; Add noise also carries `seed`, its pattern for the window. */
  values: FilterValues;
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Runs one filter over `p`, in place. */
export function runFilter(kind: FilterKind, p: Pixels, v: FilterValues): void {
  switch (kind) {
    case 'gaussian': return gaussianBlur(p, v.radius);
    case 'unsharp': return unsharpMask(p, v.radius, v.amount / 100, v.threshold);
    case 'highpass': return highPass(p, v.radius);
    case 'motion': return motionBlur(p, v.length, v.angle);
    case 'median': return median(p, v.radius);
    case 'noise': return addNoise(p, v.amount, !!v.mono, v.seed);
    case 'pixelate': return pixelate(p, v.size);
    case 'emboss': return emboss(p, v.angle, v.depth, !!v.colour);
    case 'edges': return findEdges(p, v.strength, !!v.invert);
    case 'vignette': return vignette(p, v.amount, v.size, v.softness);
  }
}

/** The job's pixels, filtered; or what went wrong, in words. */
export function answer(job: FilterJob): { ok: true; value: Uint8ClampedArray } | { ok: false; error: string } {
  try {
    runFilter(job.kind, { data: job.data, width: job.width, height: job.height }, job.values);
    return { ok: true, value: job.data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The filter could not be run.' };
  }
}
