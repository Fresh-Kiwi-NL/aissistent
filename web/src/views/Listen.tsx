import { useEffect, useRef, useState } from 'react';
import { api, type SpokenUpdate } from '../api';
import { hush } from '../aloud';
import { when } from '../format';
import { useAction, useResource } from '../hooks';
import { fromServer, t } from '../i18n';
import { Mascot } from '../Mascot';
import { NotifyOffer } from '../push-offer';
import { useRecorder } from '../recorder';
import { Empty, Failed, Icon, Loading, Notice, Text, Title, useCan } from '../ui';
import { canSpeak, silence, speak, useSpeaking } from '../voice';

/** The last spoken update of a task. The notification about it leads here, and one tap starts the voice. */
export function Listen({ id, start }: { id: string; /** The tap was already given, on the notification or on a button elsewhere in the app. */ start: boolean }) {
  const { data, error, reload } = useResource<SpokenUpdate>(`/tasks/${id}/update`, ['tasks', 'run', 'settings']);
  const action = useAction(), can = useCan();
  const [audio] = useState(() => new Audio());
  const [sound, setSound] = useState<'loading' | 'ready' | 'none'>('loading');
  const [playing, setPlaying] = useState(false), [reading, setReading] = useState(false), [problem, setProblem] = useState('');
  const speaking = useSpeaking(), recording = useRecorder().phase !== 'idle';
  const begin = useRef(start);
  const key = data && (data.messageId === null ? '' : `${data.messageId} ${data.voice} ${data.sound}`);

  useEffect(() => {
    const show = () => setPlaying(!audio.paused && !audio.ended);
    for (const name of ['play', 'pause', 'ended']) audio.addEventListener(name, show);
    return () => { audio.pause(); audio.removeAttribute('src'); silence(); };
  }, [audio]);
  useEffect(() => {
    if (!key) return;
    let url = '', gone = false;
    audio.pause();
    silence();
    setProblem('');
    if (!data!.sound) { setSound('none'); return; }
    setSound('loading');
    // Loaded before the tap: a phone only lets a tap start sound that is there at that moment.
    void api.blob(`/tasks/${data!.id}/sound`).then((blob) => {
      if (gone) return;
      audio.src = url = URL.createObjectURL(blob);
      setSound('ready');
    }, () => { if (!gone) setSound('none'); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [key, audio]);

  /** "asked" is false when no tap on this page led to it. A browser can then refuse, and the button is still there. */
  const play = async (asked = true) => {
    if (!data) return;
    hush();
    setProblem('');
    if (sound === 'ready') {
      if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: data.title });
      await audio.play().catch((e: Error) => { if (asked && e.name !== 'AbortError') setProblem(t('The sound did not start. Try again.')); });
    } else if (canSpeak()) {
      setReading(true);
      await speak(data.text, data.language);
      setReading(false);
    } else if (asked) setProblem(t('There is no voice here right now, so you can only read it.'));
  };
  const stop = () => { audio.pause(); silence(); setReading(false); };
  const busy = data?.state === 'making' || data?.state === 'waiting', on = playing || reading;
  useEffect(() => {
    if (!begin.current || !data?.text || sound === 'loading' || busy) return;
    begin.current = false;
    // Coming back to this page later does not start it again.
    history.replaceState(null, '', `#/listen/${id}`);
    if (!recording) void play(false);
  }, [data, sound]);

  const chat = data?.conversationId, at = data?.at;
  // Who opens the update has seen the news about it.
  useEffect(() => { if (chat && at) void api.patch(`/conversations/${chat}`, { unread: false }).catch(() => {}); }, [chat, at]);
  const back = <a className="plain button" href="#/tasks" aria-label={t('Back')}><Icon name="back" /></a>;
  if (!data) return <main className="page"><div className="section-head">{back}<Title>{t('Spoken update')}</Title></div>{error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading />}</main>;
  return (
    <main className="page">
      <div className="section-head">{back}<Title dir="auto">{data.title}</Title></div>
      {data.text ? <section className="listen">
        <Mascot mood={playing || (reading && speaking) ? 'talking' : sound === 'loading' ? 'thinking' : 'idle'} />
        {at && <p className="quiet">{when(at)}</p>}
        <button className="primary large" disabled={sound === 'loading'} onClick={() => (on ? stop() : void play())}><Icon name={on ? (playing ? 'pause' : 'stop') : 'sound'} />{on ? (playing ? t('Pause') : t('Stop')) : t('Listen')}</button>
        {sound === 'loading' && <p className="quiet" role="status">{t('I am getting my voice ready. This can take half a minute.')}</p>}
        {sound === 'none' && canSpeak() && <p className="quiet small-print">{t('This is read with the voice of your device.')}</p>}
        <Notice>{problem}</Notice>
      </section> : busy ? <Empty working>{t('I am looking everything up. This takes a minute or so, and you can close the app in the meantime.')}</Empty>
        : data.state !== 'failed' && <Empty>{t('There is nothing to hear yet. I make the first one at its time, or now if you like.')}</Empty>}
      {data.state === 'failed' && <Notice>{[t('The last update did not work'), data.error && fromServer(data.error)].filter(Boolean).join('. ')}</Notice>}
      {data.text && busy && <p className="quiet working" role="status">{data.state === 'waiting' ? t('Waiting for you') : t('I am making a new one now…')}</p>}
      <div className="row center">
        {can('tasks') && <button disabled={busy || action.busy} onClick={() => action.run(async () => { await api.post(`/tasks/${data.id}/run`); await reload(); })}><Icon name="again" />{t('Make a new one now')}</button>}
        {chat && <a className="plain button" href={`#/c/${chat}`}><Icon name="chat" />{data.state === 'waiting' ? t('Answer me') : t('Ask or change something')}</a>}
      </div>
      <Notice>{action.error}</Notice>
      <NotifyOffer />
      {data.text && <section className="card" lang={data.language} dir="auto"><Text>{data.text}</Text></section>}
    </main>
  );
}
