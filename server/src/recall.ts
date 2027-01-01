import { all, fold, get, getConversation, messageRows, type ConversationRow, type MemoryRow, type TaskRow } from './db.ts';
import type { Message } from './types.ts';

/** The words of the user and the assistant. Tool results are left out: they are long and not what was said. */
const spoken = (body: string) => {
  const m = JSON.parse(body) as Message;
  return m.role === 'tool' || (m.role === 'user' && (m.source || m.relayed)) ? '' : m.text;
};

/** Someone who looks for "boiling eggs" also means "boil an egg". Good enough without knowing the language. */
const stem = (word: string) => (word.length < 4 ? word : word.replace(/^(.{3,}?)(ings?|en|ed|es|er|s|e)$/, '$1'));
/** What to look for: first exactly these words, then their beginnings, and at last whatever has most of them. */
function* attempts(query: string) {
  const words = [...new Set(fold(query).split(/[\s,.!?"“”]+/).filter(Boolean))].slice(0, 8);
  const stems = words.map(stem);
  yield { words, least: words.length };
  yield { words: stems, least: words.length };
  if (words.length > 1) yield { words: stems.filter((w) => w.length > 2), least: Math.ceil(words.length / 2) };
}
const hits = (text: string, words: string[]) => words.map(() => `(instr(${text}, ?) > 0)`).join(' + ');
type FoundMessage = { conversation: string; title: string; date: string; messageId: number; who: string; text: string };

/** The latest messages with these words, with the part of the text around them. The names of files that were sent count too. */
export function findMessages(query: string): FoundMessage[] {
  if (!fold(query).trim()) throw new Error('Give at least one word.');
  for (const { words, least } of attempts(query)) {
    if (!words.length) continue;
    const rows = all<{ body: string; created_at: string; id: string; title: string; messageId: number }>(
      `SELECT * FROM (SELECT m.body, m.created_at, m.id AS messageId, c.id, c.title,
         ${hits(`fold(json_extract(m.body, '$.text') || ' ' || coalesce(json_extract(m.body, '$.files'), ''))`, words)} AS hits
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE json_extract(m.body, '$.role') IN ('user', 'assistant') AND json_extract(m.body, '$.source') IS NULL AND json_extract(m.body, '$.relayed') IS NULL AND c.parent_id IS NULL)
       WHERE hits >= ? ORDER BY hits DESC, messageId DESC LIMIT 20`, ...words, least);
    if (rows.length) return rows.map((r) => {
      const message = JSON.parse(r.body) as Message;
      const text = [spoken(r.body), ...((message.role === 'user' && message.files) || []).map((f) => f.name)].filter(Boolean).join(' · ');
      const at = Math.max(0, (words.map((w) => fold(text).indexOf(w)).find((i) => i >= 0) ?? 0) - 150);
      return { conversation: r.id, title: r.title, date: r.created_at, messageId: r.messageId, who: message.role, text: text.slice(at, at + 400) };
    });
  }
  return [];
}
/** Conversations with these words in their name. */
export function findTitles(query: string) {
  for (const { words, least } of attempts(query)) {
    if (!words.length) continue;
    const rows = all<ConversationRow>(`SELECT * FROM conversations WHERE parent_id IS NULL AND ${hits('fold(title)', words)} >= ? ORDER BY ${hits('fold(title)', words)} DESC, updated_at DESC LIMIT 20`, ...words, least, ...words);
    if (rows.length) return rows;
  }
  return [];
}

export function searchConversations(query: string) {
  const messages = findMessages(query);
  const memories: { memory: number; text: string }[] = [];
  for (const { words, least } of attempts(query)) {
    memories.push(...all<MemoryRow>('SELECT * FROM memories').filter((m) => words.length && words.filter((w) => fold(m.text).includes(w)).length >= least).slice(-20).map((m) => ({ memory: m.id, text: m.text })));
    if (memories.length) break;
  }
  const named = findTitles(query).filter((c) => !messages.some((m) => m.conversation === c.id)).slice(0, 5).map((c) => ({ conversation: c.id, title: c.title, date: c.updated_at }));
  const found = [...memories, ...named, ...messages];
  return found.length ? found : 'Nothing found. Try fewer or other words.';
}

export function readConversation(id: string) {
  // Small models make mistakes when they copy a long id. The first part is enough to know which one it is.
  const conversation = getConversation(id) ?? get<ConversationRow>('SELECT * FROM conversations WHERE substr(id, 1, 8) = ?', String(id).slice(0, 8));
  if (!conversation) throw new Error('There is no conversation with that id.');
  const lines = messageRows(conversation.id).flatMap((r) => {
    const text = spoken(r.body);
    return text ? [`[${r.created_at}] ${(JSON.parse(r.body) as Message).role}: ${text.slice(0, 2000)}`] : [];
  });
  return `${conversation.title}${lines.length > 40 ? ` (the last 40 of ${lines.length} messages)` : ''}\n\n${lines.slice(-40).join('\n\n').slice(-28_000)}`;
}

/** Who wrote the last message, when that is known. */
export const speakerIn = (conversationId: string) => {
  const last = messageRows(conversationId).map((r) => JSON.parse(r.body) as Message).findLast((m) => m.role === 'user' && !m.source);
  return (last?.role === 'user' && last.from) || '';
};

/** Addresses in a text, without the signs of the sentence around them and in one spelling. */
const same = (address: string) => address.replace(/[.,;:!?'"”’)\]*_]+$/, '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
const addressesIn = (text: string) => text.split(/[\s<>"“”]+|\]\(|[([](?=https?:)/).filter((w) => /\w[./]\w/.test(w)).map(same);
/** Whether the user gave this address themselves: here, in a task they wrote, or where this helper was sent from. */
export const gaveAddress = (conversationId: string, address: string): boolean => messageRows(conversationId).some((r) => {
  const m = JSON.parse(r.body) as Message;
  // Between a lot of other text, such as a mail that was pasted, it is not a request to open it.
  return m.role === 'user' && !m.source && !m.relayed && addressesIn(m.text).includes(same(address))
    && !m.text.trim().includes('\n') && m.text.split(/\s+/).filter((w) => !/\w[./]\w/.test(w)).join(' ').length < 60;
}) || all<TaskRow>('SELECT * FROM tasks WHERE conversation_id = ? AND own = 1', conversationId).some((t) => addressesIn(t.instructions).includes(same(address)))
  || [getConversation(conversationId)?.parent_id].some((parent) => !!parent && gaveAddress(parent, address));
/** A task that the assistant makes counts as the user's own for its addresses when the user gave all of them. */
export const ownAddresses = (conversationId: string, text: string) => (text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []).every((a) => gaveAddress(conversationId, a));

/** The user reads their own memories, so "The user's daughter is called Eva" becomes "Daughter is called Eva". Models forget that. */
export const aboutUser = (text: string) => text.replace(/^(the )?user(['’]s)? (?!and |or )(\p{L})/iu, (_all, _the, _s, first: string) => first.toUpperCase());
