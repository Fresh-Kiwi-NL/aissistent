import type { FileRef, Message, ToolCall, UserMessage } from '../types.ts';
import { readWorkspaceFile } from '../workspace.ts';

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const VIEWABLE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
/** The type of a file that a model can look at directly, by its name. */
export const viewable = (path: string): string | undefined => VIEWABLE[path.split('.').at(-1)!.toLowerCase()];

/** Recordings that a model can listen to: what they are called in a data address, and in the older API of OpenAI. */
const RECORDINGS: Record<string, [mime: string, format: string]> = {
  mp3: ['audio/mpeg', 'mp3'], mpga: ['audio/mpeg', 'mp3'], wav: ['audio/wav', 'wav'], m4a: ['audio/mp4', 'm4a'], ogg: ['audio/ogg', 'ogg'], oga: ['audio/ogg', 'ogg'], opus: ['audio/ogg', 'ogg'],
  webm: ['audio/webm', 'webm'], aac: ['audio/aac', 'aac'], flac: ['audio/flac', 'flac'],
};
/** By the name, because phones and browsers give the same recording different types. */
export const recording = (path: string): [mime: string, format: string] | undefined => RECORDINGS[path.split('.').at(-1)!.toLowerCase()];
export const AUDIO_TYPES = [...new Set(Object.values(RECORDINGS).map(([mime]) => mime))];

export function parseCall(id: string, name: string, json: string): ToolCall {
  try {
    const args = JSON.parse(json || '{}');
    if (args && typeof args === 'object' && !Array.isArray(args)) return { id, name, args };
  } catch { /* reported to the model as an invalid call */ }
  return { id, name, args: {}, invalid: true };
}

export function userText(message: UserMessage) {
  const files = (message.files ?? []).map((f) => `[Attached file: ${f.name}, in the workspace at ${f.path}${f.omitted ? `. You cannot see it here: ${f.omitted}` : ''}]`);
  const sent = message.sentAt ? `<sent_at>${message.sentAt}</sent_at>` : '';
  const spoken = message.relayed ? '[Passed on from a live voice conversation, where your answer is told to the user in other words. Speech is sometimes misheard, so ask when a detail that matters is unclear. Answer in a few plain sentences with the facts, what is done and what is still open, without lists, links or markup.]' : message.spoken ? '[The user said this and will hear your answer. Answer in one to three spoken sentences, without lists, links or markup.]' : '';
  const from = message.from ? `<from>${message.from}</from>` : '';
  return [sent, from, spoken, ...files, message.text].filter(Boolean).join('\n');
}

/** Attachments the model can look at directly. Anything else stays reachable through the file tools. */
export function visibleFiles(message: UserMessage, types: string[]): { file: FileRef; base64: string }[] {
  return (message.files ?? []).filter((f) => !f.omitted && types.includes(f.mime)).flatMap((file) => {
    try {
      return [{ file, base64: readWorkspaceFile(file.path).toString('base64') }];
    } catch {
      return []; // deleted since; the text note above still names it
    }
  });
}

/** Turns that were stopped before producing anything carry no information and some APIs reject them. */
export const isEmptyTurn = (m: Message) => m.role === 'assistant' && !m.text && !m.toolCalls.length && !m.raw;

/** Some models use the same call id in every turn, which others refuse when the conversation goes on with them. */
export function distinctCalls(messages: Message[]) {
  const used = new Set<string>();
  let names = new Map<string, string>();
  return messages.map((m, i) => {
    if (m.role === 'assistant') {
      names = new Map(m.toolCalls.map((c, j) => [c.id, used.has(c.id) && !m.raw ? `${c.id}_${i}_${j}` : c.id]));
      for (const id of names.values()) used.add(id);
      return { ...m, toolCalls: m.toolCalls.map((c) => ({ ...c, id: names.get(c.id)! })) };
    }
    return m.role === 'tool' ? { ...m, callId: names.get(m.callId) ?? m.callId } : m;
  });
}
