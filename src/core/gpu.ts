// The graphics chip, as WebGPU describes it: asked once per page. Only its name and features are kept, never the
// adapter itself (an adapter is spent once a device is made from it, and after a "device lost" a fresh one is needed).
// A driver reset that changes the features is caught at the next page load.

export interface GpuFacts {
  /** Vendor, architecture and description, as the browser gives them ('' when it gives none). */
  chip: string;
  features: ReadonlySet<string>;
}

let asked: Promise<GpuFacts | null> | null = null;

/** The chip's name and features; null when the browser has no WebGPU or no chip answered. */
export function gpuFacts(): Promise<GpuFacts | null> {
  asked ??= (async () => {
    try {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Iterable<string>; info?: Record<string, string> } | null> } }).gpu;
      const adapter = gpu ? await gpu.requestAdapter() : null;
      if (!adapter) return null;
      const info = adapter.info ?? {};
      return { chip: [info.vendor, info.architecture, info.description].filter(Boolean).join(' '), features: new Set(adapter.features) };
    } catch {
      return null;
    }
  })();
  return asked;
}

/** Whether the chip does half-precision maths (newer chips): they take the smaller, quicker model builds. */
export async function hasHalfPrecision(): Promise<boolean> {
  return (await gpuFacts())?.features.has('shader-f16') ?? false;
}
