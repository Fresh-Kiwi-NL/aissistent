import { useEffect, useRef, useState } from 'react';
import { api, type Settings } from '../api';
import { useAction } from '../hooks';
import { t } from '../i18n';
import { Icon, Notice } from '../ui';
import { canSpeak, savedVoice, saveVoice, silence, speak } from '../voice';

const nameOf = (voice: string) => voice[0].toUpperCase() + voice.slice(1);
/** The voice that is used when nothing else was chosen. The one of the server is for every device, those of a device only for that one. */
export function VoiceSettings({ settings, reload }: { settings: Settings; reload: () => Promise<void> }) {
  const { reading, live } = settings;
  const { busy, error, run } = useAction();
  const [own, setOwn] = useState(savedVoice);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (!canSpeak()) return;
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener('voiceschanged', load);
    return () => { speechSynthesis.removeEventListener('voiceschanged', load); silence(); };
  }, []);
  useEffect(() => () => audio.current?.pause(), []);
  const save = (change: { readVoice?: string; liveVoice?: string }) => void run(async () => { await api.patch('/settings', change); await reload(); });
  const hear = () => run(async () => {
    audio.current?.pause();
    silence();
    const url = URL.createObjectURL(await api.blob(`/voices/${reading!.voice}/example`));
    audio.current = new Audio(url);
    await audio.current.play().catch(() => { throw new Error(t('The sound did not start. Try again.')); });
  });
  return <>
    <section className="card">
      <h2>{t('Default voice')}</h2>
      <p className="quiet">{reading ? t('This voice reads your spoken updates, on all your devices. You choose the language with each update, under Tasks.') : t('Your server has no voice service that can read aloud, so the voice of each device reads your spoken updates.')}</p>
      {reading && reading.voices.length > 0 && <label>{t('Voice')}<select value={reading.voice} disabled={busy} onChange={(e) => save({ readVoice: e.target.value })}>{reading.voices.map((v) => <option key={v} value={v}>{nameOf(v)}</option>)}</select></label>}
      {reading && reading.voices.length > 0 && <div className="row"><button disabled={busy} onClick={() => void hear()}><Icon name="sound" />{t('Hear this voice')}</button></div>}
      <Notice>{error}</Notice>
    </section>
    {live && live.voices.length > 0 && <section className="card">
      <h2>{t('Live talking')}</h2>
      <label>{t('Voice')}<select value={live.voice} disabled={busy} onChange={(e) => save({ liveVoice: e.target.value })}>{live.voices.map((v) => <option key={v} value={v}>{nameOf(v)}</option>)}</select></label>
    </section>}
    {canSpeak() && <section className="card">
      <h2>{t('Voice of this device')}</h2>
      <p className="quiet">{t('Reads answers and dashboards aloud, and your spoken updates when the server cannot. For another language I take a voice of this device that speaks it.')}</p>
      {voices.length > 0 && <label>{t('Voice')}<select value={own} onChange={(e) => { setOwn(e.target.value); saveVoice(e.target.value); }}>
        <option value="">{t('Standard')}</option>
        {[...voices].sort((a, b) => a.lang.localeCompare(b.lang)).map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.lang}: {v.name}</option>)}
      </select></label>}
      <div className="row"><button onClick={() => void speak(t('Good morning! This is how I sound when I read your update to you.'))}><Icon name="sound" />{t('Hear this voice')}</button></div>
    </section>}
  </>;
}
