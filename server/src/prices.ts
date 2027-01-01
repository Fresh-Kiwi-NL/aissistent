import { config } from './config.ts';
import { kv as own, primary } from './db.ts';
import { inSpace } from './space.ts';

/** The same list for everyone on this server. */
const kv = { get: (key: string) => inSpace(primary, () => own.get(key)), set: (key: string, value: string) => inSpace(primary, () => own.set(key, value)) };

/** Dollars per token for reading and writing, and for reading from and writing to the cache of the provider. */
type Prices = Record<string, [input: number, output: number, cached?: number, written?: number]>;
/** The same model has slightly different names in different places: a date at the end, or a dot for a dash. */
const plain = (model: string) => model.toLowerCase().split('/').at(-1)!.replace(/-?\d{8}$|-\d{4}-\d\d-\d\d$/, '').replace(/[._]/g, '-');

const DAY = 86_400_000;
let looking: Promise<void> | undefined;
/** The public price list of OpenRouter has the models of all large providers. Nothing about the user goes along. */
async function refresh() {
  try {
    const response = await fetch(config.pricesUrl, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const { data } = await response.json() as { data: { id: string; pricing?: { prompt?: string; completion?: string; input_cache_read?: string; input_cache_write?: string } }[] };
    const prices: Prices = {};
    for (const { id, pricing } of data) {
      const [input, output] = [Number(pricing?.prompt), Number(pricing?.completion)];
      // Variants such as "model:free" have a price of their own.
      if (!id.includes(':') && input >= 0 && output >= 0) prices[plain(id)] ??= [input, output, Number(pricing?.input_cache_read ?? input), Number(pricing?.input_cache_write ?? input)];
    }
    kv.set('prices', JSON.stringify({ at: Date.now(), prices }));
  } catch (error) {
    kv.set('prices', JSON.stringify({ ...known(), at: Date.now() - DAY + 3_600_000 })); // again in an hour
    console.error('The list of prices could not be loaded:', (error as Error).message);
  }
}
const known = () => JSON.parse(kv.get('prices') ?? '{"at":0,"prices":{}}') as { at: number; prices: Prices };

/** Waits only the first time. An older list is good enough while a new one is loaded. */
export async function loadPrices() {
  if (config.pricesUrl === 'off') return;
  const { at } = known();
  if (Date.now() - at < DAY) return;
  looking ??= refresh().finally(() => { looking = undefined; });
  if (!at) await looking;
}
/** What this costs, going by the public prices. Null when the price is not known. */
export function estimate(model: string, { input, output, cached = 0, written = 0 }: { input: number; output: number; cached?: number; written?: number }) {
  const price = config.pricesUrl === 'off' ? undefined : known().prices[plain(model.slice(model.indexOf(':') + 1))];
  if (!price) return null;
  const [read, write, fromCache = read, toCache = read] = price;
  return (input - cached - written) * read + cached * fromCache + written * toCache + output * write;
}
