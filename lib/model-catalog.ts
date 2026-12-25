export const MODEL_GROUPS = [
  { name: 'XKIRO', models: [{ code: 'QM', name: 'Qwen3.8 Max' }] },
  { name: 'OPENAI', models: [
    { code: 'GS', name: 'GPT 6.1 Sol' },
    { code: 'GA', name: 'GPT 6.3 Astra' },
  ] },
  { name: 'GEMINI', models: [{ code: 'FB', name: 'Gemini 3.1 Flash Lite' }] },
  { name: 'CLOUDFLARE', models: [
    { code: 'GM', name: 'Gemma 4 26B A4B' },
    { code: 'QW', name: 'Qwen 3.8 27B' },
  ] },
] as const;

export type ModelCode = (typeof MODEL_GROUPS)[number]['models'][number]['code'];

export const MODEL_CATALOG = MODEL_GROUPS.flatMap((group) => group.models);

export function isModelCode(value: string | null): value is ModelCode {
  return MODEL_CATALOG.some((model) => model.code === value);
}
