import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { copyFolder, removeFolderNow } from './folders.ts';
import { config } from './config.ts';
import { migrations } from './migrations.ts';
import { addSpace, setStandard, space, type Space } from './space.ts';
import type { Message, RunSource, RunStatus, ToolSpec } from './types.ts';

/** Without capitals and accents, so a search for "cafe" finds "Café". */
export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

class Newer extends Error {}
/** Opens a database and brings it up to date. */
export function openDatabase(file: string, steps = migrations) {
  mkdirSync(path.dirname(file), { recursive: true });
  let db = new DatabaseSync(file);
  const versionOf = (one: DatabaseSync) => (one.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (versionOf(db) > steps.length) {
    // Someone went back to older code. With PUT_BACK_COPY the copy from before the update takes its place, and the newer one is kept beside it.
    db.close();
    const copy = readdirSync(path.dirname(file)).map((name) => path.join(path.dirname(file), name)).find((name) => name.startsWith(`${file}.before-v`) && !name.endsWith('.new'));
    const old = copy && process.env.PUT_BACK_COPY === '1' && new DatabaseSync(copy, { readOnly: true });
    const fits = old && versionOf(old) <= steps.length;
    if (old) old.close();
    if (!fits) throw new Newer(`${file} was made by a newer version of Aissistent. Update the code, or put back the copy from before the update (see Maintenance in the README).`);
    for (const end of ['-wal', '-shm', '']) if (existsSync(file + end)) renameSync(file + end, `${file}.newer${end}`);
    copyFileSync(copy!, file);
    console.log(`The copy from before the update was put back: ${file}`);
    db = new DatabaseSync(file);
  }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.function('fold', { deterministic: true }, (text) => fold(String(text ?? '')));
  const version = versionOf(db);
  if (version && version < steps.length) {
    // A way back in case an update goes wrong. The README says how to use it.
    const copy = `${file}.before-v${steps.length}`;
    rmSync(`${copy}.new`, { force: true }); // from an attempt that did not finish
    db.prepare('VACUUM INTO ?').run(`${copy}.new`);
    // Only the latest copy is kept, so there is no doubt about which one to put back. The older one goes once this one is complete.
    const folder = path.dirname(file);
    for (const name of readdirSync(folder)) if (name.startsWith(`${path.basename(file)}.before-v`) && !name.endsWith('.new')) rmSync(path.join(folder, name));
    renameSync(`${copy}.new`, copy);
  }
  for (let i = version; i < steps.length; i++) db.exec(`BEGIN; ${steps[i]} PRAGMA user_version = ${i + 1}; COMMIT;`);
  return db;
}

/** For a database that the server cannot do without. */
export const needed = (file: string, steps = migrations) => { try { return openDatabase(file, steps); } catch (e) { if (!(e instanceof Newer)) throw e; console.error(e.message); process.exit(1); } };

export const now = () => new Date().toISOString();
export const all = <T>(sql: string, ...params: SQLInputValue[]) => space().db.prepare(sql).all(...params) as T[];
export const get = <T>(sql: string, ...params: SQLInputValue[]) => space().db.prepare(sql).get(...params) as T | undefined;
export const exec = (sql: string, ...params: SQLInputValue[]) => space().db.prepare(sql).run(...params);

/** Settings of the account whose space this is. */
export const kv = {
  get: (key: string) => get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value,
  set: (key: string, value: string) =>
    exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value),
};

/** The account of whoever runs the server. It was the only one before there were accounts, so its things are where they always were. */
export const OWNER = 'owner';
export const primary: Space = { id: OWNER, db: needed(config.dbPath), workspace: config.workspace, versions: path.join(path.dirname(config.dbPath), 'versions') };
addSpace(primary);
setStandard(primary);
export const newFolder = () => randomBytes(24).toString('hex');
if (config.spacesDir) {
  let folder = kv.get('folder');
  // The programs of all accounts run in one container, so nobody's files can stay in a place that everyone knows.
  if (!folder) try {
    // The name is kept before the copy starts. A copy that was cut off is cleared away, and starts over.
    const next = kv.get('nextFolder') ?? newFolder();
    kv.set('nextFolder', next);
    const target = path.join(config.spacesDir, next);
    mkdirSync(config.spacesDir, { recursive: true });
    removeFolderNow(target);
    if (existsSync(config.workspace)) copyFolder(config.workspace, target);
    kv.set('folder', folder = next);
  } catch (e) {
    try { removeFolderNow(path.join(config.spacesDir, kv.get('nextFolder')!)); } catch { /* the next start tries again */ }
    console.error(`Your files could not be moved to ${config.spacesDir}: ${(e as Error).message}. They stay in ${config.workspace} and everything else works, but programs cannot run until this is solved and the server starts again.`);
  }
  if (folder) primary.workspace = path.join(config.spacesDir, folder);
}
mkdirSync(primary.workspace, { recursive: true });
mkdirSync(primary.versions, { recursive: true });

