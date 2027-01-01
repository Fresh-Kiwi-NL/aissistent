import { config } from './config.ts';
import type { RunSource } from './types.ts';
import { recordUsage } from './usage.ts';
import { withVersions } from './versions.ts';
import { saveUpload } from './workspace.ts';

const [provider, model] = [config.imageModel.slice(0, config.imageModel.indexOf(':')), config.imageModel.slice(config.imageModel.indexOf(':') + 1)];
const env = process.env;
/** OpenAI and OpenRouter take almost the same request, at another address. */
const target = provider === 'openai' && env.OPENAI_API_KEY
  ? { url: `${env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/images/generations`, key: env.OPENAI_API_KEY }
  : provider === 'openrouter' && env.OPENROUTER_API_KEY
    ? { url: `${env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/images`, key: env.OPENROUTER_API_KEY }
    : undefined;
export const canMakeImages = !!target;
if (config.imageModel && !target) console.error('IMAGE_MODEL must be "openai:model" or "openrouter:model", and that provider needs a key.');

const SIZES = { square: '1024x1024', portrait: '1024x1536', landscape: '1536x1024' };

export async function makeImage(prompt: string, shape: keyof typeof SIZES | undefined, name: string, signal: AbortSignal, source: RunSource) {
  const response = await fetch(target!.url, {
    method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]),
    headers: { authorization: `Bearer ${target!.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt, size: SIZES[shape ?? 'square'] }),
  });
  const result = await response.json().catch(() => null) as { data?: { b64_json?: string; media_type?: string }[]; error?: { message?: string }; usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number; cost?: number } } | null;
  const image = result?.data?.[0];
  if (!response.ok || !image?.b64_json) throw new Error(`The image was not made: ${result?.error?.message ?? `status ${response.status}`}`);
  const { usage } = result!;
  recordUsage({ model: config.imageModel, source }, { pictures: 1, input: usage?.input_tokens ?? usage?.prompt_tokens ?? 0, output: usage?.output_tokens ?? usage?.completion_tokens ?? 0, cost: usage?.cost ?? 0 });
  const extension = image.media_type === 'image/jpeg' ? 'jpg' : image.media_type === 'image/webp' ? 'webp' : 'png';
  const content = Buffer.from(image.b64_json, 'base64');
  return withVersions(() => saveUpload(`${name}.${extension}`, content, 'images'));
}
