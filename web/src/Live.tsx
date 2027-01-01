import { useContext, useEffect, useRef, useState } from 'react';
import { api, type Approval } from './api';
import { useAction, useResource } from './hooks';
import { t } from './i18n';
import { startLive, unlockLive, type LiveCall, type Output } from './liveCall';
import { Mascot, type Mood } from './Mascot';
import { ApprovalCard, Icon, LiveContext, Notice, Sheet } from './ui';

const LABEL = { connecting: 'Connecting', listening: 'I am listening', working: 'Working on it, you can keep talking', speaking: 'You can interrupt me', muted: 'Your microphone is off', ended: 'Tap to talk' } as const;
const OUTPUT = { Speakerphone: 'Speaker', 'Headset earpiece': 'Phone at your ear', 'Bluetooth headset': 'Bluetooth', 'Wired headset': 'Headphones', 'USB audio': 'USB headphones' } as const satisfies Record<Output, string>;
const MOOD: Record<keyof typeof LABEL, Mood> = { connecting: 'thinking', listening: 'listening', working: 'thinking', speaking: 'talking', muted: 'asleep', ended: 'asleep' };

/** A real conversation: it listens and talks at the same time, and you can interrupt it. */
export function Live({ conversationId, model, onClose }: { conversationId?: string; model?: string; onClose: (conversationId?: string) => void }) {
  const settings = useContext(LiveContext)!;
  const [id, setId] = useState(conversationId);
  const [on, setOn] = useState(false);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [working, setWorking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [end, setEnd] = useState<{ reason: string; error?: boolean }>();
  const [captions, setCaptions] = useState<Partial<Record<'user' | 'assistant', string>>>({});
  const [voice, setVoice] = useState(settings.voice);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [output, setOutput] = useState<Output>();
  const wanted = useRef<Output>(undefined);
  const [round, setRound] = useState(0);
  const approvals = useResource<Approval[]>('/approvals', ['approvals']).data?.filter((a) => a.conversationId === id) ?? [];
  const action = useAction();
  const call = useRef<LiveCall>(undefined);
  const face = useRef<HTMLButtonElement>(null);
  const known = useRef(id);
  known.current = id;

  useEffect(() => {
    let speaking = false;
    setOn(true); setReady(false); setPlaying(false); setWorking(false); setMuted(false); setEnd(undefined); setCaptions({});
    // The level changes many times a second, so it goes straight to the element.
    const show = (level: number) => face.current?.style.setProperty('--level', String(Math.min(1, level * 6)));
    const mine = startLive({ conversationId: known.current, model }, wanted.current, (e) => {
      if (e.type === 'ready') setReady(true);
      else if (e.type === 'conversation') setId(e.id);
      else if (e.type === 'caption') setCaptions((c) => ({ ...(e.role === 'user' ? {} : c), [e.role]: e.text }));
      else if (e.type === 'outputs') { setOutputs(e.outputs); setOutput(e.chosen); }
      else if (e.type === 'working') setWorking(e.working);
      else if (e.type === 'speaking') { speaking = e.playing; setPlaying(e.playing); if (e.playing) show(e.level); }
      else if (e.type === 'hearing') { if (!speaking) show(e.level); }
      else { setOn(false); setPlaying(false); setEnd(e); }
    });
    call.current = mine;
    // Without this the phone turns its screen off, and with it the microphone.
    let lock: WakeLockSentinel | undefined;
    let gone = false;
    const stayAwake = () => {
      if (document.visibilityState !== 'visible') return;
      void navigator.wakeLock?.request('screen').then((l) => { if (gone) void l.release(); else lock = l; }, () => {});
    };
    stayAwake();
    document.addEventListener('visibilitychange', stayAwake);
    return () => { gone = true; document.removeEventListener('visibilitychange', stayAwake); void lock?.release(); mine.close(); };
  }, [round, model]);

  const phase = !on ? 'ended' : !ready ? 'connecting' : playing ? 'speaking' : working ? 'working' : muted ? 'muted' : 'listening';
  const restart = () => { unlockLive(); setRound((r) => r + 1); };
  return (
    <Sheet title={t('Talk')} look="stage" onClose={() => onClose(known.current)}>
      <div className="talk">
        <button ref={face} className="face" aria-label={end?.error ? t('Try again') : t(LABEL[phase])} disabled={on} onClick={restart}><Mascot className={phase === 'speaking' ? 'voiced' : ''} mood={end?.error ? 'sorry' : MOOD[phase]} /></button>
        {!end?.error && <p role="status">{t(LABEL[phase])}</p>}
        {end?.reason && (end.error ? <Notice>{end.reason}</Notice> : <p className="quiet">{end.reason}</p>)}
        {end?.error && <button className="primary" onClick={restart}>{t('Try again')}</button>}
        <div className="captions">
          {captions.user && <p className="quiet" dir="auto">“{captions.user}”</p>}
          {captions.assistant && <p dir="auto">{captions.assistant.slice(-400)}</p>}
        </div>
      </div>
      {approvals.map((a) => <ApprovalCard key={a.id} approval={a} />)}
      {on && (
        <div className="row centered">
          <button aria-pressed={muted} disabled={!ready} onClick={() => { call.current?.mute(!muted); setMuted(!muted); }}><Icon name="mic" />{muted ? t('Turn microphone on') : t('Turn microphone off')}</button>
          {working && id && <button onClick={() => void action.run(() => api.post(`/conversations/${id}/stop`))}><Icon name="stop" />{t('Stop the work')}</button>}
          <button className="primary" onClick={() => onClose(known.current)}>{t('End')}</button>
        </div>
      )}
      <Notice>{action.error}</Notice>
      {on && outputs.length > 1 && (
        <label className="voice"><span>{t('Sound from')}</span><select value={output} onChange={(e) => {
          wanted.current = e.target.value as Output;
          setOutput(wanted.current);
          call.current?.playThrough(wanted.current);
        }}>{outputs.map((o) => <option key={o} value={o}>{t(OUTPUT[o])}</option>)}</select></label>
      )}
      {settings.voices.length > 0 && (
        <label className="voice"><span>{t('Voice')}</span><select value={voice} onChange={(e) => {
          const chosen = e.target.value;
          unlockLive();
          void action.run(async () => { await api.patch('/settings', { liveVoice: chosen }); setVoice(chosen); setRound((r) => r + 1); });
        }}>{settings.voices.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select></label>
      )}
    </Sheet>
  );
}
