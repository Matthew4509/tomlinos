// "Your own OpenRouter key" in Settings › AI (server/api/openrouter.php): one key for hundreds of models from many makers.
// As with Claude, the key goes to the server once and never comes back (only its last four characters), and the server
// keeps the monthly limit and the cost log. The chat itself uses the same streamed answers as Claude (askClaude).
import { infoTip } from '../../shell/infotip.ts';
import { errorWords } from '../../shell/dialogs.ts';
import { h, on } from '../../core/dom.ts';
import type { ServiceApi } from '../../net/service.ts';
import type { DialogLayer } from '../../shell/dialogs.ts';
import { keyedProvider, type KeyedSection, type ModelPicker } from './keytile.ts';

export interface OpenRouterSettings {
  hasKey: boolean;
  hint: string;
  model: string;
  modelName: string;
  cap: number;
  spent: number;
  month: string;
  maxOutput: number;
}
export interface OpenRouterModel {
  id: string;
  name: string;
  /** US dollars per million tokens. */
  in: number;
  out: number;
  context: number;
}

const price = (m: OpenRouterModel): string => (m.in === 0 && m.out === 0 ? 'free' : `$${m.in} in, $${m.out} out per million tokens`);

/** The models whose name or id has every word typed. */
export function filterModels(models: OpenRouterModel[], words: string): OpenRouterModel[] {
  const want = words.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter(m => want.every(w => `${m.name} ${m.id}`.toLowerCase().includes(w)));
}

/**
 * The OpenRouter tile of Settings › AI: "Connect OpenRouter" and whether a key is set; it opens a pop-up with the key,
 * the model (found by typing), the monthly limit, Use OpenRouter and the cost log (keyedProvider in keytile.ts).
 */
export function openRouterSection(api: ServiceApi | null, dialogs: DialogLayer, signal: AbortSignal, onUse: (s: OpenRouterSettings) => void): KeyedSection<OpenRouterSettings> {
  return keyedProvider<OpenRouterSettings>(api, dialogs, signal, onUse, {
    kind: 'openrouter',
    name: 'OpenRouter',
    keyLabel: 'Key',
    keyName: 'OpenRouter key',
    prefix: 'sk-or-',
    about: ['One key for hundreds of AI models, some of them free. Answers are paid from your OpenRouter credit, and what you send goes to OpenRouter and the model\'s maker. ', infoTip('OpenRouter', 'Models from many makers: Claude, GPT, Gemini, Llama, Mistral and more.')],
    makeKey: 'Make a key at openrouter.ai > Keys; you can give it its own credit limit there too.',
    trying: 'Checking the key with OpenRouter...',
    picker: say => modelPicker(api, signal, say),
  });
}

/** The model found by typing: a search box over OpenRouter's list (read once, the first time the pop-up opens). */
function modelPicker(api: ServiceApi | null, signal: AbortSignal, say: (text: string) => void): ModelPicker<OpenRouterSettings> {
  let models: OpenRouterModel[] = [];
  let saved: OpenRouterSettings | null = null;
  const find = h('input', { type: 'search', class: 'field', 'aria-label': 'Find a model', placeholder: 'Find a model: claude, gpt, gemini, llama, free...' });
  const modelSelect = h('select', { class: 'field', 'aria-label': 'OpenRouter model' });
  const modelNote = h('p', { class: 'ai-cloud-hint' });

  /** The list under the search box, keeping the chosen model even when the words hide it. */
  function fillSelect(): void {
    const chosen = modelSelect.value || saved?.model || '';
    const shown = filterModels(models, find.value).slice(0, 300);
    const keep = models.find(m => m.id === chosen);
    if (keep && !shown.includes(keep)) shown.unshift(keep);
    modelSelect.replaceChildren(
      h('option', { value: '' }, shown.length ? `Choose a model (${filterModels(models, find.value).length} match)` : 'No model matches those words'),
      ...shown.map(m => h('option', { value: m.id, selected: m.id === chosen }, /\(free\)/i.test(m.name) ? m.name : `${m.name} (${price(m)})`)));
    paintModelNote();
  }
  function paintModelNote(): void {
    const m = models.find(x => x.id === modelSelect.value);
    modelNote.textContent = m ? `${m.id} · ${price(m)}${m.context ? ` · reads up to ${m.context.toLocaleString()} tokens` : ''}` : '';
  }

  /** The models are read once, the first time the pop-up opens. */
  async function loadModels(): Promise<void> {
    if (!api || models.length) return;
    say('Reading OpenRouter\'s list of models...');
    try {
      models = (await api.call<{ models: OpenRouterModel[] }>('models')).models;
      say('');
    } catch (error) {
      say(errorWords(error, 'The list of models could not be read.'));
    }
    fillSelect();
  }

  on(find, 'input', fillSelect, signal);
  // Enter in the search box only finds; it does not press Save.
  on(find, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') event.stopPropagation();
  }, signal);
  on(modelSelect, 'change', paintModelNote, signal);

  return {
    rows: [h('label', { class: 'ai-row' }, h('span', {}, 'Model'), find), h('div', { class: 'ai-row' }, modelSelect), modelNote],
    name: s => (s.model ? s.modelName : 'no model chosen yet'),
    paint: s => {
      saved = s;
    },
    open: () => {
      modelSelect.value = '';
      fillSelect();
      void loadModels();
    },
    // A model left unchosen in the list changes nothing.
    changed: s => !!modelSelect.value && modelSelect.value !== s.model,
    // Nothing chosen in the list (it could not be read, say) keeps the model saved before: "" would clear it.
    toSave: s => modelSelect.value || s?.model || '',
    missing: s => (s.model ? null : 'Choose a model first, then Use OpenRouter.'),
  };
}
