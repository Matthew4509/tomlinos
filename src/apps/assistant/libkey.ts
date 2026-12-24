// Which kind of model a config describes, as a key: the architecture, the compression and the sizes the MLC team's
// WebGPU program for it is compiled for. Two models with the same key run on the same program. One rule, used both
// when the table of programs is written (tools/model-libs.mjs) and when a model found on Hugging Face is paired with
// one (hfsearch.ts).

type Config = { model_type?: unknown; quantization?: unknown; model_config?: Record<string, unknown> };

/**
 * Each size, by the names the families use for it: most use the Hugging Face names (hidden_size...), phi-msft its own
 * (n_embd...). Gemma 3 keeps its sizes in text_config, read when the config's own level does not have them.
 */
const SIZES: Array<{ names: string[]; needed: boolean }> = [
  { names: ['hidden_size', 'n_embd'], needed: true },
  { names: ['intermediate_size', 'n_inner'], needed: true },
  { names: ['num_hidden_layers', 'n_layer'], needed: true },
  { names: ['num_attention_heads', 'n_head'], needed: true },
  // Not every family has these (gpt_neox has no separate key-value heads): left empty in its key, as it has none.
  { names: ['num_key_value_heads', 'n_head_kv'], needed: false },
  { names: ['head_dim'], needed: false },
  { names: ['vocab_size'], needed: true },
];

/**
 * The key, or null when the config does not give the sizes that tell one model from another (a blank there would
 * match a program of any size: any Gemma 3 was taken for the 1B one).
 */
export function libKey(config: Config): string | null {
  const top = config.model_config ?? {};
  const text = top.text_config && typeof top.text_config === 'object' ? (top.text_config as Record<string, unknown>) : {};
  const parts: string[] = [];
  for (const { names, needed } of SIZES) {
    const v = names.map(n => top[n] ?? text[n]).find(x => x !== undefined && x !== null && x !== '');
    if (v === undefined && needed) return null;
    parts.push(v === undefined ? '' : String(v));
  }
  if (typeof config.model_type !== 'string' || !config.model_type || typeof config.quantization !== 'string' || !config.quantization) return null;
  return [config.model_type, config.quantization, ...parts].join('|');
}
