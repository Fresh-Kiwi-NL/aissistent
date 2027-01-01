import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { api, drafts, onEvent, type AppEvent } from './api';
import { t } from './i18n';

/** Loads something and loads it again when one of the given events comes in. */
export function useResource<T>(path: string, events: AppEvent['type'][] = []) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const result = await api.get<T>(path);
      if (mine === latest.current) { setData(result); setError(''); }
    } catch (e) {
      if (mine === latest.current) setError((e as Error).message);
    }
  }, [path]);
  const wanted = events.join();
  useEffect(() => {
    void reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onEvent((e) => {
      if (e.type !== 'connected' && !wanted.split(',').includes(e.type)) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 80);
    });
    return () => { off(); clearTimeout(timer); };
  }, [reload, wanted]);
  // What is on the screen stays there without a connection, and the bar at the top says so already.
  return { data, error: data === undefined ? error : '', reload };
}

const currentRoute = () => location.hash.replace(/^#\/?/, '');
export const go = (route: string) => { location.hash = `/${route}`; };
export function useRoute() {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    let from = currentRoute();
    const update = () => {
      const to = currentRoute(), glides = (!from && to.startsWith('c/')) || (!to && from.startsWith('c/'));
      from = to;
      if (!glides || matchMedia('(prefers-reduced-motion: reduce)').matches) return setRoute(to);
      // The message box glides along between the first screen and a conversation.
      const box = () => document.querySelector('main > .composer, .dock .composer');
      const old = box()?.getBoundingClientRect().top;
      flushSync(() => setRoute(to));
      const moved = old === undefined ? 0 : old - (box()?.getBoundingClientRect().top ?? old);
      if (moved) box()!.animate([{ transform: `translateY(${moved}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2, .8, .3, 1)' });
    };
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return route;
}

let opened = false;
/** Tells people who cannot see the screen where they are now. Someone who is already typing stays in their field. */
export function useHeading(title: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = title; }, [title]);
  useEffect(() => {
    if (opened && !document.activeElement?.matches('textarea, input')) heading.current?.focus({ preventScroll: true });
    opened = true;
  }, []);
  return heading;
}

/** Copies text, also on an address without https, where the modern way does not exist. */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const area = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(area);
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  if (!done) throw new Error(t('Copying is not possible here.'));
}
export function useCopy() {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(t); }, [copied]);
  return { copied, copy: (text: string) => void copyText(text).then(() => setCopied(true), () => {}) };
}

/** Runs an action, keeps its error for display and blocks a second tap while it is busy. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError('');
    try { await action(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, error, run, clear: () => setError('') };
}

/** Like useState, but what was changed and not saved yet is still there when someone comes back to the page. */
export function useDraft<T>(key: string, start: T) {
  const [value, setValue] = useState<T>(() => (drafts.has(key) ? drafts.get(key) as T : start));
  const set = (next: T) => { drafts.set(key, next); setValue(next); };
  /** It was saved or is not wanted any more. */
  const settle = (next: T) => { drafts.delete(key); setValue(next); };
  return [value, set, settle] as const;
}

const WIDE = matchMedia('(min-width: 60rem)');
/** Whether there is room for a list with what was chosen beside it. */
export const useWide = () => useSyncExternalStore((change) => { WIDE.addEventListener('change', change); return () => WIDE.removeEventListener('change', change); }, () => WIDE.matches);