export type ConversationRow = {
  id: string; title: string; model: string; created_at: string; updated_at: string; unread: number;
  summary: string | null; summary_upto: number;
  /** Up to this message the conversation was searched for facts to remember. */
  learned_upto: number;
  /** Set on the conversation of a helper: the conversation it works for. */
  parent_id: string | null;
  /** Long tool results up to this message are sent to the model in a shortened form. */
  clipped_upto: number;
  /** The title that the assistant gave it. When the title is another one, the user chose it. */
  auto_title: string | null;
};
export type RunRow = {
  id: string; conversation_id: string; status: RunStatus; model: string; system: string; tools: string;
  /** The model that the conversation had. "model" differs from it when the second model took over. */
  chosen: string;
  source: RunSource; steps: number; created_at: string;
  /** Why it stopped, or while it is running: why it has to wait. */
  error: string | null;
  /** The user got the plain text of this one-time task, because the model could not be used. */
  told: number;
  /** The user said they are done with this reminder. */
  settled: number;
  /** Failed tries of the current step, and when the next one starts. */
  attempts: number; retry_at: string | null;
};
export type MessageRow = { id: number; conversation_id: string; run_id: string | null; body: string; created_at: string };
export type ApprovalRow = {
  id: string; run_id: string; conversation_id: string; call_key: string; tool: string; args: string;
  status: 'pending' | 'approved' | 'denied' | 'expired'; created_at: string;
};
export type TaskRow = {
  id: string; title: string; instructions: string; cron: string | null; run_at: string | null; enabled: number;
  last_run_at: string | null; conversation_id: string | null; created_at: string;
  /** When it was last switched on or changed. Moments before this were not missed. */
  active_since: string | null;
  /** Secret part of the address that starts this task, for tasks that react to something outside. */
  hook: string | null;
  /** The user wrote it, or gave every address that is in it. */
  own: number;
  /** Only worth a notification when there is something to tell, such as with a price it keeps an eye on. */
  quiet: number;
  /** Who it is for. Empty for everyone in the home. */
  person: string;
  /** The routine of the organization that this stands for. */
  shared: string | null;
  /** Whether the user turned that routine on or off themselves. Empty when they left it as the organization set it. */
  choice: number | null;
  /** The page that it keeps up to date, as JSON. Null for an ordinary task. See dashboards.ts. */
  board: string | null;
  /** The language in which the result is read aloud. Null for a task that is only read on the screen. See updates.ts. */
  spoken: string | null;
};
export type MemoryRow = { id: number; text: string; created_at: string; /** What it said before, when the assistant corrected it by itself. */ replaced: string | null };
export type ConnectorRow = { id: string; name: string; url: string; token: string; enabled: number; oauth: string; /** The tools it had the last time it answered. */ tools: string; /** Its tools are called "prefix__tool". No two connectors ever share one. */ prefix: string };

export const getConversation = (id: string) => get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', id);
export const getRun = (id: string) => get<RunRow>('SELECT * FROM runs WHERE id = ?', id);
export const activeRun = (conversationId: string) =>
  get<RunRow>(`SELECT * FROM runs WHERE conversation_id = ? AND status IN ('running','waiting')`, conversationId);
export const runTools = (run: RunRow) => JSON.parse(run.tools) as ToolSpec[];

export const messageRows = (conversationId: string, afterId = 0) =>
  all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id', conversationId, afterId);

export function addMessage(conversationId: string, runId: string | null, body: Message) {
  const at = now();
  const { lastInsertRowid } = exec(
    'INSERT INTO messages (conversation_id, run_id, body, created_at) VALUES (?, ?, ?, ?)',
    conversationId, runId, JSON.stringify(body), at);
  exec('UPDATE conversations SET updated_at = ? WHERE id = ?', at, conversationId);
  return publicMessage({ id: Number(lastInsertRowid), conversation_id: conversationId, run_id: runId, body: JSON.stringify(body), created_at: at });
}

/** What clients see: everything except the provider's raw turn data. */
export function publicMessage(row: MessageRow) {
  const { raw: _raw, ...body } = JSON.parse(row.body);
  return { id: row.id, createdAt: row.created_at, runId: row.run_id, ...body };
}

const LIST_RESULT = 1500;
/** For lists: long tool results are shortened. The complete one is at /messages/:id. */
export function listedMessage(row: MessageRow) {
  const message = publicMessage(row);
  return message.role === 'tool' && message.result.length > LIST_RESULT
    ? { ...message, result: message.result.slice(0, LIST_RESULT), clipped: true } : message;
}

/** One page of a conversation, oldest first. A page never starts with the result of a call that is not on it. */
export function messagePage(conversationId: string, limit: number, before = Number.MAX_SAFE_INTEGER) {
  const rows = all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?', conversationId, before, limit).reverse();
  while (rows.length && JSON.parse(rows[0].body).role === 'tool') {
    const [earlier] = all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT 1', conversationId, rows[0].id);
    if (!earlier) break;
    rows.unshift(earlier);
  }
  const more = !!rows.length && !!get('SELECT 1 FROM messages WHERE conversation_id = ? AND id < ? LIMIT 1', conversationId, rows[0].id);
  return { messages: rows.map(listedMessage), more };
}
