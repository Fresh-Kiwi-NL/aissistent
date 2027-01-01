import { useSyncExternalStore } from 'react';
import { registerPlugin } from '@capacitor/core';
import { api, ApiError, isAndroid, isNative, newMark, onSignedOut, serverOrigin, signedIn, signedInWith } from './api';
import { t } from './i18n';
import { tell } from './undo';

/**
 * Records a meeting, also while the user looks at other pages. The sound goes to the server every few seconds, so a phone that
 * stops costs seconds and not the meeting. Every ten minutes or so a new part begins, because models cannot listen to hours at once.
 */
export type Recorder = {
  phase: 'idle' | 'starting' | 'on' | 'paused' | 'saving'; id: string; title: string;
  /** Something the user should know. The recording goes on, or can go on. */ note: string; /** It ended because of this. */ error: string;
};
const IDLE: Recorder = { phase: 'idle', id: '', title: '', note: '', error: '' };
let state = IDLE;
const watchers = new Set<() => void>();
const watch = (f: () => void) => { watchers.add(f); return () => void watchers.delete(f); };
const set = (change: Partial<Recorder>) => { state = { ...state, ...change }; watchers.forEach((f) => f()); };
export const useRecorder = () => useSyncExternalStore(watch, () => state);

/** One file of sound. All of it stays here until the server has the whole part. */
type Part = { number: number; type: string; chunks: Blob[]; size: number; sent: number; closed: boolean };
const PIECE = 5000;
const PART = 8 * 60_000, LONGEST_PART = 10 * 60_000;

let stream: MediaStream | undefined;
let recorder: MediaRecorder | undefined;
let audio: AudioContext | undefined;
let analyser: AnalyserNode | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let awake: WakeLockSentinel | undefined;
let parts: Part[] = [];
let count = 0;
let partBegan = 0;
/** How long was recorded before the last pause, and since when it is on again. */
let before = 0, since = 0;
/** How loud it was in the last seconds, to find a quiet moment to cut at. */
let loudness: number[] = [];
let level = 0;

export const seconds = () => Math.floor((before + (since ? Date.now() - since : 0)) / 1000);
export const loud = () => level;

type Current = { id?: string; title?: string; seconds?: number; paused?: boolean; saving?: boolean };
/**
 * What the apps do because a page cannot go on by itself while the screen is off or another app is open. Android lets the page record
 * for as long as there is a notification (web/android, RecordingService). An iPhone stops the page, so there the app
 * records and sends the sound (web/ios, MeetingRecorder), and this file only shows it.
 */
const outside = registerPlugin<{
  show(texts: { channel: string; title: string; text: string }): Promise<void>; hide(): Promise<void>;
  allow(): Promise<void>; start(what: { id: string; title: string; address: string; token: string }): Promise<void>;
  pause(): Promise<void>; resume(): Promise<void>; stop(): Promise<void>; finish(): Promise<{ seconds: number }>; current(): Promise<Current>;
  addListener(event: 'state', listener: (now: { level: number; note: '' | 'offline' | 'silent' }) => void): Promise<unknown>;
  addListener(event: 'refused', listener: (e: { reason: string }) => void): Promise<unknown>;
}>('Recording');
const isApple = isNative && !isAndroid;
if (isApple) {
  void outside.addListener('state', (now) => {
    if (state.phase !== 'on') return;
    level = now.level;
    const note = now.note === 'offline' ? waiting() : now.note ? noSound() : '';
    if (note !== state.note) set({ note });
  });
  void outside.addListener('refused', ({ reason }) => { if (state.phase !== 'idle') end({ ...IDLE, error: reason }); });
  // After a long time in the background the page can start again, while the app still records.
  void outside.current().then(({ id, title = '', seconds: length = 0, paused, saving }) => {
    if (!id || state.phase !== 'idle') return;
    if (!signedIn()) return void outside.stop();
    before = length * 1000;
    since = paused || saving ? 0 : Date.now();
    set({ ...IDLE, phase: paused || saving ? 'paused' : 'on', id, title });
    if (saving) void finishRecording();
  }).catch(() => {});
}

