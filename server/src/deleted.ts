import type { SQLInputValue } from 'node:sqlite';
import { all, exec, get, now } from './db.ts';
import { publish } from './events.ts';

/**
 * What the user or the assistant deleted, kept for a month so it can be put back. It is taken out of the normal tables,
 * so nothing that reads or searches those can come across it.
 */
const KEEP_DAYS = 30;
export type Kind = 'conversation' | 'memory' | 'goal' | 'task';
/** A dashboard is kept as the task that it is. Only the list calls it by its own name. */
export type ListedKind = Kind | 'dashboard';
type Rows = Record<string, SQLInputValue>[];
/** The rows per table, in the order in which they go back. "tasks" says which ones had their results here. */
type Body = { tables: Record<string, Rows>; tasks?: string[] };
type DeletedRow = { id: number; kind: Kind; label: string; ref: string; body: string; deleted_at: string };

const prune = () => exec('DELETE FROM deleted WHERE deleted_at < ?', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
/** "ref" is the id that it had. */
function put(kind: Kind, label: string, ref: string | number, body: Body) {
  prune();
  exec('INSERT INTO deleted (kind, label, ref, body, deleted_at) VALUES (?, ?, ?, ?, ?)', kind, label, String(ref), JSON.stringify(body), now());
}

/** Call these just before the real thing is deleted. */
export function keepConversation(id: string) {
  const FAMILY = '(SELECT id FROM conversations WHERE id = ? OR parent_id = ?)';
  const conversations = all<Rows[number]>('SELECT * FROM conversations WHERE id = ? OR parent_id = ? ORDER BY parent_id IS NOT NULL', id, id);
  // Work that was going on does not start again by itself when the conversation comes back.
  const runs = all<Rows[number]>(`SELECT * FROM runs WHERE conversation_id IN ${FAMILY} ORDER BY rowid`, id, id).map((r) => (r.status === 'running' || r.status === 'waiting' ? { ...r, status: 'stopped' } : r));
  put('conversation', String(conversations[0].title), id, {
    tables: { conversations, runs, messages: all(`SELECT * FROM messages WHERE conversation_id IN ${FAMILY} ORDER BY id`, id, id) },
    tasks: all<{ id: string }>('SELECT id FROM tasks WHERE conversation_id = ?', id).map((t) => t.id),
  });
}
export const keepMemory = (id: number) => {
  const rows = all<Rows[number]>('SELECT * FROM memories WHERE id = ?', id);
  if (rows.length) put('memory', String(rows[0].text), id, { tables: { memories: rows } });
};
export const keepGoal = (id: number) => {
  const rows = all<Rows[number]>('SELECT * FROM goals WHERE id = ?', id);
  if (rows.length) put('goal', String(rows[0].title), id, { tables: { goals: rows, goal_log: all('SELECT * FROM goal_log WHERE goal_id = ? ORDER BY id', id) } });
};

/** Also how a task was before the assistant changed it. Only the last version counts. */
export const keepTask = (id: string) => {
  const rows = all<Rows[number]>('SELECT * FROM tasks WHERE id = ?', id);
  exec(`DELETE FROM deleted WHERE kind = 'task' AND ref = ?`, id);
  if (rows.length) put('task', String(rows[0].title), id, { tables: { tasks: rows } });
};

export const listDeleted = () => { prune(); return all<Omit<DeletedRow, 'body' | 'kind'> & { kind: ListedKind }>(`SELECT id, CASE WHEN json_extract(body, '$.tables.tasks[0].board') IS NULL THEN kind ELSE 'dashboard' END AS kind, label, ref, deleted_at FROM deleted ORDER BY id DESC`).map((d) => ({ id: d.id, kind: d.kind, ref: d.ref, label: d.label, deletedAt: d.deleted_at })); };
export const deleteForGood = (id: number) => exec('DELETE FROM deleted WHERE id = ?', id).changes > 0;

/** Returns what came back. A task still has to be started. */
export function putBack(id: number): { kind: Kind; ref: string } | undefined {
  const row = get<DeletedRow>('SELECT * FROM deleted WHERE id = ?', id);
  if (!row) return undefined;
  const { tables, tasks = [] } = JSON.parse(row.body) as Body;
  exec('BEGIN');
  try {
    for (const [table, rows] of Object.entries(tables)) for (const values of rows) {
      // A newer version of the app can have more columns, which then get their standard value.
      if (table === 'tasks' && !get('SELECT 1 FROM conversations WHERE id = ?', values.conversation_id)) values.conversation_id = null;
      exec(`INSERT OR ${table === 'tasks' ? 'REPLACE' : 'ABORT'} INTO ${table} (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values).map(() => '?').join(', ')})`, ...Object.values(values));
    }
    for (const task of tasks) exec('UPDATE tasks SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL', tables.conversations[0].id, task);
    exec('DELETE FROM deleted WHERE id = ?', id);
    exec('COMMIT');
  } catch (e) { exec('ROLLBACK'); throw e; }
  if (row.kind === 'conversation') publish({ type: 'conversation', id: String(tables.conversations[0].id) });
  else publish({ type: ({ goal: 'goals', memory: 'memories', task: 'tasks' } as const)[row.kind] });
  return { kind: row.kind, ref: row.ref };
}
