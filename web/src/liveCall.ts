import { liveAddress } from './api';
import { fromServer, t } from './i18n';
// Its name changes with its content, so that no browser or cache in between keeps playing an old version.
import audioThread from './live-audio.js?url&no-inline';

/** Talking live: the microphone goes to the server all the time, and what comes back is played at once. */
export type LiveEvent =
  | { type: 'ready' } | { type: 'conversation'; id: string } | { type: 'caption'; id: string; role: 'user' | 'assistant'; text: string }
  | { type: 'working'; working: boolean } | { type: 'end'; reason: string; error?: boolean }
  | { type: 'outputs'; outputs: Output[]; chosen?: Output }
  | { type: 'hearing'; level: number } | { type: 'speaking'; playing: boolean; level: number };
export type LiveCall = { mute: (muted: boolean) => void; playThrough: (output: Output) => void; close: () => void };

/**
 * Chrome on Android lists these fixed, untranslated names as microphones, but each stands for a microphone and the place where
 * the sound comes out. Opening one moves both. The order is Chrome's own preference when nothing is chosen.
 */
const OUTPUTS = ['Wired headset', 'USB audio', 'Bluetooth headset', 'Speakerphone', 'Headset earpiece'] as const;
export type Output = (typeof OUTPUTS)[number];
const android = /Android/.test(navigator.userAgent);
// Without echo cancellation the assistant would hear, and interrupt, itself.
const openMicrophone = (deviceId?: string) => navigator.mediaDevices.getUserMedia({
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(deviceId && { deviceId: { exact: deviceId } }) },
});

export const canTalkLive = () => !!navigator.mediaDevices?.getUserMedia && 'AudioWorkletNode' in window;

let context: AudioContext | undefined;
/**
 * Phones only allow sound that starts with a tap, so this is called in the tap itself. Not on Android: there an open microphone
 * turns the phone to call sound, and sound that was opened before that stays media sound, which can be silent during a call and
 * which the volume keys then no longer change. Chrome there allows sound after any earlier tap, so it opens after the microphone.
 */
export function unlockLive() {
  if (android) return;
  openSound();
}
function openSound() {
  if (!context || context.state === 'closed') context = new AudioContext({ latencyHint: 'interactive' });
  void context.resume();
}

export function startLive(start: { conversationId?: string; model?: string }, wanted: Output | undefined, on: (e: LiveEvent) => void): LiveCall {
  unlockLive();
  let audio = context;
  context = undefined;
  let stream: MediaStream | undefined;
  let socket: WebSocket | undefined;
  let microphone: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let chosen = wanted;
  let moving: Promise<void> = Promise.resolve();
  let muted = false;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    socket?.close();
    stream?.getTracks().forEach((track) => track.stop());
    navigator.mediaDevices.removeEventListener('devicechange', showOutputs);
    void audio?.close();
  };
  const end = (reason: string, error = true) => { if (!closed) { close(); on({ type: 'end', reason, error }); } };
  const release = (old?: MediaStream) => old?.getTracks().forEach((track) => track.stop());
  const listen = (next: MediaStream) => {
    stream = next;
    source?.disconnect();
    source = audio!.createMediaStreamSource(next);
    source.connect(microphone!);
    next.getAudioTracks()[0].onended = () => { if (stream === next) end(t('The microphone was turned off.')); };
  };

  /** The names are only known once the microphone is allowed. Elsewhere than on Android the device itself has this choice. */
  const findOutputs = async () => {
    if (!android) return [];
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    return OUTPUTS.flatMap((name) => devices.find((d) => d.kind === 'audioinput' && d.label === name) ?? []);
  };
  const showOutputs = async () => {
    const outputs = (await findOutputs()).map((d) => d.label as Output);
    if (closed) return;
    if (chosen && !outputs.includes(chosen)) chosen = undefined; // it was unplugged, and Chrome picks the next one
    on({ type: 'outputs', outputs, chosen: chosen ?? outputs[0] });
  };
  const playThrough = (output: Output) => {
    moving = moving.then(async () => {
      const device = (await findOutputs()).find((d) => d.label === output);
      if (closed || !device || !microphone) return;
      // The new one opens first: with no microphone open at all the phone would leave call sound. Some phones only open one.
      let next = await openMicrophone(device.deviceId).catch(() => undefined);
      if (!next && !closed) {
        const old = stream!;
        stream = undefined;
        release(old);
        next = await openMicrophone(device.deviceId).catch(() => openMicrophone()).catch(() => undefined);
      }
      if (closed) return release(next);
      if (!next) return end(t('The microphone was turned off.'));
      const old = stream;
      listen(next);
      release(old);
      if (next.getAudioTracks()[0].label === output) chosen = output;
    }).then(showOutputs);
  };

  void (async () => {
    try { stream = await openMicrophone(); } catch { return end(t('I cannot use the microphone. Allow it for this app in your browser or phone settings.')); }
    if (closed) return release(stream);
    if (!audio) { openSound(); audio = context!; context = undefined; }
    try { await audio.audioWorklet.addModule(audioThread); } catch { return end(t('Live talking does not work in this browser.')); }
    if (closed) return release(stream);

    const speaker = new AudioWorkletNode(audio, 'speaker', { numberOfInputs: 0, outputChannelCount: [1] });
    speaker.connect(audio.destination);
    microphone = new AudioWorkletNode(audio, 'microphone', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    listen(stream);
    microphone.connect(audio.destination); // it gives no sound, but some browsers only run what is connected
    microphone.port.postMessage({ muted });
    // A phone call or another app can pause the sound.
    const sound = audio;
    sound.onstatechange = () => { if (!closed && sound.state !== 'running') void sound.resume().catch(() => {}); };
    navigator.mediaDevices.addEventListener('devicechange', showOutputs);
    if (wanted) playThrough(wanted); else void showOutputs();

    let ready = false;
    const ws = (socket = new WebSocket(liveAddress()));
    ws.binaryType = 'arraybuffer';
    const send = (message: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
    ws.onopen = () => send({ type: 'start', token: localStorage.getItem('token'), ...start });
    ws.onclose = () => end(t('The connection was lost.'));
    ws.onmessage = ({ data }) => {
      if (closed) return;
      if (data instanceof ArrayBuffer) return speaker.port.postMessage({ sound: data }, [data]);
      const message = JSON.parse(data);
      if (message.type === 'answer') speaker.port.postMessage({ id: message.id ?? '' });
      else if (message.type === 'interrupt') speaker.port.postMessage({ clear: true });
      else if (message.type === 'end') end(message.reason && fromServer(message.reason), !!message.error);
      else {
        if (message.type === 'ready') ready = true;
        on(message);
      }
    };
    speaker.port.onmessage = ({ data }) => {
      if (data.cut) send({ type: 'interrupted', ...data.cut });
      else if (!closed) on({ type: 'speaking', playing: data.playing, level: data.level });
    };
    // A fault on the audio thread is silent, and the screen would go on as if nothing happened.
    speaker.onprocessorerror = microphone.onprocessorerror = () => end(t('Live talking does not work in this browser.'));
    microphone.port.onmessage = ({ data }) => {
      if (closed) return;
      on({ type: 'hearing', level: data.level });
      // On a slow connection old sound is worth less than a prompt answer.
      if (ready && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 96_000) ws.send(data.sound);
    };
  })();
  return { mute: (value) => { muted = value; microphone?.port.postMessage({ muted }); }, playThrough, close };
}
