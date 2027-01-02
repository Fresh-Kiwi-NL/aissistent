import { config } from '../config.ts';
import { kv } from '../db.ts';

/** GPT-Live has its own protocol. Everyone else speaks OpenAI's Realtime protocol, with small differences. */
export type LiveTarget = { protocol: 'gpt-live' | 'realtime'; flavor: 'openai' | 'openrouter' | 'xai' | 'other'; label: string; url: string; key: string; model: string };

const LIVE_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'beacon', 'bossa', 'cinder', 'coral', 'delta', 'echo', 'gleam', 'meridian', 'quartz', 'ripple', 'sage', 'shida', 'shimmer', 'stone', 'tempo', 'verse', 'vesper', 'willow'];
export const REALTIME_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];

function findTarget(): LiveTarget | null {
  const env = process.env;
  if (config.liveModel === 'off') return null;
  const socket = (url: string) => url.replace(/^http/, 'ws').replace(/\/$/, '');
  if (config.liveUrl) {
    if (!config.liveModel) { console.error('LIVE_BASE_URL needs LIVE_MODEL as well. Live talking is off.'); return null; }
    const url = socket(config.liveUrl);
    if (!URL.canParse(url) || !url.startsWith('ws')) { console.error('LIVE_BASE_URL is not a valid address. Live talking is off.'); return null; }
    const host = new URL(url).hostname;
    const flavor = /(^|\.)openai\.com$/.test(host) ? 'openai' : /(^|\.)openrouter\.ai$/.test(host) ? 'openrouter' : /(^|\.)(x\.ai|grok\.com)$/.test(host) ? 'xai' : 'other';
    return { protocol: config.liveModel.startsWith('gpt-live') ? 'gpt-live' : 'realtime', flavor, label: host, url, key: config.liveKey, model: config.liveModel };
  }
  if (env.OPENAI_API_KEY) {
    const model = config.liveModel || 'gpt-live-1.2';
    const live = model.startsWith('gpt-live');
    const base = socket(env.OPENAI_BASE_URL || 'https://api.openai.com/v1');
    return { protocol: live ? 'gpt-live' : 'realtime', flavor: 'openai', label: 'OpenAI', url: `${base}/${live ? 'live/sessions' : 'realtime'}`, key: env.OPENAI_API_KEY, model };
  }
  if (env.OPENROUTER_API_KEY) {
    return { protocol: 'realtime', flavor: 'openrouter', label: 'OpenRouter', url: 'wss://openrouter.ai/api/alpha/realtime', key: env.OPENROUTER_API_KEY, model: config.liveModel || 'openai/gpt-realtime-2.1' };
  }
  return null;
}
export const liveTarget = findTarget();

const voices = !liveTarget ? [] : liveTarget.protocol === 'gpt-live' ? LIVE_VOICES : /^(openai\/)?gpt-realtime/.test(liveTarget.model) ? REALTIME_VOICES : [];
/** The choice of the user, then the one from .env. Without either the service uses its own standard voice. */
export const liveVoice = () => {
  const chosen = kv.get('liveVoice') ?? '';
  return voices.includes(chosen) ? chosen : config.liveVoice || voices[0] || '';
};
export function saveLiveVoice(voice: string) {
  if (!voices.includes(voice)) throw new Error('That voice is not available.');
  kv.set('liveVoice', voice);
}
export const liveSettings = () => liveTarget && { provider: liveTarget.label, model: liveTarget.model, voice: liveVoice(), voices };
