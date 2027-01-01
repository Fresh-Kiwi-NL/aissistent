import { config } from './config.ts';

/** Turns a recording into text with any server that offers OpenAI's transcription API. */
export async function transcribe(audio: File) {
  const form = new FormData();
  form.set('model', config.speechModel);
  form.set('response_format', 'json');
  // Services recognise the format by the extension of the file name.
  const extension = /mp4|m4a|aac/.test(audio.type) ? 'mp4' : /ogg/.test(audio.type) ? 'ogg' : /wav/.test(audio.type) ? 'wav' : 'webm';
  form.set('file', audio, `speech.${extension}`);
  const response = await fetch(`${config.speechUrl.replace(/\/$/, '')}/audio/transcriptions`, {
    method: 'POST', body: form, signal: AbortSignal.timeout(60_000),
    headers: config.speechKey ? { authorization: `Bearer ${config.speechKey}` } : {},
  });
  const result = await response.json().catch(() => null) as { text?: string; error?: { message?: string } } | null;
  if (!response.ok || typeof result?.text !== 'string') throw new Error(`Your speech could not be turned into text: ${result?.error?.message ?? `status ${response.status}`}`);
  return result.text.trim();
}
