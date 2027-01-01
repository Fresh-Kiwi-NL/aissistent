import WebSocket from 'ws';
import type { LiveTarget } from './settings.ts';

/** 16-bit mono at 24 kHz, in both directions. Every service we connect to accepts it. */
export const BYTES_PER_MS = 48;

export type Handlers = {
  ready: () => void;
  /** Sound to play. The id names the answer it belongs to, when the service tells. */
  audio: (sound: Buffer, id?: string) => void;
  /** What was said so far in one turn. A finished turn can be stored. */
  turn: (id: string, role: 'user' | 'assistant', text: string, done: boolean) => void;
  /** The user started to talk, so what is still waiting to be played has to go. */
  interrupt: () => void;
  activity: () => void;
  /** The voice hands over work. Without a request, the conversation itself says what is wanted. */
  delegate: (ref: string, request?: string) => void;
  end: (error?: string) => void;
};
export type LiveDriver = {
  audio: (sound: Buffer) => void;
  /** The client stopped playing answer "id" after this many milliseconds. */
  interrupted: (id: string, ms: number) => void;
  /** What came out of the work. "refs" are the hand-overs it answers. */
  result: (refs: string[], text: string) => void;
  close: () => void;
};
export type Start = { target: LiveTarget; instructions: string; voice: string; on: Handlers };

export type Socket = { send: (event: Record<string, unknown>) => void; close: () => void };
/** One connection to a voice service. Says why it could not be opened, and reports its end once. */
export function connect(url: string, key: string, on: { open: () => void; event: (event: any) => void; close: (reason: string) => void }): Socket {
  const ws = new WebSocket(url, { headers: key ? { authorization: `Bearer ${key}` } : {}, handshakeTimeout: 15_000, maxPayload: 16 * 1024 * 1024 });
  let ended = false;
  const end = (reason: string) => { if (!ended) { ended = true; on.close(reason); } };
  ws.on('open', on.open);
  ws.on('message', (data) => {
    let event;
    try { event = JSON.parse(String(data)); } catch { return; }
    if (!ended) on.event(event);
  });
  ws.on('unexpected-response', (request, response) => {
    let body = '';
    response.on('data', (d) => { if (body.length < 5000) body += d; });
    response.on('end', () => {
      let message = '';
      try { const { error } = JSON.parse(body); message = typeof error === 'string' ? error : error?.message ?? ''; } catch { /* no reason given */ }
      end(message || `it answered with status ${response.statusCode}.`);
      request.destroy();
    });
  });
  ws.on('error', (e: Error & { code?: string }) => end(e.code && /^(E[A-Z_]+|UND_)/.test(e.code) ? '' : e.message));
  ws.on('close', (_code, reason) => end(String(reason)));
  return {
    send: (event) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event)); },
    close: () => { ended = true; if (ws.readyState === WebSocket.OPEN) ws.close(); else ws.terminate(); },
  };
}

/** Cuts text in parts of at most "size" bytes, at a space where possible. */
export function pieces(text: string, size: number): string[] {
  const parts: string[] = [];
  let part = '';
  for (const word of text.match(/\S+\s*/g) ?? []) {
    for (const bit of Buffer.byteLength(word) > size ? [...word] : [word]) {
      if (part && Buffer.byteLength(part) + Buffer.byteLength(bit) > size) { parts.push(part.trim()); part = ''; }
      part += bit;
    }
  }
  return part.trim() ? [...parts, part.trim()] : parts;
}
