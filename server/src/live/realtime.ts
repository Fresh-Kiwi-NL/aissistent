import { BYTES_PER_MS, connect, type LiveDriver, type Start } from './driver.ts';

const WORK = {
  type: 'function', name: 'work',
  description: 'Hand something over to your own working side, which has all your tools, files, memories and accounts. It answers in the background.',
  parameters: {
    type: 'object', required: ['request'], additionalProperties: false,
    properties: { request: { type: 'string', description: 'What the user wants, in their language, complete enough to understand without having heard the conversation' } },
  },
};

type Answer = { id: string; text: string; bytes: number };

/** OpenAI's Realtime protocol, which OpenRouter, xAI and several self-hosted voice servers speak too. */
export function realtime(start: Start, transcribe = true): LiveDriver {
  const { target, instructions, voice, on } = start;
  const { flavor } = target;
  const format = { type: 'audio/pcm', rate: 24000 };
  // OpenRouter ends the session when a model cannot write out what it hears.
  const writesOut = transcribe && (flavor === 'openai' || flavor === 'other' || (flavor === 'openrouter' && target.model.startsWith('openai/')));
  const vad = { type: flavor === 'openai' ? 'semantic_vad' : 'server_vad', ...(flavor === 'xai' ? {} : { create_response: true, interrupt_response: true }) };

  let fallback: LiveDriver | undefined;
  let started = false;
  let problem = '';
  let responding = false;
  let userTalks = false;
  let wanted = false;
  let current = '';
  let stopped = '';
  /** Answers of which the user may not have heard everything yet. */
  let answers: Answer[] = [];
  const calls = new Map<string, ReturnType<typeof setTimeout>>();

  /** Asks for an answer, but never while one is being made or while the user talks: services refuse that. */
  const respond = () => {
    wanted = true;
    if (responding || userTalks) return;
    wanted = false;
    responding = true;
    socket.send({ type: 'response.create' });
  };
  const item = (value: Record<string, unknown>) => socket.send({ type: 'conversation.item.create', item: value });
  const output = (id: string, text: string) => {
    clearTimeout(calls.get(id));
    calls.delete(id);
    item({ type: 'function_call_output', call_id: id, output: text });
  };
  const answer = (id: string) => {
    let found = answers.find((a) => a.id === id);
    if (!found) answers.push((found = { id, text: '', bytes: 0 }));
    return found;
  };
  const heardAll = () => { for (const a of answers) on.turn(a.id, 'assistant', a.text, true); answers = []; };
  const failed = (reason: string) => {
    if (fallback) return;
    if (!started && writesOut) { socket.close(); fallback = realtime(start, false); return; }
    for (const timer of calls.values()) clearTimeout(timer);
    heardAll();
    on.end(reason || problem || 'The connection to the voice service was lost.');
  };

  const url = new URL(target.url);
  url.searchParams.set('model', target.model);
  const socket = connect(url.href, target.key, {
    open: () => socket.send({
      type: 'session.update',
      session: {
        type: 'realtime', instructions, output_modalities: ['audio'], tools: [WORK], tool_choice: 'auto',
        // xAI keeps these two outside "audio".
        ...(flavor === 'xai' ? { turn_detection: vad, ...(voice ? { voice } : {}) } : {}),
        audio: {
          input: { format, ...(flavor === 'xai' ? {} : { turn_detection: vad }), ...(writesOut ? { transcription: { model: 'gpt-transcribe' } } : {}) },
          output: { format, ...(voice && flavor !== 'xai' ? { voice } : {}) },
        },
      },
    }),
    event: (e) => {
      switch (e.type) {
        case 'session.updated': if (!started) { started = true; on.ready(); } break;
        case 'input_audio_buffer.speech_started':
          userTalks = true;
          stopped = current;
          on.activity();
          on.interrupt();
          break;
        case 'input_audio_buffer.speech_stopped':
          userTalks = false;
          wanted = false; // the answer to what the user just said takes everything new into account
          on.activity();
          break;
        case 'input_audio_buffer.committed':
          heardAll();
          if (writesOut || flavor === 'xai') on.turn(e.item_id, 'user', '', false);
          break;
        case 'conversation.item.input_audio_transcription.updated': on.turn(e.item_id, 'user', e.transcript ?? '', false); break;
        case 'conversation.item.input_audio_transcription.completed': on.turn(e.item_id, 'user', e.transcript ?? '', true); break;
        case 'conversation.item.input_audio_transcription.failed': on.turn(e.item_id, 'user', '', true); break;
        case 'response.created': responding = true; current = e.response?.id ?? ''; break;
        case 'response.done':
          responding = false;
          if (e.response?.status === 'failed') {
            problem = e.response.status_details?.error?.message ?? '';
            console.error('Live voice:', problem);
          }
          if (wanted) respond();
          break;
        case 'response.output_audio.delta': {
          if (e.response_id && e.response_id === stopped) break; // made before the service noticed the interruption
          const sound = Buffer.from(e.delta, 'base64');
          answer(e.item_id).bytes += sound.length;
          on.activity();
          on.audio(sound, e.item_id);
          break;
        }
        case 'response.output_audio_transcript.delta': {
          if (e.response_id && e.response_id === stopped) break;
          const a = answer(e.item_id);
          a.text += e.delta;
          on.turn(a.id, 'assistant', a.text, false);
          break;
        }
        case 'response.function_call_arguments.done': {
          let request = '';
          try { request = String(JSON.parse(e.arguments).request ?? ''); } catch { /* asked again below */ }
          if (!request.trim()) { output(e.call_id, 'Say in "request" what has to be done.'); respond(); break; }
          calls.set(e.call_id, setTimeout(() => {
            output(e.call_id, 'Still working on it. The result comes later by itself; do not ask for it again. If the user does not know yet that this takes a moment, say so in a few words.');
            respond();
          }, 5000));
          on.delegate(e.call_id, request);
          break;
        }
        case 'error': {
          const message = e.error?.message ?? '';
          console.error('Live voice:', e.error?.code, message);
          if (!started) { problem = message; socket.close(); return failed(message); }
          if (e.error?.code === 'conversation_already_has_active_response') wanted = true;
          else if (e.error?.code === 'session_expired') problem = 'This live conversation reached its maximum length.';
          else problem = message;
        }
      }
    },
    close: failed,
  });

  return {
    audio: (sound) => (fallback ? fallback.audio(sound) : socket.send({ type: 'input_audio_buffer.append', audio: sound.toString('base64') })),
    interrupted: (id, ms) => {
      if (fallback) return fallback.interrupted(id, ms);
      const from = answers.findIndex((a) => a.id === id);
      if (from < 0) return;
      // The model has to know what the user did not hear, or it refers to things it never said aloud.
      answers.forEach((a, i) => {
        const length = Math.floor(a.bytes / BYTES_PER_MS);
        const heard = i < from ? length : i > from ? 0 : Math.max(0, Math.min(length, Math.floor(ms)));
        if (heard >= length) return;
        socket.send({ type: 'conversation.item.truncate', item_id: a.id, content_index: 0, audio_end_ms: heard });
        const cut = a.text.slice(0, Math.round(a.text.length * (heard / length)));
        a.text = cut ? `${cut.replace(/\s+\S*$/, '')}…` : '';
      });
      heardAll();
    },
    result: (refs, text) => {
      if (fallback) return fallback.result(refs, text);
      const open = refs.filter((ref) => calls.has(ref));
      open.forEach((ref, i) => output(ref, i ? 'See the other result.' : text));
      if (!open.length) item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `[From your working side, not said by the user. Tell the user what matters in it.]\n${text}` }] });
      respond();
    },
    close: () => {
      for (const timer of calls.values()) clearTimeout(timer);
      if (fallback) return fallback.close();
      heardAll();
      socket.close();
    },
  };
}
