import type { Values } from './translate.mts';

type Say = (text: string, values?: Values) => string;
const NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** 0 and 7 are both Sunday. The first of January 2023 was one too. */
export const dayName = (day: number, locale: string) => new Date(2023, 0, 1 + (day % 7)).toLocaleDateString(locale, { weekday: 'long' });
const together = (words: string[], locale: string) => new Intl.ListFormat(locale, { type: 'conjunction' }).format(words);

/** "1,3-5" as separate numbers, or undefined when it is something else. */
function numbers(field: string) {
  const found = new Set<number>();
  for (const piece of field.toLowerCase().replace(/[a-z]{3}/g, (n) => String(NAMES.indexOf(n))).split(',')) {
    const [, from, to] = /^(\d+)(?:-(\d+))?$/.exec(piece) ?? [];
    if (!from) return undefined;
    for (let i = +from; i <= +(to ?? from); i++) found.add(i);
  }
  return [...found].sort((a, b) => a - b);
}

export type Plan = { hour: number; minute: number } & (
  | { kind: 'day' } | { kind: 'week'; days: number[] } | { kind: 'date'; day: number | 'L'; month?: number } | { kind: 'nth'; nth: '1' | '2' | '3' | '4' | 'L'; weekday: number });

/** Reads a pattern of five fields: minute, hour, day, month, weekday. Undefined for one that people would not say in a few words. */
export function readPattern(pattern: string): Plan | undefined {
  const [minute, hour, day, month, weekday] = pattern.trim().split(/\s+/);
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return undefined;
  const at = { hour: +hour, minute: +minute };
  if (/^(\d+|L)$/i.test(day) && weekday === '*' && /^(\d+|\*)$/.test(month)) {
    return { ...at, kind: 'date', day: /l/i.test(day) ? 'L' : +day, ...(month === '*' ? {} : { month: +month }) };
  }
  if (day !== '*' || month !== '*') return undefined;
  if (weekday === '*') return { ...at, kind: 'day' };
  const [, which, nth] = /^(\w+)#([1-4L])$/i.exec(weekday) ?? [];
  if (which) return { ...at, kind: 'nth', nth: nth.toUpperCase() as 'L', weekday: numbers(which)![0] % 7 };
  const days = numbers(weekday)?.map((d) => d % 7);
  return days && { ...at, kind: 'week', days: [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)) };
}

const NTH = {
  1: 'Every first {day} of the month at {time}', 2: 'Every second {day} of the month at {time}', 3: 'Every third {day} of the month at {time}',
  4: 'Every fourth {day} of the month at {time}', L: 'Every last {day} of the month at {time}',
};
/** Puts a pattern in words. Anything unusual is shown as the pattern itself. */
export function describePattern(pattern: string, say: Say, locale: string) {
  const clock = (hour: number, minute: number) => new Date(2023, 0, 1, hour, minute).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const plan = readPattern(pattern);
  if (plan) {
    const time = clock(plan.hour, plan.minute);
    if (plan.kind === 'day') return say('Every day at {time}', { time });
    if (plan.kind === 'nth') return say(NTH[plan.nth], { day: dayName(plan.weekday, locale), time });
    if (plan.kind === 'week') {
      return plan.days.join() === '1,2,3,4,5' ? say('Weekdays at {time}', { time }) : say('Every {day} at {time}', { day: together(plan.days.map((d) => dayName(d, locale)), locale), time });
    }
    if (plan.month) return say('Every year on {date} at {time}', { date: new Date(2024, plan.month - 1, plan.day === 'L' ? 31 : plan.day).toLocaleDateString(locale, { day: 'numeric', month: 'long' }), time });
    return plan.day === 'L' ? say('Every month on the last day at {time}', { time }) : say('Every month on day {day} at {time}', { day: plan.day, time });
  }
  const [minute, hour, ...rest] = pattern.trim().split(/\s+/);
  if (/^\d+$/.test(minute) && rest.join() === '*,*,*') {
    if (hour === '*') return say('Every hour');
    const step = /^\*\/(\d+)$/.exec(hour)?.[1];
    if (step) return say('Every {number} hours', { number: step });
    const hours = numbers(hour);
    if (hours && hours.length < 5) return say('Every day at {time}', { time: together(hours.map((h) => clock(h, +minute)), locale) });
  }
  return say('Repeats: {pattern}', { pattern });
}
