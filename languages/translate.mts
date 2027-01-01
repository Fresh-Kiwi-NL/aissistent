/** Shared by the server and the web client. The texts themselves are in the JSON files next to this one. */
export const LANGUAGES = {
  en: 'English', nl: 'Nederlands', de: 'Deutsch', fr: 'Français', es: 'Español', pt: 'Português', it: 'Italiano',
  ru: 'Русский', ar: 'العربية', hi: 'हिन्दी', zh: '简体中文', ja: '日本語',
} as const;
export type Language = keyof typeof LANGUAGES;
export const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(LANGUAGES, value);

/** "app" holds what the client shows, "server" the messages the server sends. The English text is the key. */
export type Texts = { app: Record<string, string>; server: Record<string, string> };
export type Values = Record<string, string | number>;

export const fill = (text: string, values: Values = {}) => text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));

const patterns = new WeakMap<Texts, { pattern: RegExp; names: string[]; to: string }[]>();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Translates a finished message of the server, also when names or numbers were filled in. An unknown message stays as it is. */
export function translateMessage(message: string, texts?: Texts): string {
  if (!texts || !message) return message;
  if (Object.hasOwn(texts.server, message)) return texts.server[message];
  if (!patterns.has(texts)) {
    patterns.set(texts, Object.entries(texts.server).filter(([from]) => from.includes('{')).sort(([a], [b]) => b.length - a.length).map(([from, to]) => ({
      to, names: [...from.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
      pattern: new RegExp(`^${from.split(/\{\w+\}/).map(escape).join('(.+?)')}$`, 's'),
    })));
  }
  for (const { pattern, names, to } of patterns.get(texts)!) {
    const found = pattern.exec(message);
    if (found) return fill(to, Object.fromEntries(names.map((name, i) => [name, translateMessage(found[i + 1], texts)])));
  }
  return message;
}
