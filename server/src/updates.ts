import { can } from './accounts.ts';
import { all, exec, get, now, type RunRow, type TaskRow } from './db.ts';
import { languageName, say, shownLanguage } from './languages.ts';
import { canRead, readAloud, readerModel, readVoice } from './live/reader.ts';
import { isNothing } from './prompt.ts';
import type { Message } from './types.ts';
import { monthlyStop, overBackgroundLimit, recordUsage } from './usage.ts';

/**
 * A spoken update is a task of which the result is heard: the column "spoken" has the language it is in. The sound is made as soon as
 * the text is there, so that it plays at once when the user taps the notification. Without a voice service, or when that fails, the
 * app reads the same text with the voice of the device.
 */
const MAX = 8000;
/** The last run of this task that had something to say, and what that was. */
function latest(task: TaskRow) {
  if (!task.conversation_id) return undefined;
  return all<{ id: number; body: string; created_at: string }>(
    `SELECT m.id, m.body, m.created_at FROM messages m JOIN runs r ON r.id = m.run_id WHERE m.conversation_id = ? AND r.source = 'task' AND r.status = 'done' ORDER BY m.id DESC LIMIT 20`, task.conversation_id,
  ).map((row) => ({ ...row, message: JSON.parse(row.body) as Message })).flatMap(({ id, created_at, message: m }) =>
    (m.role === 'assistant' && m.text.trim() && !m.toolCalls.length && !isNothing(m.text) ? [{ id, at: created_at, text: m.text.trim() }] : []))[0];
}

/** What is being made now, and what could not be made, by message and voice. */
const making = new Map<string, Promise<Buffer>>(), failed = new Set<string>();
async function make(task: TaskRow, messageId: number, text: string, voice: string, key: string) {
  try {
    const { sound, seconds } = await readAloud(text.slice(0, MAX), languageName(task.spoken!)!, voice);
    recordUsage({ model: readerModel(), source: 'aloud' }, { seconds });
    // The task can be deleted in the meantime. Only the last one is kept.
    if (get('SELECT 1 FROM tasks WHERE id = ?', task.id)) exec('INSERT OR REPLACE INTO sounds (task_id, message_id, voice, body, created_at) VALUES (?, ?, ?, ?, ?)', task.id, messageId, voice, sound, now());
    return sound;
  } catch (error) {
    failed.add(key);
    console.error(`The update "${task.title}" has no sound:`, (error as Error).message);
    throw error;
  } finally { making.delete(key); }
}
/** The sound of the last update, made now when it is not there yet. Undefined when there is none, and the device has to read. */
export async function soundOf(task: TaskRow, /** Nobody asked for it at this moment. */ ahead = false): Promise<Buffer | undefined> {
  const update = latest(task);
  if (!task.spoken || !update) return undefined;
  const voice = readVoice(), key = `${task.id} ${update.id} ${voice}`;
  const kept = get<{ body: Uint8Array }>('SELECT body FROM sounds WHERE task_id = ? AND message_id = ? AND voice = ?', task.id, update.id, voice);
  if (kept) return Buffer.from(kept.body);
  if (!making.has(key)) {
    if (!canRead || !can('voice') || failed.has(key) || monthlyStop() || (ahead && overBackgroundLimit('task'))) return undefined;
    making.set(key, make(task, update.id, update.text, voice, key));
  }
  return making.get(key)!.catch(() => undefined);
}

/** What the page of an update shows. */
export function publicUpdate(task: TaskRow) {
  const update = latest(task);
  const run = task.conversation_id ? get<RunRow>(`SELECT * FROM runs WHERE conversation_id = ? AND source = 'task' ORDER BY rowid DESC LIMIT 1`, task.conversation_id) : undefined;
  const state = run?.status === 'running' ? 'making' : run?.status === 'waiting' ? 'waiting' : run?.status === 'error' ? 'failed' : 'ready';
  return {
    id: task.id, title: task.title, language: task.spoken!, state, error: state === 'failed' ? run!.error : null, conversationId: task.conversation_id, /** Another one means that there is something new to hear. */ messageId: update?.id ?? null,
    at: update?.at ?? null, text: update?.text ?? '', voice: readVoice(), sound: canRead && can('voice'),
  };
}

/** A few words, to choose a voice by ear. */
const examples = new Map<string, Promise<Buffer>>();
export function example(voice: string) {
  const language = shownLanguage() ?? 'en', key = `${language} ${voice}`;
  if (!examples.has(key)) {
    const made = readAloud(say('Good morning! This is how I sound when I read your update to you.'), languageName(language)!, voice).then(({ sound, seconds }) => { recordUsage({ model: readerModel(), source: 'aloud' }, { seconds }); return sound; });
    made.catch(() => examples.delete(key));
    examples.set(key, made);
  }
  return examples.get(key)!;
}
