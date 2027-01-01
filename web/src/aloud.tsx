import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useResource } from './hooks';
import { t } from './i18n';
import { Mascot } from './Mascot';
import { useRecorder } from './recorder';
import { Icon } from './ui';
import type { Dashboard } from './api';
import { canSpeak, silence, speak, useSpeaking } from './voice';

/** The dashboard that is read aloud now. */
let playing: Dashboard | undefined;
const watchers = new Set<() => void>();
const watch = (f: () => void) => { watchers.add(f); return () => void watchers.delete(f); };
const change = (next?: Dashboard) => { playing = next; watchers.forEach((f) => f()); };
export const usePlaying = () => useSyncExternalStore(watch, () => playing);
export const hush = () => { change(); silence(); };
export async function play(dashboard: Dashboard) {
  hush();
  change(dashboard);
  await speak(dashboard.content!.spoken);
  if (playing === dashboard) change();
}

/** The dashboards that this device reads aloud when they are updated. Each device has its own, or the whole house would talk. */
const KEY = 'aloud';
const chosen = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]; } catch { return []; } };
export function useAloud(id: string) {
  const [on, setOn] = useState(() => chosen().includes(id));
  return [on, (next: boolean) => { localStorage.setItem(KEY, JSON.stringify([...chosen().filter((x) => x !== id), ...(next ? [id] : [])])); setOn(next); }] as const;
}

/** Stands above every page: starts reading when an update comes in while the app is on screen, and has the button to stop it. */
export function AloudBar({ at }: { /** The dashboard on screen, which has a button of its own. */ at: string }) {
  const { data } = useResource<Dashboard[]>('/dashboards', ['tasks']);
  const now = usePlaying(), speaking = useSpeaking(), recording = useRecorder().phase !== 'idle';
  const known = useRef<Map<string, string | null>>(undefined);
  useEffect(() => {
    if (!data) return;
    const fresh = known.current && data.find((d) => d.content && d.updatedAt !== known.current!.get(d.id) && chosen().includes(d.id));
    known.current = new Map(data.map((d) => [d.id, d.updatedAt]));
    // Not into a meeting that is recorded, and not through someone who is talking with the assistant or hears something else.
    if (fresh && canSpeak() && !recording && !speechSynthesis.speaking && !document.querySelector('.talk') && document.visibilityState === 'visible') void play(fresh);
  }, [data]);
  if (!now || (at && now.id.startsWith(at))) return null;
  return <div className="aloud" role="group" aria-label={t('Reading aloud')}><Mascot mood={speaking ? 'talking' : 'idle'} /><a href={`#/dashboards/${now.id}`} dir="auto">{now.title}</a><button className="plain" onClick={hush}><Icon name="stop" />{t('Stop')}</button></div>;
}
