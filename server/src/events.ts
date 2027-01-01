import { perSpace } from './space.ts';

/** In-process event bus. Each connected client gets every event over one stream. */
export type AppEvent =
  | { type: 'conversation'; id: string }
  | { type: 'conversation.deleted'; id: string }
  | { type: 'message'; conversationId: string; message: unknown }
  | { type: 'messages.removed'; conversationId: string; /** This message and all later ones are gone. */ from: number }
  | { type: 'delta'; conversationId: string; kind: 'text' | 'thinking'; offset: number; text: string }
  | { type: 'run'; conversationId: string; runId: string; status: string; error?: string | null; retryAt?: string | null }
  | { type: 'approvals' }
  | { type: 'tasks' }
  | { type: 'memories' }
  | { type: 'goals' }
  | { type: 'meetings' }
  | { type: 'skills' }
  /** The settings, the role of this person or something about the organization changed. */
  | { type: 'settings' };

const listeners = perSpace(() => new Set<(event: AppEvent) => void>());
export const publish = (event: AppEvent) => listeners().forEach((listener) => listener(event));
/** Hears every event, for parts of the server itself. */
export const listen = (listener: (event: AppEvent) => void) => {
  const own = listeners();
  own.add(listener);
  return () => { own.delete(listener); };
};
/** Which devices have the app on screen. Clients close their stream when they go to the background. */
const watching = perSpace(() => new Map<symbol, string>());
export const watchingDevices = () => new Set(watching().values());
export const subscribe = (device: string, listener: (event: AppEvent) => void) => {
  const key = Symbol();
  const own = watching();
  own.set(key, device);
  const stop = listen(listener);
  return () => { own.delete(key); stop(); };
};
