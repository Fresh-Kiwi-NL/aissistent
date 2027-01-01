import { config } from '../config.ts';
import { can, myRules } from '../accounts.ts';
import { kv, primary } from '../db.ts';
import { inSpace } from '../space.ts';
import type { ModelInfo, ModelLimits, Provider } from '../types.ts';
import { anthropicProvider } from './anthropic.ts';
import { compatibleProvider } from './compatible.ts';
import { openaiProvider } from './openai.ts';
import { markTiers } from './tiers.ts';

const env = process.env;
export const providers = new Map<string, Provider>();
const register = (p: Provider) => providers.set(p.id, p);

if (env.ANTHROPIC_API_KEY) register(anthropicProvider(env.ANTHROPIC_API_KEY));
if (env.OPENAI_API_KEY) register(openaiProvider(env.OPENAI_API_KEY));
if (env.OPENROUTER_API_KEY) {
  register(compatibleProvider({
    id: 'openrouter', label: 'OpenRouter', baseURL: env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
    apiKey: env.OPENROUTER_API_KEY, pdf: true, openRouter: true,
  }));
}
if (env.CUSTOM_BASE_URL) {
  register(compatibleProvider({
    id: 'custom', label: env.CUSTOM_NAME || 'Custom', baseURL: env.CUSTOM_BASE_URL, apiKey: env.CUSTOM_API_KEY ?? '',
    context: Number(env.CUSTOM_CONTEXT) || undefined,
  }));
}

/** Models are written as "provider:model", for example "openrouter:some-lab/some-model". */
export function resolveModel(key: string): { provider: Provider; model: string } {
  const split = key.indexOf(':');
  const provider = providers.get(key.slice(0, split));
  const model = key.slice(split + 1);
  if (split < 1 || !provider || !model) {
    throw new Error(key ? `The model "${key}" is not available. Choose another one.` : 'Choose a model first.');
  }
  if (!mayUse(key)) throw new Error(`Your organization does not use the model "${key}". Choose another one.`);
  return { provider, model };
}
/** An organization can choose which models its people use. */
export const mayUse = (key: string) => { const { models } = myRules(); return !models.length || models.includes(key); };

/** The second model of the user, when they may still use it. */
export const backupModel = () => { const own = kv.get('backupModel'); return own && can('models') && mayUse(own) ? own : ''; };
/** The model itself, or the second model of the user when its provider is no longer set up. */
export function usable(key: string) {
  try { resolveModel(key); return key; } catch (e) {
    const backup = backupModel();
    if (backup) try { resolveModel(backup); return backup; } catch { /* that one is gone too */ }
    throw e;
  }
}

export function defaultModel(): string {
  const own = can('models') ? kv.get('defaultModel') : '';
  if (own && mayUse(own)) return own;
  const { defaultModel: theirs, models } = myRules();
  // Someone who was just invited can start right away with what whoever runs the server chose.
  return [theirs, config.defaultModel, inSpace(primary, () => kv.get('defaultModel')) ?? ''].find((m) => m && mayUse(m)) || models[0] || '';
}

const limits = () => JSON.parse(inSpace(primary, () => kv.get('modelLimits')) ?? '{}') as Record<string, ModelLimits>;
export const modelLimits = (key: string): ModelLimits => limits()[key] ?? {};

let cache: { at: number; result: { models: ModelInfo[]; errors: { provider: string; message: string }[] } } | undefined;
export async function listModels(refresh = false) {
  if (cache && !refresh && Date.now() - cache.at < 10 * 60_000) return cache.result;
  const models: ModelInfo[] = [];
  const errors: { provider: string; message: string }[] = [];
  await Promise.all([...providers.values()].map(async (p) => {
    try {
      for (const m of await p.listModels()) models.push({ ...m, id: `${p.id}:${m.id}`, provider: p.label });
    } catch (error) {
      errors.push({ provider: p.label, message: (error as Error).message });
    }
  }));
  const order = [...providers.values()].map((p) => p.label);
  models.sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
  markTiers(models);
  const result = { models, errors };
  // Kept, so the limits are known right after a restart and when a provider cannot be reached.
  if (models.length) inSpace(primary, () => kv.set('modelLimits', JSON.stringify({ ...limits(), ...Object.fromEntries(models.map((m) => [m.id, { context: m.context, maxOutput: m.maxOutput, images: m.images }])) })));
  if (!errors.length) cache = { at: Date.now(), result };
  return result;
}
