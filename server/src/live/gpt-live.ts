import { connect, pieces, type LiveDriver, type Start } from './driver.ts';

type Role = 'user' | 'assistant';
const OVERLAP_MS = 1500;

/**
 * OpenAI's GPT-Live. It listens while it talks and decides itself when to speak, so there are no turns
 * to manage here. It hands work over without saying what the work is: that follows from the transcript.
 */
export function gptLive({ target, instructions, voice, on }: Start): LiveDriver {
  /** The latest turn of each side. They can overlap, because both can talk at once. */
  const turns: Partial<Record<Role, { id: string; text: string; at: number; finish?: ReturnType<typeof setTimeout> }>> = {};
  let count = 0;
  let problem = '';
  let started = false;
  const heard = (role: Role, delta: string) => {
    const other = role === 'user' ? 'assistant' : 'user';
    let turn = turns[role];
    // A short "yes" in between does not cut the sentence of the other in two.
    if (!turn || (turn.finish && Date.now() - turn.at > OVERLAP_MS)) {
      if (!delta.trim()) return;
      if (turn) finish(role);
      turn = turns[role] = { id: `t${++count}`, text: '', at: 0 };
    }
    clearTimeout(turn.finish);
    turn.finish = undefined;
    turn.text += delta;
    turn.at = Date.now();
    on.activity();
    on.turn(turn.id, role, turn.text, false);
    const before = turns[other];
    if (before && !before.finish) before.finish = setTimeout(() => finish(other), OVERLAP_MS);
  };
  const finish = (role: Role) => {
    const turn = turns[role];
    if (!turn) return;
    clearTimeout(turn.finish);
    delete turns[role];
    on.turn(turn.id, role, turn.text, true);
  };
  const socket = connect(target.url, target.key, {
    open: () => socket.send({
      type: 'session.start',
      session: {
        model: target.model, instructions, audio: { format: { type: 'audio/pcm', rate: 24000 }, ...(voice ? { output: { voice } } : {}) },
        // Quick work is answered at once. Only when it takes longer does the voice say that it is busy.
        delegation: { type: 'client', acknowledgement_delay_ms: 800 }, store: false,
      },
    }),
    event: (e) => {
      if (e.type === 'session.started') { started = true; on.ready(); }
      else if (e.type === 'session.output_audio.delta') on.audio(Buffer.from(e.delta, 'base64'));
      else if (e.type === 'session.input_transcript.delta') heard('user', e.delta);
      else if (e.type === 'session.output_transcript.delta') heard('assistant', e.delta);
      else if (e.type === 'session.delegation.created') on.delegate(e.delegation.id);
      else if (e.type === 'error') {
        console.error('Live voice:', e.error?.code, e.error?.message);
        problem = e.error?.message ?? '';
        if (!started) { socket.close(); on.end(problem || 'The live model did not start.'); }
      } else if (e.type === 'session.closed') {
        socket.close();
        on.end(e.reason === 'expired' ? 'This live conversation reached its maximum length.' : e.reason === 'content' ? 'The voice service ended the conversation because of its content rules.' : 'The voice service ended the conversation.');
      }
    },
    close: (reason) => on.end(reason || problem || 'The connection to the voice service was lost.'),
  });
  return {
    audio: (sound) => socket.send({ type: 'session.input_audio.append', audio: sound.toString('base64') }),
    interrupted: () => {},
    result: (refs, text) => {
      // One message holds 500 tokens. The details go first, silently, and the beginning is what it tells.
      const [first = 'Done.', ...rest] = pieces(text, 1200);
      const delegation_id = refs.at(-1) ?? null;
      for (const content of rest.slice(0, 5)) socket.send({ type: 'session.thinking.append', delegation_id, content });
      socket.send({ type: 'session.commentary.append', delegation_id, content: first });
    },
    close: () => { finish('user'); finish('assistant'); socket.send({ type: 'session.close' }); socket.close(); },
  };
}
