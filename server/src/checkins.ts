import { Cron } from 'croner';
import { can } from './accounts.ts';
import { config } from './config.ts';
import { get, kv } from './db.ts';
import { runCheckin } from './engine.ts';
import { activeGoals } from './goals.ts';
import { defaultModel } from './providers/index.ts';
import { perSpace } from './space.ts';

/** Check-ins cost model usage without the user asking for something, so they are off until switched on. */
const HOURS: Record<number, string> = { 1: '9', 2: '9,17', 4: '9,12,15,18' };
const state = perSpace(() => ({ job: undefined as Cron | undefined }));

export const checkinSettings = () => ({
  enabled: kv.get('checkins') === 'on',
  perDay: Number(kv.get('checkinsPerDay') ?? 2),
  preferences: kv.get('checkinPreferences') ?? '',
  nextAt: state().job?.nextRun()?.toISOString() ?? null,
  conversationId: kv.get('checkinConversation') ?? null,
});

export function saveCheckinSettings(input: Record<string, unknown>) {
  if (input.perDay !== undefined && !HOURS[Number(input.perDay)]) throw new Error('"perDay" must be 1, 2 or 4.');
  if (input.enabled === true && !defaultModel()) throw new Error('Choose a default model first.');
  if (input.perDay !== undefined) kv.set('checkinsPerDay', String(input.perDay));
  if (typeof input.enabled === 'boolean') kv.set('checkins', input.enabled ? 'on' : 'off');
  if (typeof input.preferences === 'string') kv.set('checkinPreferences', input.preferences.slice(0, 5000));
  startCheckins();
}

export async function runCheckinNow() {
  const { conversationId, preferences } = checkinSettings();
  const id = await runCheckin({ conversationId, preferences, since: kv.get('lastCheckin') ?? '' });
  kv.set('checkinConversation', id);
  return id;
}

export function stopCheckins() {
  state().job?.stop();
  state().job = undefined;
}

export function startCheckins() {
  stopCheckins();
  const { enabled, perDay } = checkinSettings();
  if (!enabled) return;
  state().job = new Cron(`0 ${HOURS[perDay]} * * *`, { timezone: config.timezone, catch: (e) => console.error('Check-in failed:', (e as Error).message) }, async () => {
    // A role can change at any time, so it is looked at when the moment is there. Without goals or anything the user said, there is nothing to look into and no reason to spend usage.
    if (!can('tasks')) return;
    const known = activeGoals().length || get(`SELECT 1 FROM runs WHERE source = 'user' LIMIT 1`);
    if (known) await runCheckinNow();
  });
}