const noMicrophone = () => t('I cannot use the microphone. Allow it for this app in your browser or phone settings.');
const noSound = () => t('The microphone gives no sound now. Maybe another app uses it.');
async function openMicrophone() {
  try {
    // Echo cancellation takes away voices that come out of a loudspeaker, such as those of people who call in.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true, echoCancellation: false } });
  } catch {
    throw new Error(noMicrophone());
  }
  const [track] = stream.getAudioTracks(), mine = stream;
  // A phone call can take the microphone for a while.
  track.onmute = () => { if (stream === mine && state.phase === 'on') set({ note: noSound() }); };
  track.onunmute = () => { if (stream === mine) set({ note: '' }); };
  track.onended = () => { if (stream === mine && (state.phase === 'on' || state.phase === 'paused')) { hold(); closeMicrophone(); set({ phase: 'paused', note: t('The microphone was turned off. Tap Resume to go on.') }); void goOnOutside(); } };
  audio = new AudioContext();
  void audio.resume();
  analyser = audio.createAnalyser();
  audio.createMediaStreamSource(stream).connect(analyser);
}
function closeMicrophone() {
  stream?.getTracks().forEach((track) => track.stop());
  void audio?.close();
  stream = audio = analyser = undefined;
}

function beginPart() {
  const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((type) => MediaRecorder.isTypeSupported(type));
  const next = new MediaRecorder(stream!, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
  const part: Part = { number: 0, type: '', chunks: [], size: 0, sent: 0, closed: false };
  next.ondataavailable = (e) => {
    if (e.data.size) {
      if (!part.number) { part.number = ++count; part.type = /mp4|ogg/.exec(next.mimeType || e.data.type)?.[0] ?? 'webm'; parts.push(part); }
      part.chunks.push(e.data);
      part.size += e.data.size;
      void upload();
    }
    // Timers can be held up when the screen is off. This is not.
    if (recorder === next) cut();
  };
  next.onstop = () => { part.closed = true; void upload(); };
  next.start(PIECE);
  recorder = next;
  partBegan = Date.now();
}
/** Goes on in a new part when this one is long enough, if possible while nobody talks. The new one starts first, so no word is lost. */
function cut() {
  if (state.phase !== 'on' || !stream) return;
  const age = Date.now() - partBegan;
  const quiet = loudness.length > 8 && Math.max(...loudness.slice(-3)) < Math.max(0.01, [...loudness].sort((a, b) => a - b)[Math.floor(loudness.length / 5)] * 1.5);
  if (age < PART || (!quiet && age < LONGEST_PART)) return;
  const old = recorder;
  beginPart();
  if (old && old.state !== 'inactive') old.stop();
}
/** Time stands still, and what was recorded is finished as a part. */
function hold() {
  before += since ? Date.now() - since : 0;
  since = 0;
  level = 0;
}

const samples = new Float32Array(2048);
function measure() {
  if (!analyser || state.phase !== 'on') return;
  analyser.getFloatTimeDomainData(samples);
  const now = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
  level = Math.min(1, now * 8);
  loudness = [...loudness.slice(-120), now];
  cut();
}

/** Then the screen may go off. In a browser it has to stay on. */
let shown = isApple;
async function goOnOutside() {
  if (!isAndroid) return;
  const { id, title } = state;
  try {
    await outside.show({ channel: t('Recording'), title, text: state.phase === 'paused' ? t('Paused') : t('Is being recorded') });
    shown = true;
    // It can have ended while Android asked something.
    if (state.id !== id) return stopOutside();
    void awake?.release().catch(() => {});
  } catch { /* then the screen has to stay on */ }
}
function stopOutside() {
  if (isApple) return void outside.stop().catch(() => {});
  if (isAndroid) void outside.hide().catch(() => {});
  shown = false;
}

async function stayAwake() {
  if (shown || document.visibilityState !== 'visible' || state.phase !== 'on') return;
  awake = await navigator.wakeLock?.request('screen').catch(() => undefined);
}
document.addEventListener('visibilitychange', () => void stayAwake());
// Leaving would lose the last seconds, or more without a connection.
addEventListener('beforeunload', (e) => { if (state.phase !== 'idle') e.preventDefault(); });
onSignedOut(() => { if (state.phase !== 'idle') end(IDLE); });

/** Releases everything. What did arrive on the server stays there. */
function end(next: Recorder) {
  const last = recorder;
  recorder = undefined;
  if (last && last.state !== 'inactive') { last.ondataavailable = last.onstop = null; last.stop(); }
  clearInterval(timer);
  closeMicrophone();
  void awake?.release().catch(() => {});
  parts = [];
  awake = undefined;
  stopOutside();
  loudness = [];
  hold();
  set(next);
}

let wake: (() => void) | undefined;
addEventListener('online', () => wake?.());
/** Does it until it worked. Only a refusal by the server ends it. */
async function patiently<T>(id: string, action: () => Promise<T>): Promise<T | undefined> {
  for (let pause = 1000; ; pause = Math.min(pause * 2, 15_000)) {
    if (state.id !== id) return;
    try {
      const result = await action();
      if (state.id !== id) return;
      if (state.note === waiting()) set({ note: '' });
      return result;
    } catch (e) {
      if (state.id !== id) return;
      const { offline, status, message } = e as ApiError;
      if (!offline && status < 500 && status !== 429) return void end({ ...IDLE, error: message });
      set({ note: waiting() });
      await new Promise<void>((resolve) => { const later = setTimeout(resolve, pause); wake = () => { clearTimeout(later); resolve(); }; });
    }
  }
}
const waiting = () => t('There is no connection. What you record stays on this device until there is one, so do not close the app.');

let uploading: Promise<void> | undefined;
/** Sends what is new, in order. The server says how much it has, so nothing is there twice and nothing is left out. */
const upload = () => (uploading ??= send().finally(() => { uploading = undefined; if (parts.some((p) => p.sent < p.size)) void upload(); }));
async function send() {
  const { id } = state;
  for (;;) {
    parts = parts.filter((p) => !p.closed || p.sent < p.size);
    // A new part begins a moment before the one before it ends.
    const part = parts.find((p) => p.sent < p.size);
    if (!part || state.id !== id) return;
    const form = new FormData();
    form.set('file', new File([new Blob(part.chunks).slice(part.sent, part.sent + 4_000_000)], 'sound'));
    const got = await patiently(id, () => api.post<{ size: number }>(`/meetings/${id}/sound?part=${part.number}&from=${part.sent}&type=${part.type}`, form));
    if (!got) return;
    part.sent = Math.min(got.size, part.size);
  }
}

export async function startRecording(routineId: string, title: string) {
  if (state.phase !== 'idle') return;
  set({ ...IDLE, phase: 'starting', title });
  try {
    if (isApple) await outside.allow().catch(() => { throw new Error(noMicrophone()); });
    else await openMicrophone();
    const { id } = await api.post<{ id: string }>('/meetings', { routineId, title, clientId: newMark() });
    if ((state.phase as string) !== 'starting') throw new Error(t('Try again'));
    count = before = 0;
    parts = [];
    since = Date.now();
    if (isApple) await outside.start({ id, title, address: `${serverOrigin()}/api/v1/meetings/${id}/sound`, token: signedInWith() }).catch(async () => { await api.delete(`/meetings/${id}`).catch(() => {}); throw new Error(noMicrophone()); });
    set({ phase: 'on', id });
    if (isApple) return;
    beginPart();
  } catch (e) {
    end(IDLE);
    throw e;
  }
  timer = setInterval(measure, 250);
  void stayAwake();
  void goOnOutside();
}
export function pauseRecording() {
  if (state.phase !== 'on') return;
  hold();
  // Gives what is there already to the server, because a pause can last.
  if (isApple) void outside.pause().catch(() => {});
  if (recorder?.state === 'recording') { recorder.requestData(); recorder.pause(); }
  void awake?.release().catch(() => {});
  set({ phase: 'paused' });
  void goOnOutside();
}
export async function resumeRecording() {
  if (state.phase !== 'paused') return;
  if (isApple) {
    try { await outside.resume(); } catch { return set({ note: noSound() }); }
  } else if (stream && recorder?.state === 'paused') recorder.resume();
  else {
    try { await openMicrophone(); } catch (e) { set({ note: (e as Error).message }); return; }
    if (state.phase !== 'paused') return closeMicrophone(); // it was ended in the meantime
    beginPart();
  }
  since = Date.now();
  set({ phase: 'on', note: '' });
  void stayAwake();
  void goOnOutside();
}
export async function finishRecording() {
  if (state.phase !== 'on' && state.phase !== 'paused') return;
  hold();
  const { id } = state, last = recorder;
  let length = seconds();
  set({ phase: 'saving', note: '' });
  // The app knows better how long it had the microphone. When it knows nothing any more, the time here is used.
  if (isApple) length = Math.round((await outside.finish().catch(() => undefined))?.seconds ?? length);
  if (last && last.state !== 'inactive') await new Promise<void>((resolve) => { last.addEventListener('stop', () => resolve()); last.stop(); });
  recorder = undefined;
  closeMicrophone();
  void awake?.release().catch(() => {});
  while (parts.length && state.id === id) { await upload(); await new Promise((resolve) => setTimeout(resolve, 30)); }
  if (await patiently(id, () => api.post(`/meetings/${id}/finish`, { seconds: length }))) { end(IDLE); tell(t('Recorded. I write it out now, and tell you when it is ready.')); }
}
/** Nothing is written out or passed on. */
export async function discardRecording() {
  const { id } = state;
  await api.delete(`/meetings/${id}`);
  if (state.id === id) end(IDLE);
}
export const closeError = () => set(IDLE);
