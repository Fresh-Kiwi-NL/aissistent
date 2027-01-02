import { useEffect, useRef, useState } from 'react';
import { api, type Conversation } from './api';
import { useAction } from './hooks';
import { when } from './format';
import { t } from './i18n';
import { tell } from './undo';
import { Icon, Notice } from './ui';

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; };

/** Hear it again at a later moment, or be done with it. */
export function LaterButtons({ taskId, onDone, spoken = false }: { taskId: string | null; onDone: () => void; /** It is a spoken update, so listening comes first. */ spoken?: boolean }) {
  const [choosing, setChoosing] = useState(false);
  const { busy, error, run } = useAction();
  const later = (at: Date) => void run(async () => { await api.post(`/tasks/${taskId}/later`, { at: at.toISOString() }); onDone(); tell(t('I will remind you again: {time}.', { time: when(at.toISOString()) })); });
  return <>
    <div className="row">
      {spoken && taskId && <a className="button primary" href={`#/listen/${taskId}/play`}><Icon name="sound" />{t('Listen')}</a>}
      <button className={spoken ? undefined : 'primary'} disabled={busy} onClick={onDone}><Icon name="check" />{t('Done')}</button>
      {taskId && <button aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{t('Remind me later')}</button>}
    </div>
    {choosing && <div className="row">
      <button disabled={busy} onClick={() => later(inMinutes(10))}>{t('In 10 minutes')}</button>
      <button disabled={busy} onClick={() => later(inMinutes(60))}>{t('In an hour')}</button>
      <button disabled={busy} onClick={() => later(tomorrow())}>{t('Tomorrow at 9')}</button>
    </div>}
    <Notice>{error}</Notice>
  </>;
}

/** Text without the marks for bold words, links and headings. */
export const plainText = (text: string) => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|[-*>])\s+/gm, '').replace(/[*`]{1,3}|(?<!\w)_|_(?!\w)|~~|\|/g, '').replace(/\s+/g, ' ').trim();

export function ReminderCard({ conversation: c, floating }: { conversation: Conversation; floating?: boolean }) {
  return (
    <section className={`reminder ${floating ? 'floating' : ''}`} role={floating ? 'alert' : undefined}>
      <h3><Icon name="clock" /><a href={`#/c/${c.id}`}>{c.reminder!.title}</a></h3>
      <p dir="auto">{plainText(c.reminder!.text)}</p>
      <LaterButtons spoken={c.reminder!.spoken} taskId={c.reminder!.taskId} onDone={() => void api.patch(`/conversations/${c.id}`, { settled: true }).catch(() => {})} />
    </section>
  );
}

/** Two soft tones. A browser only allows it after someone used the page, and then it stays silent. */
function chime() {
  try {
    const audio = new AudioContext();
    if (audio.state !== 'running') return void audio.close();
    [660, 880].forEach((pitch, i) => {
      const tone = audio.createOscillator(), volume = audio.createGain(), at = audio.currentTime + i * 0.18;
      tone.frequency.value = pitch;
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.15, at + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.001, at + 0.5);
      tone.connect(volume).connect(audio.destination);
      tone.start(at);
      tone.stop(at + 0.5);
    });
    setTimeout(() => void audio.close(), 1500);
  } catch { /* no sound here */ }
}

/** Makes itself heard when a reminder comes in while the app is open. */
export function useChime(due: Conversation[], loaded: boolean) {
  const known = useRef<Set<string>>(undefined);
  const keys = due.map((c) => `${c.id} ${c.updatedAt}`).join();
  useEffect(() => {
    if (!loaded) return;
    const now = new Set(keys.split(','));
    if (known.current && keys && [...now].some((k) => !known.current!.has(k)) && document.visibilityState === 'visible') { chime(); navigator.vibrate?.([200, 100, 200]); }
    known.current = now;
  }, [keys, loaded]);
}
