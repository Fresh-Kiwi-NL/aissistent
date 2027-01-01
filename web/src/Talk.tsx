import { useEffect, useRef, useState } from 'react';
import type { ConversationDetail } from './api';
import { Mascot, type Mood } from './Mascot';
import { Notice, Sheet } from './ui';
import { canSpeak, record, savedVoice, saveVoice, silence, speak, toText, useSpeaking, type Recording } from './voice';
import { fromServer, t } from './i18n';

const LABEL = { listening: 'I am listening', working: 'Working on it', speaking: 'Tap to interrupt', paused: 'Tap to talk' } as const;
const MOOD: Record<keyof typeof LABEL, Mood> = { listening: 'listening', working: 'thinking', speaking: 'talking', paused: 'asleep' };

/** A conversation by voice: it listens, answers aloud and listens again, until it is closed. */
export function Talk({ state, send, onClose }: { state: ConversationDetail; send: (text: string) => Promise<unknown>; onClose: () => void }) {
  const [phase, setPhase] = useState<keyof typeof LABEL>('listening');
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState('');
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState(savedVoice);
  const speaking = useSpeaking();
  const latest = useRef(state);
  latest.current = state;
  const sendRef = useRef(send);
  sendRef.current = send;
  const recording = useRef<Recording>(undefined);

  useEffect(() => {
    if (!canSpeak()) return;
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.addEventListener('voiceschanged', load);
    return () => speechSynthesis.removeEventListener('voiceschanged', load);
  }, []);

  useEffect(() => {
    let closed = false;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    void (async () => {
      try {
        while (!closed) {
          setPhase('listening');
          const mine = await record({ handsFree: true, onLevel: setLevel });
          recording.current = mine;
          if (closed) return mine.stop();
          const file = await mine.done;
          if (closed) return;
          if (!file) return setPhase('paused');
          setPhase('working');
          const text = await toText(file);
          if (closed) return;
          if (!text) continue;
          setHeard(text);
          const before = latest.current.messages.at(-1)?.id ?? 0;
          await sendRef.current(text);
          const answered = () => latest.current.messages.some((m) => m.id > before && m.role === 'assistant');
          while (!closed && !(latest.current.run?.status !== 'running' && (answered() || latest.current.run?.status !== 'done'))) await pause(150);
          if (closed) return;
          const { run, messages } = latest.current;
          if (run?.status === 'stopped') return setPhase('paused');
          if (run?.status === 'error') throw new Error(run.error ? fromServer(run.error) : t('Something went wrong.'));
          const last = messages.findLast((m) => m.role === 'assistant');
          const question = last?.role === 'assistant' ? last.toolCalls.map((c) => [c.args.question ?? c.args.request, ...(Array.isArray(c.args.options) ? c.args.options : [])].join('. ')).join(' ') : '';
          setPhase('speaking');
          if (run?.status === 'waiting') { await speak(t('I need your approval. Look at the screen.')); return onClose(); }
          await speak(`${last?.role === 'assistant' ? last.text : ''}\n${run?.status === 'done' ? question : ''}`);
        }
      } catch (e) {
        if (!closed) { setError((e as Error).message); setPhase('paused'); }
      }
    })();
    return () => { closed = true; recording.current?.stop(); silence(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);

  return (
    <Sheet title={t('Talk')} look="stage" onClose={onClose}>
      <div className="talk">
        <button className="face" aria-label={error ? t('Try again') : t(LABEL[phase])} onClick={() => {
          if (phase === 'listening') recording.current?.stop();
          else if (phase === 'speaking') silence();
          else if (phase === 'paused') { setError(''); setRound(round + 1); }
        }}><Mascot mood={error ? 'sorry' : phase === 'speaking' && !speaking ? 'idle' : MOOD[phase]} level={level} /></button>
        {!error && <p role="status">{t(LABEL[phase])}</p>}
        {heard && <p className="quiet">“{heard}”</p>}
        <Notice>{error}</Notice>
        {error && <button className="primary" onClick={() => { setError(''); setRound(round + 1); }}>{t('Try again')}</button>}
      </div>
      {voices.length > 0 && (
        <label className="voice"><span>{t('Voice')}</span><select value={voice} onChange={(e) => { setVoice(e.target.value); saveVoice(e.target.value); }}>
          <option value="">{t('Standard')}</option>
          {[...voices].sort((a, b) => a.lang.localeCompare(b.lang)).map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.lang}: {v.name}</option>)}
        </select></label>
      )}
    </Sheet>
  );
}
