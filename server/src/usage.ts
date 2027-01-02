import { accountOf, accountsDb, me, myRules } from './accounts.ts';
import { config } from './config.ts';
import { all, exec, kv, OWNER, primary } from './db.ts';
import { estimate, loadPrices } from './prices.ts';
import { inSpace } from './space.ts';
import type { RunSource, Usage } from './types.ts';

/** Kept apart from the conversations, so deleting one does not change what was used. */
export const day = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

export function recordUsage(run: { model: string; source: RunSource | 'memory' | 'live' | 'aloud' }, usage: Partial<Usage> & { pictures?: number; seconds?: number }) {
  const row = [day(), run.model, run.source, usage.input ?? 0, usage.output ?? 0, usage.cached ?? 0, usage.written ?? 0, usage.cost ?? 0, usage.pictures ?? 0, usage.seconds ?? 0];
  exec(`INSERT INTO usage (day, model, source, ${AMOUNTS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(day, model, source) DO UPDATE SET ${ADDED}`, ...row);
  // And for the organization, where it stays when this account is removed.
  const { org_id, payer } = me();
  accountsDb.exec(`INSERT INTO used (org_id, payer, day, model, source, ${AMOUNTS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET ${ADDED}`, org_id, payer, ...row);
}
const AMOUNTS = 'input, output, cached, written, cost, pictures, seconds';
const ADDED = AMOUNTS.split(', ').map((name) => `${name} = ${name} + excluded.${name}`).join(', ');
// What was used before there were accounts, or by an older version in between, belongs to whoever runs the server.
accountsDb.exec('BEGIN');
for (const { day: at, model, source, input, output, cached, written, cost, pictures, seconds } of inSpace(primary, () => all<Row>('SELECT * FROM usage'))) {
  accountsDb.exec(`INSERT OR REPLACE INTO used (org_id, payer, day, model, source, ${AMOUNTS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, accountOf(OWNER)!.org_id, OWNER, at, model, source, input, output, cached, written, cost, pictures, seconds);
}
accountsDb.exec('COMMIT');

/**
 * What tasks, check-ins, helpers and remembering may use in a day, because nobody is watching then. In dollars for models whose price
 * is known, and in tokens for the others, such as one on your own computer. 0 means no limit.
 */
export const backgroundBudget = () => Number(kv.get('backgroundBudget') ?? 5);
export const backgroundLimit = () => Number(kv.get('backgroundLimit') ?? 5_000_000);
type Row = { day: string; model: string; source: string; input: number; output: number; cached: number; written: number; cost: number; pictures: number; seconds: number };
/** For the limit, a picture without a known price counts as this many dollars. That is on the high side for most models. */
const PICTURE = 0.1;
/** The same for a minute of live talking or reading aloud. */
const MINUTE = 0.1;
/** Sound costs more than text, and the list only has the prices of text. */
const priceOf = (row: Row) => (row.source === 'live' || row.source === 'aloud' ? null : estimate(row.model, row));
function backgroundToday() {
  let spent = 0, tokens = 0;
  for (const row of all<Row>(`SELECT * FROM usage WHERE day = ? AND source NOT IN ('user', 'live')`, day())) {
    const cost = row.cost || (priceOf(row) ?? (row.pictures ? row.pictures * PICTURE : row.seconds ? row.seconds / 60 * MINUTE : null));
    if (cost === null) tokens += row.input + row.output; else spent += cost;
  }
  return { spent, tokens };
}
const reached = (used: number, limit: number) => limit > 0 && used >= limit;
export function overBackgroundLimit(source: RunSource) {
  if (source === 'user') return false;
  void loadPrices();
  const { spent, tokens } = backgroundToday();
  return reached(spent, backgroundBudget()) || reached(tokens, backgroundLimit());
}

const MONTH_IS_USED = 'You used your amount for this month. Ask who manages your organization for more, or go on next month.';
const ALL_IS_USED = 'Your organization used its amount for this month. Ask who manages your organization, or go on next month.';
/** What an organization used since a day, in dollars, or one person in it. A model without a known price counts for nothing. */
export function usedSince(from: string, orgId: string, payer = '') {
  const total = { tokens: 0, cost: 0, /** Tokens of models without a known price. */ unpriced: 0 };
  for (const row of accountsDb.all<Row>(`SELECT * FROM used WHERE org_id = ? AND day >= ? AND (? = '' OR payer = ?)`, orgId, from, payer, payer)) {
    const known = row.cost || priceOf(row);
    total.tokens += row.input + row.output;
    total.cost += known ?? row.pictures * PICTURE + row.seconds / 60 * MINUTE;
    if (known === null) total.unpriced += row.input + row.output;
  }
  return total;
}
export const monthStart = () => `${day().slice(0, 7)}-01`;
/** Why nothing new can start this month: the amount of this person is used, or that of the whole organization. Empty when it can. */
export function monthlyStop() {
  const { monthly, cap } = myRules(), { org_id, payer } = me();
  if (monthly || cap) void loadPrices();
  if (monthly && usedSince(monthStart(), org_id, payer).cost >= monthly) return MONTH_IS_USED;
  return cap && usedSince(monthStart(), org_id).cost >= cap ? ALL_IS_USED : '';
}

/** "priced" says whether the limit in dollars is the one that counts for this model. */
export function usageReport(days: number, model: string) {
  const { spent, tokens } = backgroundToday();
  return {
    backgroundLimit: backgroundLimit(), backgroundToday: tokens, backgroundBudget: backgroundBudget(), backgroundSpent: spent, priced: estimate(model, { input: 1, output: 1 }) !== null,
    days: all<Row>('SELECT * FROM usage WHERE day >= ? ORDER BY day DESC, input + output DESC', day(new Date(Date.now() - (days - 1) * 86_400_000)))
      .map((row) => ({ ...row, estimate: row.cost ? null : priceOf(row) })),
  };
}
