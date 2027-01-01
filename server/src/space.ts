import { AsyncLocalStorage } from 'node:async_hooks';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Everything the assistant keeps for one account: its own database, files and old versions of files. Code
 * that reads or writes any of it always works in the space that it was started in, and there is no way to
 * name another one. So a mistake in a query can never show something of someone else.
 */
export type Space = { /** The same as the id of the account. */ id: string; db: DatabaseSync; workspace: string; versions: string };

const here = new AsyncLocalStorage<Space>();
let standard: Space | undefined;
/** What is used outside any space. The server turns this off, because there it could only be a mistake. */
export const setStandard = (space?: Space) => { standard = space; };

export function space(): Space {
  const found = here.getStore() ?? standard;
  if (!found) throw new Error('This ran outside the space of an account.');
  return found;
}
export const inSpace = <T>(target: Space, work: () => T): T => here.run(target, work);
/** For what is called later from somewhere else, such as a connection. It works in the space where it was made. */
export function bound<A extends unknown[], R>(work: (...args: A) => R): (...args: A) => R {
  const target = space();
  return (...args) => inSpace(target, () => work(...args));
}

const open = new Map<string, Space>();
export const addSpace = (added: Space) => { open.set(added.id, added); return added; };
export const dropSpace = (id: string) => open.delete(id);
export const spaceOf = (id: string) => open.get(id);
/** Does something for every account. A problem with one does not stop the others. */
export function inEverySpace(work: () => unknown) {
  for (const each of [...open.values()]) {
    const failed = (e: unknown) => console.error(`Account ${each.id}:`, (e as Error).message);
    try { void Promise.resolve(inSpace(each, work)).catch(failed); } catch (e) { failed(e); }
  }
}
/** The first answer that is not empty, from the space it was found in. */
export function findSpace<T>(look: () => T | undefined): { space: Space; found: T } | undefined {
  for (const each of open.values()) {
    const found = inSpace(each, look);
    if (found !== undefined) return { space: each, found };
  }
  return undefined;
}

/** Something kept in memory that belongs to one account. */
export function perSpace<T>(make: () => T): () => T {
  const kept = new WeakMap<Space, T>();
  return () => {
    const key = space();
    if (!kept.has(key)) kept.set(key, make());
    return kept.get(key)!;
  };
}
