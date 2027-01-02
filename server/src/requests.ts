import { getConnInfo } from '@hono/node-server/conninfo';
import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { can, me } from './accounts.ts';
import { config } from './config.ts';
import { Conflict } from './engine.ts';
import { exec, get, now } from './db.ts';
import type { Permission } from './permissions.ts';

export const bad = (message: string) => new HTTPException(400, { message });
export const missing = () => new HTTPException(404, { message: 'Not found.' });

export type Env = { Variables: { device: string } };
export type Ctx = import('hono').Context<Env>;
/** Routes that take a file, which is not read as a whole first. They look at the rights again once it is there. */
export const isUpload = (c: Ctx) => /\/(files|speech|sound|organization\/picture)$/.test(c.req.path) && /^multipart\//.test(c.req.header('content-type') ?? '');
export async function body(c: Ctx): Promise<Record<string, unknown>> {
  const value = await c.req.json().catch(() => null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad('Send a JSON object.');
  return value as Record<string, unknown>;
}
export function text(value: unknown, name: string, max = 200_000): string {
  if (typeof value !== 'string' || !value.trim()) throw bad(`"${name}" is required.`);
  if (value.length > max) throw bad(`"${name}" is too long.`);
  return value.trim();
}
export const param = (c: Ctx, name = 'id') => c.req.param(name) ?? '';
export const attempt = <T>(action: () => T) => { try { return action(); } catch (e) { throw e instanceof Conflict || e instanceof HTTPException ? e : bad((e as Error).message); } };
/** What an app may say about a task. */
export const taskInput = (input: Record<string, unknown>) => ({
  ...(input.title === undefined ? {} : { title: text(input.title, 'title', 200) }),
  ...(input.instructions === undefined ? {} : { instructions: text(input.instructions, 'instructions', 20_000) }),
  ...(typeof input.cron === 'string' ? { cron: input.cron } : {}), ...(typeof input.at === 'string' ? { at: input.at } : {}),
  ...(input.on_event === true ? { on_event: true } : {}), ...(input.manual === true ? { manual: true } : {}), ...(typeof input.quiet === 'boolean' ? { quiet: input.quiet } : {}), ...(typeof input.spoken === 'string' ? { spoken: input.spoken } : {}), ...(typeof input.person === 'string' ? { person: input.person.trim().slice(0, 40) } : {}),
});
export const number = (value: string | undefined, fallback: number, max: number) => Math.min(max, Math.max(1, Math.floor(Number(value)) || fallback));

/** The address someone signs in from. Only a proxy next to the server may speak for someone else, and only when the owner says there is one. */
export function address(c: Ctx) {
  const peer = getConnInfo(c).remote.address ?? '';
  const near = config.trustProxy && /^(::ffff:)?(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$|^f[cd]/.test(peer);
  return (near && c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()) || peer;
}

export const refused = () => new HTTPException(403, { message: 'Your role does not allow this.' });
/** After waiting for something else, because in that time someone can be turned off or lose the right. */
export const stillMay = (permission?: Permission) => { if (me()?.state !== 'active' || (permission && !can(permission))) throw refused(); };
/** For routes that only some roles may use. One of these permissions is enough. */
export const needs = (...permissions: Permission[]): MiddlewareHandler<Env> => async (_c, next) => { if (!permissions.some(can)) throw refused(); await next(); };

/**
 * Apps can lose the connection after sending and not know if it arrived. When they send the same
 * "clientId" again, they get the first answer and nothing happens twice.
 */
export function once<T extends object>(c: Ctx, input: Record<string, unknown>, work: () => T): T {
  const id = typeof input.clientId === 'string' ? input.clientId.slice(0, 100) : '';
  const known = id && get<{ route: string; answer: string }>('SELECT route, answer FROM sent WHERE client_id = ?', id);
  if (known && known.route !== c.req.path) throw new Conflict('This "clientId" was already used for something else.');
  if (known) return JSON.parse(known.answer);
  const answer = work();
  if (id) {
    exec('INSERT INTO sent (client_id, route, answer, created_at) VALUES (?, ?, ?, ?)', id, c.req.path, JSON.stringify(answer), now());
    exec('DELETE FROM sent WHERE created_at < ?', new Date(Date.now() - 7 * 86_400_000).toISOString());
  }
  return answer;
}
