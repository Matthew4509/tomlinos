// "Good places to start" in Find AI models: a few well-known models by the kind of computer, so a person does not have
// to know names before searching. Only models the built-in engine has a program for (modellibs.ts), published by the
// MLC team on Hugging Face. The graphics memory shown comes from that program's own figure, never typed here. A
// computer whose graphics chip has no half-precision support (older ones) gets the q4f32 build; others get q4f16, which
// is smaller and quicker.
import { MODEL_LIBS } from './modellibs.ts';
import { BUILT_IN_MODELS } from './engine.ts';
import { HF } from './hfsearch.ts';

export interface SuggestedModel {
  /** The repository name without its compression part ("Llama-3.2-1B-Instruct"). */
  base: string;
  name: string;
  maker: string;
}

export interface SuggestedGroup {
  title: string;
  /** The kind of computer, in plain words. */
  spec: string;
  models: SuggestedModel[];
}

export const SUGGESTED: SuggestedGroup[] = [
  {
    title: 'Older or basic computers',
    spec: 'graphics built into the processor, 8 GB of memory',
    models: [
      { base: 'SmolLM2-360M-Instruct', name: 'SmolLM2 360M', maker: 'Hugging Face' },
      { base: 'Qwen3.5-0.8B', name: 'Qwen 3.5 0.8B', maker: 'Qwen team, Alibaba Cloud' },
      { base: 'Llama-3.2-1B-Instruct', name: 'Llama 3.2 1B', maker: 'Meta' },
    ],
  },
  {
    title: 'Everyday computers',
    spec: 'newer built-in graphics, 16 GB of memory',
    models: [
      { base: 'Qwen3.5-2B', name: 'Qwen 3.5 2B', maker: 'Qwen team, Alibaba Cloud' },
      { base: 'gemma-2-2b-it', name: 'Gemma 2 2B', maker: 'Google' },
      { base: 'Llama-3.2-3B-Instruct', name: 'Llama 3.2 3B', maker: 'Meta' },
    ],
  },
  {
    title: 'Computers with a graphics card',
    spec: 'a graphics card with 6 GB of its own memory or more',
    models: [
      { base: 'Qwen3.5-4B', name: 'Qwen 3.5 4B', maker: 'Qwen team, Alibaba Cloud' },
      { base: 'Phi-4-mini-instruct', name: 'Phi-4 mini', maker: 'Microsoft' },
      { base: 'Qwen3.5-9B', name: 'Qwen 3.5 9B', maker: 'Qwen team, Alibaba Cloud' },
      { base: 'Llama-3.1-8B-Instruct', name: 'Llama 3.1 8B', maker: 'Meta' },
    ],
  },
];

export interface SuggestedPick extends SuggestedModel {
  /** The Hugging Face repository to add ("mlc-ai/Llama-3.2-1B-Instruct-q4f32_1-MLC"). */
  repo: string;
  quant: string;
  /** Graphics memory the program needs, in MB (its own figure). */
  vram: number;
  /** Already one of the built-in models. */
  builtIn: boolean;
}

/**
 * The build of a suggested model for this computer: q4f16 when the graphics chip can use it, else q4f32 (which runs
 * everywhere). null when the engine has no program for either.
 */
export function pickBuild(m: SuggestedModel, halfPrecision: boolean): SuggestedPick | null {
  // A built-in model is shown as the build TOMLIN OS ships, whatever this computer could take.
  const builtIn = BUILT_IN_MODELS.find(b => b.id.startsWith(`${m.base}-`));
  const own = builtIn && MODEL_LIBS.find(l => l.base === builtIn.id);
  if (builtIn && own) return { ...m, repo: `mlc-ai/${builtIn.id}`, quant: own.quant, vram: own.vram, builtIn: true };
  for (const quant of halfPrecision ? ['q4f16_1', 'q4f32_1'] : ['q4f32_1']) {
    const id = `${m.base}-${quant}-MLC`;
    const lib = MODEL_LIBS.find(l => l.base === id);
    if (lib) return { ...m, repo: `mlc-ai/${id}`, quant, vram: lib.vram, builtIn: false };
  }
  return null;
}

/**
 * The group of "Good places to start" for this computer: a phone or tablet (or no WebGPU) gets the small ones; every
 * computer gets the group with Qwen 3.5 4B, the model chosen by default there (prefs.ts defaultDevice), as a slower
 * graphics chip still runs it.
 */
export function recommendedGroup(device: { phone: boolean; webgpu: boolean } | null): number {
  return !device || device.phone || !device.webgpu ? 0 : SUGGESTED.length - 1;
}

/** A bigger model for a Local runner (llama-server on a PC of the person's own), tested in TOMLIN OS. */
export interface RunnerPick {
  name: string;
  maker: string;
  /** The file tested, as it is named on Hugging Face. */
  file: string;
  /** Its size in GB. */
  gb: number;
  /** Mixture of experts: the parameters used for each word, in billions, and the whole model's. */
  active: number;
  total: number;
  /** Of the 8 test tasks (files, CAD Draft, Photo Editor, Write, Spreadsheet), on the first try. */
  firstTry: number;
  /** Of the 8, once the failed ones were run again (the same as firstTry when they were not). */
  passed: number;
  /** Writing speed on a 4-core processor alone, tokens a second. */
  write: number;
}

/**
 * Tested on 28 Dec 2026 with llama-server b12977 on a processor alone (Xeon E3-1240 v6, 32 GB at the time): each uses only 2-3
 * billion parameters a word, so it runs at a usable speed without a graphics card.
 */
export const RUNNER_PICKS: RunnerPick[] = [
  { name: 'Qwen4 35B-A3B', maker: 'Qwen team, Alibaba Cloud', file: 'Qwen4-35B-A3B-UD-Q2_K_XL', gb: 27.7, active: 3, total: 35, firstTry: 5, passed: 8, write: 5.5 },
  { name: 'Qwen3.6 35B-A3B', maker: 'Qwen team, Alibaba Cloud', file: 'Qwen3.6-35B-A3B-UD-Q3_K_XL', gb: 16.8, active: 3, total: 35, firstTry: 5, passed: 8, write: 4.4 },
  { name: 'LFM2.5 24B-A2B', maker: 'Liquid AI', file: 'LFM2.5-24B-A2B-Q4_K_M', gb: 14.5, active: 2, total: 24, firstTry: 4, passed: 4, write: 6.9 },
];

/** Hugging Face's search for a runner pick's GGUF files (several people upload each; the person picks one). */
export const runnerSearch = (p: RunnerPick): string =>
  `${HF}/models?search=${encodeURIComponent(p.file.replace(/-(UD-)?Q\d.*$/, '') + ' GGUF')}`;
