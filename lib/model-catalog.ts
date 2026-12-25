export type ModelCode = 'QM' | 'GS' | 'GA' | 'FB' | 'GM' | 'QW';

export type ModelEntry = { code: ModelCode; name: string };
export type ModelGroup = { name: string; models: ModelEntry[] };

export const MODEL_GROUPS: ModelGroup[] = [
  { name: 'XKIRO', models: [{ code: 'QM', name: 'Qwen3.8 Max' }] },
  { name: 'OPENAI', models: [
    { code: 'GS', name: 'GPT 6.1 Sol' },
    { code: 'GA', name: 'GPT 6.3 Astra' },
  ] },
  { name: 'GEMINI', models: [{ code: 'FB', name: 'Gemini 3.1 Flash Lite' }] },
  { name: 'JARVAS BRAIN', models: [{ code: 'GM', name: 'Gemma 4 26B A4B' }] },
  { name: 'CLOUDFLARE', models: [{ code: 'QW', name: 'Qwen 3.8 27B' }] },
];

// Gemma is reserved for TRACE JARVAS and must never be selectable as an analysis model.
export const MODEL_CATALOG: ModelEntry[] = MODEL_GROUPS.flatMap((group) => group.models).filter((model) => model.code !== 'GM');

export function isModelCode(value: string | null): value is ModelCode {
  return MODEL_CATALOG.some((model) => model.code === value);
}
