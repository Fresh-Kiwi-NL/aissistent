/** Steps from an empty database to the current one. Never change a step that was released; add a new one. */
export const migrations = [
  `CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, device TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE conversations (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
     unread INTEGER NOT NULL DEFAULT 0, summary TEXT, summary_upto INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE runs (
     id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     status TEXT NOT NULL, model TEXT NOT NULL, system TEXT NOT NULL, tools TEXT NOT NULL, source TEXT NOT NULL,
     steps INTEGER NOT NULL DEFAULT 0, error TEXT, input_tokens INTEGER NOT NULL DEFAULT 0,
     output_tokens INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
   CREATE INDEX runs_conversation ON runs(conversation_id);
   CREATE TABLE messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
     run_id TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE INDEX messages_conversation ON messages(conversation_id, id);
   CREATE TABLE approvals (
     id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, conversation_id TEXT NOT NULL,
     call_key TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE tasks (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL, cron TEXT, run_at TEXT,
     enabled INTEGER NOT NULL DEFAULT 1, last_run_at TEXT, conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL);
   CREATE TABLE policies (tool TEXT PRIMARY KEY, mode TEXT NOT NULL);
   CREATE TABLE connectors (
     id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, url TEXT NOT NULL, token TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, body TEXT NOT NULL);`,
  `CREATE TABLE goals (
     id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '',
     waiting_on TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE TABLE goal_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT, goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
     text TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE skills (name TEXT PRIMARY KEY, description TEXT NOT NULL, instructions TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE TABLE queued_messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, body TEXT NOT NULL);`,
  `ALTER TABLE conversations ADD COLUMN parent_id TEXT REFERENCES conversations(id) ON DELETE CASCADE;
   CREATE INDEX conversations_parent ON conversations(parent_id);
   ALTER TABLE connectors ADD COLUMN oauth TEXT NOT NULL DEFAULT '{}';`,
  `ALTER TABLE conversations ADD COLUMN clipped_upto INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE conversations ADD COLUMN own_model INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE conversations ADD COLUMN page_url TEXT;
   ALTER TABLE conversations ADD COLUMN learned_upto INTEGER NOT NULL DEFAULT 0;
   UPDATE conversations SET learned_upto = coalesce((SELECT max(id) FROM messages WHERE conversation_id = conversations.id), 0);
   CREATE TABLE pending_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, note TEXT NOT NULL);
   ALTER TABLE runs ADD COLUMN chosen TEXT NOT NULL DEFAULT '';
   ALTER TABLE runs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE runs ADD COLUMN retry_at TEXT;
   ALTER TABLE runs ADD COLUMN cost REAL NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN active_since TEXT;
   ALTER TABLE connectors ADD COLUMN tools TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE tasks ADD COLUMN hook TEXT;
   CREATE UNIQUE INDEX tasks_hook ON tasks(hook);
   ALTER TABLE sessions ADD COLUMN id TEXT;
   ALTER TABLE sessions ADD COLUMN last_seen TEXT;
   UPDATE sessions SET id = lower(hex(randomblob(8)));
   DELETE FROM push_subscriptions;
   ALTER TABLE push_subscriptions ADD COLUMN kind TEXT NOT NULL DEFAULT 'web';
   ALTER TABLE push_subscriptions ADD COLUMN session_id TEXT;
   CREATE TABLE sent (client_id TEXT PRIMARY KEY, route TEXT NOT NULL, answer TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE usage (
     day TEXT NOT NULL, model TEXT NOT NULL, source TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
     cost REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, model, source));
   CREATE TABLE file_index (path TEXT PRIMARY KEY, stamp TEXT NOT NULL, copy TEXT NOT NULL, size INTEGER NOT NULL);
   CREATE TABLE file_versions (
     id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, copy TEXT NOT NULL, size INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL);`,
  `ALTER TABLE memories ADD COLUMN conversation_id TEXT;
   ALTER TABLE conversations ADD COLUMN auto_title TEXT;
   ALTER TABLE runs ADD COLUMN told INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE runs ADD COLUMN settled INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE sessions ADD COLUMN person TEXT NOT NULL DEFAULT '';
   ALTER TABLE usage ADD COLUMN cached INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE usage ADD COLUMN written INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE usage ADD COLUMN pictures INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE usage ADD COLUMN seconds INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE deleted (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL, ref TEXT NOT NULL, body TEXT NOT NULL, deleted_at TEXT NOT NULL);
   ALTER TABLE tasks ADD COLUMN own INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN person TEXT NOT NULL DEFAULT '';
   ALTER TABLE sessions ADD COLUMN language TEXT;
   ALTER TABLE tasks ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE memories ADD COLUMN replaced TEXT;
   ALTER TABLE connectors ADD COLUMN prefix TEXT;
   CREATE UNIQUE INDEX connectors_prefix ON connectors(prefix);
   CREATE TABLE unsent_notifications (
     id INTEGER PRIMARY KEY AUTOINCREMENT, endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE, message TEXT NOT NULL,
     tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, created_at INTEGER NOT NULL);`,
  `CREATE TABLE meeting_routines (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL, keep_sound INTEGER NOT NULL DEFAULT 1, targets TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
   CREATE TABLE meetings (
     id TEXT PRIMARY KEY, routine_id TEXT, title TEXT NOT NULL, person TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, folder TEXT NOT NULL,
     sounds TEXT NOT NULL DEFAULT '[]', texts TEXT NOT NULL DEFAULT '[]', notes TEXT, seconds INTEGER NOT NULL DEFAULT 0, deliveries TEXT NOT NULL DEFAULT '[]',
     error TEXT, conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`,
  `ALTER TABLE tasks ADD COLUMN board TEXT;`,
  // A task that stands for a routine of the organization, and whether the user turned it on or off themselves.
  `ALTER TABLE tasks ADD COLUMN shared TEXT;
   ALTER TABLE tasks ADD COLUMN choice INTEGER;`,
  // The language of a task whose result is heard, and the sound of the last time.
  `ALTER TABLE tasks ADD COLUMN spoken TEXT;
   CREATE TABLE sounds (
     task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, message_id INTEGER NOT NULL, voice TEXT NOT NULL, body BLOB NOT NULL, created_at TEXT NOT NULL);`,
];
