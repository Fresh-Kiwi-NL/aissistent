import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.ts';
import { all, exec, get, now } from './db.ts';
import { perSpace, space } from './space.ts';
import { deleteWorkspaceFile, readWorkspaceFile, walkWorkspace, writeWorkspaceFile } from './workspace.ts';

/**
 * Code from the model can change or delete any file in the workspace without asking. So the last known
 * content of each file is kept outside the workspace, where that code cannot reach, and anything that
 * changes or disappears can be put back for a month.
 */
const store = () => space().versions;
const KEEP_DAYS = 30;
const MAX_FILE = 50 * 1024 * 1024;

type IndexRow = { path: string; stamp: string; copy: string; size: number };
export type Changed = { path: string; size: number };
type VersionRow = { id: number; path: string; copy: string; size: number; reason: 'changed' | 'deleted'; created_at: string };

async function keep(file: string, stamp: string) {
  const copy = randomUUID();
  // Read through the workspace functions, because code there may have put a link in place of the file.
  let content;
  try { content = readWorkspaceFile(file); } catch { return; }
  await writeFile(path.join(store(), copy), content);
  exec('INSERT OR REPLACE INTO file_index (path, stamp, copy, size) VALUES (?, ?, ?, ?)', file, stamp, copy, content.length);
}

/** Whether only something like the permissions of a file changed. */
async function same(row: IndexRow, file: { path: string; size: number }) {
  if (row.size !== file.size) return false;
  try { return readWorkspaceFile(file.path).equals(await readFile(path.join(store(), row.copy))); } catch { return false; }
}

const spaceUsed = () => get<{ n: number }>('SELECT coalesce(sum(size), 0) AS n FROM (SELECT copy, size FROM file_index UNION SELECT copy, size FROM file_versions)')!.n;

/** Compares the workspace with what we know. What changed or disappeared becomes an old version. Returns what is new or changed. */
async function look(): Promise<Changed[]> {
  const changed: Changed[] = [];
  const known = new Map(all<IndexRow>('SELECT * FROM file_index').map((r) => [r.path, r]));
  // Part of the space is only for old versions, or large files would leave no room to bring anything back.
  let room = config.versionBytes * 0.7 - get<{ n: number }>('SELECT coalesce(sum(size), 0) AS n FROM file_index')!.n;
  const older = ({ path: name, copy, size }: IndexRow, reason: VersionRow['reason']) => {
    exec('INSERT INTO file_versions (path, copy, size, reason, created_at) VALUES (?, ?, ?, ?, ?)', name, copy, size, reason, now());
  };
  const { files, closed } = await walkWorkspace();
  // A recording that is still going on changes all the time, and every bit of it would count as an old version.
  const growing = all<{ folder: string }>(`SELECT folder FROM meetings WHERE status = 'recording'`).map((m) => `${m.folder}/`);
  for (const file of files) {
    if (growing.some((folder) => file.path.startsWith(folder))) continue;
    const row = known.get(file.path);
    known.delete(file.path);
    if (row?.stamp === file.stamp) continue;
    if (row && await same(row, file)) { exec('UPDATE file_index SET stamp = ? WHERE path = ?', file.stamp, file.path); continue; }
    changed.push({ path: file.path, size: file.size });
    if (row) { older(row, 'changed'); exec('DELETE FROM file_index WHERE path = ?', file.path); }
    if (file.size > MAX_FILE || file.size > room) continue;
    room -= file.size;
    await keep(file.path, file.stamp);
  }
  for (const row of known.values()) {
    if (closed.some((folder) => row.path.startsWith(folder))) continue; // we cannot tell
    older(row, 'deleted'); exec('DELETE FROM file_index WHERE path = ?', row.path); }
  return changed;
}

async function prune() {
  exec('DELETE FROM file_versions WHERE created_at < ?', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
  // When space runs out the oldest versions go first, so new changes stay covered.
  let total = spaceUsed();
  for (const version of all<VersionRow>('SELECT * FROM file_versions WHERE id < (SELECT max(id) FROM file_versions) ORDER BY id')) {
    if (total < config.versionBytes) break;
    exec('DELETE FROM file_versions WHERE id = ?', version.id);
    total -= version.size;
  }
  const used = new Set(all<{ copy: string }>('SELECT copy FROM file_index UNION SELECT copy FROM file_versions').map((r) => r.copy));
  for (const name of await readdir(store())) if (!used.has(name)) await rm(path.join(store(), name), { force: true });
}

const state = perSpace(() => ({
  turn: Promise.resolve() as Promise<unknown>, program: Promise.resolve() as Promise<unknown>,
  /** What the program that runs now has changed so far. */
  byProgram: undefined as Changed[] | undefined,
}));
/** Two comparisons at the same time would both record the same change. */
function oneByOne<T>(work: () => Promise<T>): Promise<T> {
  const own = state();
  const result = own.turn.then(work);
  own.turn = result.catch(() => {});
  return result;
}

/** Runs something that may change files, and makes sure that what it changes can be brought back. Adds what is new or changed to "changed". */
export const withVersions = <T>(action: () => T | Promise<T>, changed: Changed[] = []): Promise<T> => oneByOne(async () => {
  const before = await look();
  state().byProgram?.push(...before);
  try { return await action(); } finally { changed.push(...await look()); await prune(); }
});

/** The same for a program, which can take minutes. Only one runs at a time, so it is known which one made a file. */
export function withProgram<T>(action: () => Promise<T>, changed: Changed[]): Promise<T> {
  const own = state();
  const result = own.program.then(async () => {
    await oneByOne(async () => { await look(); own.byProgram = changed; });
    try { return await action(); } finally { await oneByOne(async () => { changed.push(...await look()); own.byProgram = undefined; await prune(); }); }
  });
  own.program = result.catch(() => {});
  return result;
}

/** Deletes files without a way back, also what was kept of them. */
export const removeForGood = (paths: string[]) => oneByOne(async () => {
  for (const file of paths) {
    await deleteWorkspaceFile(file).catch(() => {}); // it was gone already
    exec('DELETE FROM file_index WHERE path = ?', file);
    exec('DELETE FROM file_versions WHERE path = ?', file);
  }
  await prune();
});

export const listVersions = () => all<VersionRow>('SELECT * FROM file_versions ORDER BY id DESC LIMIT 200')
  .map((v) => ({ id: v.id, path: v.path, size: v.size, reason: v.reason, createdAt: v.created_at }));

export async function restoreVersion(id: number) {
  const version = get<VersionRow>('SELECT * FROM file_versions WHERE id = ?', id);
  if (!version) return undefined;
  // What is there now becomes an old version in turn.
  const content = await readFile(path.join(store(), version.copy));
  await withVersions(() => writeWorkspaceFile(version.path, content));
  exec('DELETE FROM file_versions WHERE id = ?', id); // it is the file itself again
  return version.path;
}
