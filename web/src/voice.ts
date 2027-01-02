import { useSyncExternalStore } from 'react';
import { api } from './api';
import { locale, t } from './i18n';

export const canRecord = () => !!navigator.mediaDevices?.getUserMedia && 'MediaRecorder' in window;
export const canSpeak = () => 'speechSynthesis' in window;

export type Recording = { stop: () => void; done: Promise<File | null> };

/**
 * Records until stop() is called. With `handsFree` it also ends by itself: with the recording once the
 * user is quiet after speaking, or with nothing when they do not speak at all.
 */
export async function record({ handsFree = false, onLevel }: { handsFree?: boolean; onLevel?: (level: number) => void } = {}): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    throw new Error(t('I cannot use the microphone. Allow it for this app in your browser or phone settings.'));
  }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

  const audio = new AudioContext();
  void audio.resume();
  const analyser = audio.createAnalyser();
  audio.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const began = Date.now();
  let floor = 1;
  let lastHeard = 0;
  const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const level = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
    onLevel?.(Math.min(1, level * 8));
    const now = Date.now();
    // The first moments tell how loud the room itself is.
    if (now - began < 300) { floor = Math.min(floor, level); return; }
    if (level > Math.max(0.015, floor * 3)) lastHeard = now;
    if (handsFree && (lastHeard ? now - lastHeard > 1300 : now - began > 20_000)) stop();
    if (now - began > 120_000) stop();
  }, 60);

  const done = new Promise<File | null>((resolve) => {
    recorder.onstop = () => {
      clearInterval(timer);
      onLevel?.(0);
      stream.getTracks().forEach((t) => t.stop());
      void audio.close();
      resolve(handsFree && !lastHeard ? null : new File(chunks, 'speech', { type: recorder.mimeType }));
    };
  });
  recorder.start();
  return { stop, done };
}

export async function toText(file: File) {
  const form = new FormData();
  form.set('file', file);
  return (await api.post<{ text: string }>('/speech', form)).text;
}

/** Takes out what sounds odd when read aloud, and cuts the text in pieces, because some browsers stop at long ones. */
export function speakable(markdown: string) {
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
    .replace(/^\s*(#{1,6}|[-*+]|>)\s+/gm, '')
    .replace(/\|/g, ', ')
    .replace(/[*_`~]/g, '');
  return text.split('\n').flatMap((line) => line.match(/[^.!?]+[.!?]*(\s|$)|[^.!?]+/g) ?? []).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

export const savedVoice = () => localStorage.getItem('voice') ?? '';
export const saveVoice = (uri: string) => localStorage.setItem('voice', uri);

/** The sentence that is heard right now, so that the mascot's mouth moves with the voice and rests in between. */
let voiced: SpeechSynthesisUtterance | null = null;
const watchers = new Set<() => void>();
const setVoiced = (utterance: SpeechSynthesisUtterance | null) => { voiced = utterance; watchers.forEach((f) => f()); };
export const useSpeaking = () => useSyncExternalStore((f) => { watchers.add(f); return () => void watchers.delete(f); }, () => !!voiced);

/** Reads text aloud with the voices of the device. Ends when it is finished or silenced. With a language, the chosen voice only reads when it speaks that. */
export async function speak(markdown: string, language?: string) {
  if (!canSpeak()) return;
  speechSynthesis.cancel();
  const voices = speechSynthesis.getVoices(), speaks = (v: SpeechSynthesisVoice) => !language || v.lang.toLowerCase().split(/[-_]/)[0] === language;
  const voice = voices.find((v) => v.voiceURI === savedVoice() && speaks(v)) ?? (language ? voices.find((v) => v.default && speaks(v)) ?? voices.find(speaks) : undefined);
  for (const part of speakable(markdown)) {
    const finished = await new Promise<boolean>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(part);
      utterance.lang = voice?.lang ?? language ?? locale();
      if (voice) utterance.voice = voice;
      // A device without voices never starts, and must not keep the conversation waiting.
      const noVoice = setTimeout(() => resolve(false), 4000);
      const end = (finished: boolean) => { clearTimeout(noVoice); if (voiced === utterance) setVoiced(null); resolve(finished); };
      utterance.onstart = () => { clearTimeout(noVoice); setVoiced(utterance); };
      utterance.onend = () => end(true);
      utterance.onerror = () => end(false);
      speechSynthesis.speak(utterance);
    });
    if (!finished) return;
  }
}
// Not every phone tells that the voice stopped, so the mouth does not wait for that.
export const silence = () => { if (canSpeak()) speechSynthesis.cancel(); setVoiced(null); };
/** Phones only allow speech that starts with a tap, so this is called in the tap itself. */
export const unlockSpeech = () => { if (canSpeak()) speechSynthesis.speak(new SpeechSynthesisUtterance('')); };
