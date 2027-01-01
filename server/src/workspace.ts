import { closeSync, constants, createReadStream, fstatSync, ftruncateSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs';
import { lstat, opendir } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.ts';
import { at, type Folder, insist, openFolder, removeIn } from './folders.ts';
import { space } from './space.ts';

/**
 * Code in the sandbox shares this folder and can put a link in place of a folder or file at any moment, also
 * between a check and the use. So paths are never followed by name: each folder is opened from the one above it,
 * without following links, and everything happens relative to the opened folder.
 */
const { O_RDONLY, O_WRONLY, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = constants;
/**
 * The folder of a person stands in a place that programs can write in too, next to those of others. So a program can put a
 * link in its place as well, for example to the databases of this server. Nothing is followed there. What is above it, no program can change.
 */
function openRoot() {
  const root = space().workspace;
  if (path.dirname(root) !== config.spacesDir) { const real = realpathSync(root); return openFolder(real, real); }
  try { return openFolder(root, root); } catch (e) {
    console.error('The folder of an account cannot be opened:', (e as NodeJS.ErrnoException).code);
    throw new Error('Your files cannot be reached now. A program may have moved them. Try again in a moment.');
  }
}

/** The parts of a path from a model or client. */
export function partsOf(relative: string) {
  const clean = path.posix.normalize(relative.replace(/^\/(workspace|spaces\/[^/]+)(\/|$)/, '').replace(/^\/+/, '') || '.');
  if (clean === '..' || clean.startsWith('../') || clean.includes('\0')) throw new Error('That path is outside the workspace.');
  return clean.split('/').filter((p) => p && p !== '.');
}

/** Opens the folder that something is in, and passes it on with the last part of the path. */
function inFolder<T>(relative: string, create: boolean, work: (folder: Folder, name: string, clean: string) => T): T {
  const parts = partsOf(relative);
  const last = parts.pop();
  if (!last) throw new Error('Give the path of a file in the workspace.');
  let folder = openRoot();
  try {
    for (const part of parts) {
      const target = at(folder, part);
      if (create) try { mkdirSync(target); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      let next;
      try { next = openFolder(target, path.join(folder.name, part)); } catch (e) {
        throw ['ELOOP', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code!) ? new Error(`${part} is a link or a file, not a folder.`) : new Error(`There is no folder called ${part}.`);
      }
      closeSync(folder.fd);
      folder = next;
    }
    return work(folder, last, [...parts, last].join('/'));
  } finally { closeSync(folder.fd); }
}

function openFile(folder: Folder, name: string, flags: number) {
  let fd;
  try { fd = insist(at(folder, name), flags | O_NOFOLLOW | O_NONBLOCK); } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    throw new Error(code === 'ENOENT' ? `There is no file called ${name}.` : code === 'ELOOP' ? 'That is a link, and links are not followed.' : `${name} cannot be opened (${code}).`);
  }
  const stat = fstatSync(fd);
  if (!stat.isFile()) { closeSync(fd); throw new Error('That is not a file.'); }
  return { fd, size: stat.size };
}

export const readWorkspaceFile = (relative: string): Buffer => inFolder(relative, false, (folder, name) => {
  const { fd, size } = openFile(folder, name, O_RDONLY);
  try {
    if (size > 50 * 1024 * 1024) throw new Error('That file is larger than 50 MB.');
    return readFileSync(fd);
  } finally { closeSync(fd); }
});

/** A file or a part of it, for sending it to the user without holding all of it in memory. */
export const openWorkspaceFile = (relative: string) => inFolder(relative, false, (folder, name) => {
  const { fd, size } = openFile(folder, name, O_RDONLY);
  return { size, read: (start: number, end: number) => createReadStream('', { fd, start, end }), close: () => closeSync(fd) };
});

export const writeWorkspaceFile = (relative: string, content: string | Buffer) => inFolder(relative, true, (folder, name, clean) => {
  const { fd } = openFile(folder, name, O_WRONLY | O_CREAT);
  try {
    ftruncateSync(fd);
    writeFileSync(fd, content);
  } finally { closeSync(fd); }
  return clean;
});

/**
 * Adds a piece to a file that comes in bit by bit, such as a recording that is still going on. "from" is where the piece begins, so one that
 * is sent again changes nothing. Returns how much of the file is there.
 */
export const addToWorkspaceFile = (relative: string, from: number, content: Buffer) => inFolder(relative, true, (folder, name) => {
  const { fd, size } = openFile(folder, name, O_WRONLY | O_CREAT);
  try {
    const rest = from > size ? undefined : content.subarray(size - from);
    for (let done = 0; rest && done < rest.length;) done += writeSync(fd, rest, done, rest.length - done, size + done);
    return size + (rest?.length ?? 0);
  } finally { closeSync(fd); }
});

export async function deleteWorkspaceFile(relative: string) {
  if (!partsOf(relative).length) throw new Error('The workspace itself cannot be deleted.');
  const { folder, name } = inFolder(relative, false, (inside, last) => ({ folder: openFolder(at(inside, '.'), inside.name), name: last }));
  try { await removeIn(folder, name); } finally { closeSync(folder.fd); }
}

type Found = { path: string; size: number; modifiedAt: string; stamp: string };
/** Folders that tools fill with thousands of files, which nobody wants in a list or back from the past. */
const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);
/** A program can make folders without end, inside each other or next to each other. Looking into all of them would take the server down for everyone. */
const MOST = { files: 50_000, entries: 200_000, depth: 100 };
/** Every file, with a stamp that changes when its content does. The change time cannot be set by a program. "closed" are the folders we could not look into, and an empty one says that there was too much to see everything. */
export async function walkWorkspace() {
  const files: Found[] = [];
  const closed: string[] = [];
  let left = MOST.entries;
  const walk = async (folder: Folder, prefix: string, depth: number): Promise<void> => {
    try {
      const names: string[] = [], folders: string[] = [];
      for await (const entry of await opendir(at(folder, '.'), { bufferSize: 500 })) {
        if (left-- <= 0) break;
        if (entry.isFile()) names.push(entry.name); else if (entry.isDirectory() && !SKIP.has(entry.name)) folders.push(entry.name);
      }
      for (let i = 0; i < names.length && files.length < MOST.files; i += 200) {
        await Promise.all(names.slice(i, i + 200).map(async (name) => {
          const stat = await lstat(at(folder, name)).catch(() => undefined);
          if (stat?.isFile()) files.push({ path: prefix + name, size: stat.size, modifiedAt: stat.mtime.toISOString(), stamp: `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` });
        }));
      }
      for (const name of folders) {
        if (left <= 0 || files.length >= MOST.files) break;
        if (depth >= MOST.depth) { closed.push(`${prefix}${name}/`); continue; }
        let inner;
        try { inner = openFolder(at(folder, name), path.join(folder.name, name)); } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') closed.push(`${prefix}${name}/`);
          continue;
        }
        await walk(inner, `${prefix}${name}/`, depth + 1);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') closed.push(prefix);
    } finally { closeSync(folder.fd); }
  };
  await walk(openRoot(), '', 0);
  if (left <= 0 || files.length >= MOST.files) closed.push('');
  return { files, closed };
}

export const listWorkspace = async (limit = 5000) => (await walkWorkspace()).files
  .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, limit)
  .map(({ stamp: _stamp, ...file }) => file);

/** Picks a name that is not taken yet, so an upload never replaces another file. */
export function saveUpload(name: string, content: Buffer, folder = 'uploads') {
  const clean = path.basename(name).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '') || 'file';
  const parsed = path.parse(clean);
  // File systems refuse names above 255 bytes, and one character can take four.
  const [stem, ext] = [[...parsed.name].slice(0, 50).join(''), [...parsed.ext].slice(0, 10).join('')];
  for (let i = 0; ; i++) {
    const candidate = `${folder}/${stem}${i ? `-${i}` : ''}${ext}`;
    const taken = inFolder(candidate, true, (inside, last) => !!lstatSync(at(inside, last), { throwIfNoEntry: false }));
    if (!taken) return writeWorkspaceFile(candidate, content);
  }
}
