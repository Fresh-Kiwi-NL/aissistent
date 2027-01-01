import { randomUUID } from 'node:crypto';
import ICAL from 'ical.js';
import { config } from './config.ts';
import { kv } from './db.ts';
import { perSpace } from './space.ts';
import { outward } from './web.ts';

/** Calendars that the user shares by a private link. They can only be read. */
type Calendar = { id: string; name: string; url: string };
const saved = () => JSON.parse(kv.get('calendars') ?? '[]') as Calendar[];
const MAX = 20 * 1024 * 1024;
const cache = perSpace(() => new Map<string, { at: number; text: string }>());

async function load({ url }: Pick<Calendar, 'url'>, signal?: AbortSignal) {
  const known = cache().get(url);
  if (known && Date.now() - known.at < 5 * 60_000) return known.text;
  let response: Response;
  try {
    response = await outward()(url, { signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]) });
  } catch { signal?.throwIfAborted(); throw new Error('I cannot reach this calendar. Check the link for typing mistakes.'); }
  if (!response.ok) throw new Error('This calendar link does not work any more. Copy it again from your calendar.');
  const text = await response.text();
  if (!/BEGIN:VCALENDAR/.test(text.slice(0, 2000)) || text.length > MAX) throw new Error('There is no calendar behind this link. Look for the link that ends in .ics.');
  cache().set(url, { at: Date.now(), text });
  return text;
}

export const listCalendars = () => saved().map(({ id, name }) => ({ id, name }));
export const hasCalendars = () => saved().length > 0;
export async function addCalendar(name: string, address: string) {
  const url = address.trim().replace(/^webcals?:/i, 'https:');
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new Error('The address must start with https:// or http://.');
  eventsIn(await load({ url }), new Date(), new Date()); // so a mistake shows now and not when it is needed
  const calendar = { id: randomUUID(), name, url };
  kv.set('calendars', JSON.stringify([...saved(), calendar]));
  return { id: calendar.id, name };
}
export function removeCalendar(id: string) {
  const left = saved().filter((c) => c.id !== id);
  if (left.length === saved().length) return false;
  kv.set('calendars', JSON.stringify(left));
  return true;
}

type Entry = { title: string; start: string; end: string; allDay?: true; place?: string; notes?: string; sort: number };
const local = (date: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: config.timezone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
/** The moment that a clock in this zone shows a time, for calendars that name a zone without describing it. */
function inZone(time: ICAL.Time, zone: string) {
  const asUtc = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  const shift = (at: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at).map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at; };
  return new Date(asUtc - shift(asUtc - shift(asUtc)));
}

/** Everything between two moments, with repeating events written out. */
export function eventsIn(text: string, from: Date, to: Date): Entry[] {
  const calendar = new ICAL.Component(ICAL.parse(text) as string);
  const zones = new Map(calendar.getAllSubcomponents('vtimezone').map((z) => [String(z.getFirstPropertyValue('tzid')), new ICAL.Timezone(z)]));
  const parts = calendar.getAllSubcomponents('vevent');
  const found: Entry[] = [];
  /** The real moment of a time that was written down in this zone. */
  const real = (t: ICAL.Time, tzid: string) => {
    if (t.isDate) return inZone(t, config.timezone);
    if (t.zone === ICAL.Timezone.utcTimezone) return t.toJSDate();
    const zone = zones.get(tzid);
    if (zone) { const own = t.clone(); own.zone = zone; return new Date(own.toUnixTime() * 1000); }
    return inZone(t, Intl.supportedValuesOf('timeZone').includes(tzid) ? tzid : config.timezone);
  };
  const zoneOf = (part: ICAL.Component, name: string) => part.getFirstProperty(name)?.getFirstParameter('tzid') ?? '';
  const add = (event: ICAL.Event, start: ICAL.Time, end: ICAL.Time) => {
    const zone = zoneOf(event.component, 'dtstart');
    const [a, b] = [real(start, zone), real(end, zone)];
    if (a >= to || (b <= from && !(a >= from && +a === +b))) return;
    const notes = event.description?.trim();
    found.push({
      title: event.summary || '(no title)', start: start.isDate ? local(a).slice(0, 14) : local(a), end: start.isDate ? local(new Date(+b - 1)).slice(0, 14) : local(b), ...(start.isDate ? { allDay: true as const } : {}),
      ...(event.location ? { place: event.location } : {}), ...(notes ? { notes: notes.slice(0, 500) } : {}), sort: +a,
    });
  };
  const changed = Map.groupBy(parts.filter((p) => p.hasProperty('recurrence-id')), (p) => String(p.getFirstPropertyValue('uid')));
  const cancelled = (event: ICAL.Event) => event.component.getFirstPropertyValue('status') === 'CANCELLED';
  // A changed time of something that repeats stands on its own, because it can have moved to any other day.
  for (const part of [...changed.values()].flat()) {
    const event = new ICAL.Event(part);
    if (!cancelled(event) && event.startDate) add(event, event.startDate, event.endDate);
  }
  for (const part of parts) {
    if (part.hasProperty('recurrence-id')) continue;
    const event = new ICAL.Event(part, { exceptions: [], strictExceptions: true });
    if (cancelled(event) || !event.startDate) continue;
    if (!event.isRecurring()) { add(event, event.startDate, event.endDate); continue; }
    const zone = zoneOf(part, 'dtstart');
    const elsewhere = new Set((changed.get(String(part.getFirstPropertyValue('uid'))) ?? []).map((p) => +real(p.getFirstPropertyValue('recurrence-id') as ICAL.Time, zoneOf(p, 'recurrence-id'))));
    const each = event.iterator();
    const last = +to + 86_400_000;
    for (let n = 0, next = each.next(); next && n < 500_000 && +Date.UTC(next.year, next.month - 1, next.day) < last; next = each.next(), n++) {
      if (+Date.UTC(next.year, next.month - 1, next.day) < +from - 40 * 86_400_000) continue;
      const { item, startDate, endDate } = event.getOccurrenceDetails(next);
      if (!elsewhere.has(+real(next, zone))) add(item, startDate, endDate);
    }
  }
  return found.sort((a, b) => a.sort - b.sort);
}

export async function readCalendars(from: string, to: string, signal: AbortSignal) {
  const day = (text: string, after = 0) => { if (!/^\d{4}-\d\d-\d\d$/.test(text) || Number.isNaN(Date.parse(text))) throw new Error('Give days as YYYY-MM-DD.'); const [y, m, d] = text.split('-').map(Number); return inZone(new ICAL.Time({ year: y, month: m, day: d + after, hour: 0, minute: 0, second: 0, isDate: false }, ICAL.Timezone.localTimezone), config.timezone); };
  const [start, end] = [day(from), day(to, 1)];
  if (end <= start) throw new Error('"to" is before "from".');
  const lists = await Promise.all(saved().map(async (c) => {
    try { return { calendar: c.name, events: eventsIn(await load(c, signal), start, end).slice(0, 200).map(({ sort: _sort, ...e }) => e) }; } catch (e) { signal.throwIfAborted(); return { calendar: c.name, problem: (e as Error).message }; }
  }));
  return { timezone: config.timezone, calendars: lists };
}
