import { api, onEvent, type ApiError, type FileRef } from './api';

/** What was typed and did not arrive. It is kept outside the screen it was typed on, which may be gone by the time sending fails. */
export type Unsent = { text: string; files: FileRef[]; mark: string; error?: string; /** Where it goes and when it was written, so that it can still be sent after the app was closed. */ request?: { path: string; body: unknown }; at?: number };
const underway = new Set<string>();
const fields = new Map<string, (unsent: Unsent) => void>();
const read = (key: string): Unsent | undefined => {
  try { return JSON.parse(localStorage.getItem(`unsent:${key}`) ?? 'null') ?? undefined; } catch { return undefined; }
};

/** Without an error, the app was closed before we knew if it arrived. */
export function takeUnsent(key: string) {
  return underway.has(key) ? undefined : read(key);
}
export const forgetUnsent = (key: string) => { if (!underway.has(key)) localStorage.removeItem(`unsent:${key}`); };

/** The field that shows what comes back. Returns how to stop. */
export function onReturned(key: string, show: (unsent: Unsent) => void) {
  fields.set(key, show);
  return () => { if (fields.get(key) === show) fields.delete(key); };
}

/** Other screens say that something was not sent. */
const watchers = new Set<(key: string) => void>();
export function onUnsent(watch: (key: string) => void) { watchers.add(watch); return () => { watchers.delete(watch); }; }

/** Messages that wait until the server can be reached again. */
const waiting = new Map<string, { unsent: Unsent; next: (go: boolean) => void }>();
const waitWatchers = new Set<() => void>();
const changed = () => { for (const watch of waitWatchers) watch(); };
export const waitingElsewhere = (here: string) => [...waiting.keys()].find((key) => key !== here) ?? '';
export const waitingFor = (key: string) => waiting.get(key)?.unsent;
export function onWaiting(watch: () => void) { waitWatchers.add(watch); return () => { waitWatchers.delete(watch); }; }
/** Puts a waiting message back in its field, to change it or leave it. */
export const takeBack = (key: string) => waiting.get(key)?.next(false);
/** Resolves when it is worth trying again, or with false when the user takes the message back. */
const chance = (key: string, unsent: Unsent) => new Promise<boolean>((resolve) => {
  const next = (go: boolean) => { off(); removeEventListener('online', retry); clearTimeout(timer); resolve(go); };
  const retry = () => next(true);
  const off = onEvent((e) => { if (e.type === 'connected') retry(); });
  const timer = setTimeout(retry, 10_000);
  addEventListener('online', retry);
  waiting.set(key, { unsent, next });
  changed();
});

/** Sends a message, and keeps trying while the server cannot be reached. Its mark keeps it from arriving twice. */
export async function deliver(key: string, unsent: Unsent, send: () => Promise<unknown>) {
  underway.add(key);
  localStorage.setItem(`unsent:${key}`, JSON.stringify(unsent));
  let error = '';
  for (;;) {
    try { await send(); break; } catch (e) {
      error = (e as Error).message;
      if (!(e as ApiError).offline) break;
      if (!(await chance(key, unsent))) { error = ' '; break; }
      error = '';
    }
  }
  if (waiting.delete(key)) changed();
  underway.delete(key);
  if (!error) return localStorage.removeItem(`unsent:${key}`);
  const failed = { ...unsent, error: error.trim() };
  const field = fields.get(key);
  if (field) { localStorage.removeItem(`unsent:${key}`); return field(failed); }
  localStorage.setItem(`unsent:${key}`, JSON.stringify(failed));
  for (const watch of watchers) watch(key);
}

/** Goes on with what was on its way when the app was closed. What is older than a day goes back in its field, because it may not matter any more. */
export function resumeSending() {
  for (const name of Object.keys(localStorage)) {
    if (!name.startsWith('unsent:')) continue;
    const key = name.slice(7), unsent = read(key);
    if (!unsent?.request || unsent.error || underway.has(key) || Date.now() - (unsent.at ?? 0) > 86_400_000) continue;
    const { path, body } = unsent.request;
    void deliver(key, unsent, () => api.post(path, body));
  }
}
