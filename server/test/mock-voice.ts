/** Stand-ins for the two kinds of voice service. A test plays the service: it sees what we send and answers by hand. */
import { WebSocketServer, type WebSocket } from 'ws';

export type VoiceCall = {
  url: string; auth: string; sent: any[]; closed: boolean;
  emit: (event: Record<string, unknown>) => void;
  /** Waits until we have sent an event of this type, past the ones already taken. */
  next: (type: string) => Promise<any>;
  hangUp: () => void;
};

export function startVoice(refuse?: (session: any) => string | undefined) {
  const calls: VoiceCall[] = [];
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  server.on('connection', (ws: WebSocket, request) => {
    const taken = new Set<any>();
    const call: VoiceCall = {
      url: request.url!, auth: request.headers.authorization ?? '', sent: [], closed: false,
      emit: (event) => ws.send(JSON.stringify(event)), hangUp: () => ws.close(),
      async next(type) {
        for (let i = 0; i < 300; i++) {
          const found = call.sent.find((e) => e.type === type && !taken.has(e));
          if (found) { taken.add(found); return found; }
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error(`No ${type}. Seen: ${call.sent.map((e) => e.type).join(', ')}`);
      },
    };
    calls.push(call);
    ws.on('close', () => { call.closed = true; });
    ws.on('message', (data) => {
      const event = JSON.parse(String(data));
      call.sent.push(event);
      const problem = event.session && refuse?.(event.session);
      if (problem) { call.emit({ type: 'error', error: { code: 'bad', message: problem } }); return ws.close(); }
      if (event.type === 'session.start') call.emit({ type: 'session.started' });
      if (event.type === 'session.update') { call.emit({ type: 'session.created' }); call.emit({ type: 'session.updated' }); }
    });
  });
  return new Promise<{ url: string; calls: VoiceCall[]; latest: () => VoiceCall; close: () => void }>((resolve) => server.on('listening', () => {
    resolve({
      url: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, calls, latest: () => calls.at(-1)!,
      close: () => { server.clients.forEach((c) => c.terminate()); server.close(); },
    });
  }));
}
