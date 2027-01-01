import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, cpSync, existsSync, fchmodSync, fstatSync, lstatSync, opendirSync, openSync, readdirSync, renameSync, rmdirSync, statfsSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants;
const O_PATH = 0o10000000; // Node does not name this one, which only Linux has
/** On Linux an opened folder can be addressed by its number. Elsewhere, only used for development, this falls back to names. */
const byNumber = existsSync('/proc/self/fd');
export type Folder = { fd: number; name: string };
export const at = (folder: Folder, name: string) => (byNumber ? `/proc/self/fd/${folder.fd}/${name}` : path.join(folder.name, name));
/** Code can take away our own access to a file or folder, for example with "chmod -R 644". That is given back. */
export function insist(target: string, flags: number) {
  try { return openSync(target, flags, 0o666); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EACCES') throw e;
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) throw e;
    chmodSync(target, (stat.mode & 0o777) | (stat.isDirectory() ? 0o700 : 0o600));
    return openSync(target, flags, 0o666);
  }
}
export const openFolder = (target: string, name: string): Folder => {
  const folder = { fd: insist(target, O_RDONLY | O_DIRECTORY | O_NOFOLLOW), name };
  // Without the right to enter it, a folder can be listed while nothing in it can be opened.
  if (!(fstatSync(folder.fd).mode & 0o100)) try { fchmodSync(folder.fd, (fstatSync(folder.fd).mode & 0o777) | 0o700); } catch { /* not ours */ }
  return folder;
};
/**
 * Deletes something in an opened folder, without following links. There can be a million files in it, which takes many seconds.
 * So it stops now and then, for whoever asked to let others go first.
 */
function* removing(folder: Folder, name: string): Generator<void> {
  const target = at(folder, name);
  if (!lstatSync(target).isDirectory()) return unlinkSync(target);
  const top = openFolder(target, path.join(folder.name, name));
  let done = 0;
  // A program can make folders inside each other without end. What is deep down is moved up first, and goes in the next round.
  const empty = function* (inside: Folder, depth: number): Generator<void> {
    const list = opendirSync(at(inside, '.'));
    try {
      for (let entry = list.readSync(); entry; entry = list.readSync()) {
        if (++done % 100 === 0) yield;
        const it = at(inside, entry.name);
        if (!lstatSync(it).isDirectory()) { unlinkSync(it); continue; }
        const next = openFolder(it, path.join(inside.name, entry.name));
        try { if (depth < 20) yield* empty(next, depth + 1); else renameSync(it, at(top, `deep-${randomUUID()}`)); } finally { closeSync(next.fd); }
        // What came in meanwhile goes in the next round.
        if (depth < 20) try { rmdirSync(it); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw e; }
      }
    } finally { list.closeSync(); }
  };
  try {
    for (;;) {
      yield* empty(top, 0);
      try { return rmdirSync(target); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw e; }
    }
  } finally { closeSync(top.fd); }
}
export async function removeIn(folder: Folder, name: string) {
  for (const _ of removing(folder, name)) await new Promise((next) => setImmediate(next));
}

/** A program of the assistant can take the rights on its own files away. This gives them back, so everything can be read and copied. Links are left alone. Returns the size. */
function unlock(target: string): number {
  let stat;
  try { stat = lstatSync(target); } catch { return 0; }
  if (stat.isSymbolicLink()) return 0;
  const wanted = (stat.mode & 0o777) | (stat.isDirectory() ? 0o700 : 0o600);
  if ((stat.mode & 0o777) !== wanted) try { chmodSync(target, wanted); } catch { /* not ours */ }
  if (!stat.isDirectory()) return stat.isFile() ? stat.size : 0;
  let size = 0;
  try { for (const name of readdirSync(target)) size += unlock(path.join(target, name)); } catch { /* not ours */ }
  return size;
}

/** The place with the folders of everyone cannot be listed by this server either, so it is opened without asking to read it. */
const above = (folder: string): Folder => { const name = path.dirname(folder); return { fd: openSync(name, (byNumber ? O_PATH : O_RDONLY) | O_DIRECTORY | O_NOFOLLOW), name }; };
const isThere = (folder: string) => !!lstatSync(folder, { throwIfNoEntry: false }); // also a link that leads nowhere
export async function removeFolder(folder: string) {
  if (!isThere(folder)) return;
  const place = above(folder);
  try { await removeIn(place, path.basename(folder)); } finally { closeSync(place.fd); }
}
/** For the start of the server, when nobody waits yet. */
export function removeFolderNow(folder: string) {
  if (!isThere(folder)) return;
  const place = above(folder);
  try { for (const _ of removing(place, path.basename(folder))); } finally { closeSync(place.fd); }
}

export function copyFolder(from: string, to: string) {
  const size = unlock(from);
  const { bavail, bsize } = statfsSync(path.dirname(to));
  if (bavail * bsize < size * 1.05 + 100 * 1024 * 1024) throw new Error(`there is no room for a copy of the files (${Math.ceil(size / 1024 / 1024)} MB)`);
  cpSync(from, to, {
    recursive: true, preserveTimestamps: true, verbatimSymlinks: true,
    filter: (source) => { const stat = lstatSync(source); return stat.isFile() || stat.isDirectory() || stat.isSymbolicLink(); }, // no pipes and sockets
  });
}
