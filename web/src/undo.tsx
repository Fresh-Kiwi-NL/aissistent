import { useSyncExternalStore } from 'react';
import { Icon } from './ui';
import { t } from './i18n';

/** Something that was deleted on the screen and is really deleted a moment later, so a slip can be taken back. */
type Going = { key: string; label: string; run: () => Promise<unknown>; timer?: ReturnType<typeof setTimeout>; error?: string; /** Only something to read. */ told?: boolean };
let going: Going[] = [];
const watchers = new Set<() => void>();
const change = (next: Going[]) => { going = next; for (const watch of watchers) watch(); };
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f); }; };
const without = (g: Going) => going.filter((x) => x !== g);

async function finish(g: Going) {
  clearTimeout(g.timer);
  g.timer = undefined;
  try { await g.run(); change(without(g)); } catch (e) {
    change(without(g));
    const failed = { ...g, key: '', error: (e as Error).message };
    change([...going, failed]);
    setTimeout(() => change(without(failed)), 8000);
  }
}
const arm = (item: Going) => { clearTimeout(item.timer); item.timer = setTimeout(() => void finish(item), 20_000); };
/** "key" is what disappears, such as "c/12". */
export function deleteSoon(key: string, label: string, run: () => Promise<unknown>) {
  const item: Going = { key, label, run };
  arm(item);
  change([...going, item]);
}
// Closing the app does not bring anything back.
const now = () => { for (const g of going) if (g.timer) void finish(g); };
addEventListener('pagehide', now);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') now(); });

/** Tells whether something was just deleted. */
export function useGone() {
  const now = useSyncExternalStore(watch, () => going);
  return (key: string) => now.some((g) => g.key === key);
}
/** Says for a moment that something worked, at the place where people also find "Undo". */
export function tell(label: string) {
  const said: Going = { key: '', label, run: async () => {}, told: true };
  change([...going, said]);
  setTimeout(() => change(without(said)), 5000);
}
export function UndoBar() {
  const now = useSyncExternalStore(watch, () => going);
  const last = now.at(-1);
  if (!last || (!last.timer && !last.error && !last.told)) return null;
  // Someone who is on their way to the button gets the time for it.
  const hold = () => { if (last.timer) clearTimeout(last.timer); };
  const go = () => { if (last.timer) arm(last); };
  return <div className="undo" role="status" onFocus={hold} onBlur={go} onPointerEnter={hold} onPointerLeave={go}><span>{last.error ?? last.label}</span>
    {!last.error && !last.told && <button className="plain" onClick={() => { clearTimeout(last.timer); change(without(last)); }}><Icon name="undo" />{t('Undo')}</button>}</div>;
}
