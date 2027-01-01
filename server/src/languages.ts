import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { fill, isLanguage, translateMessage, type Language, type Texts, type Values } from '../../languages/translate.mts';
import { kv } from './db.ts';

const loaded = new Map<Language, Texts>();
/** The language of the app, or undefined when no device has chosen one yet. */
export const appLanguage = () => { const value = kv.get('language'); return isLanguage(value) ? value : undefined; };

const chosen = new AsyncLocalStorage<Language>();
/** Runs something in the language of one device. Without a language, the one of the app is used. */
export const inLanguage = <T>(language: unknown, work: () => T): T => (isLanguage(language) ? chosen.run(language, work) : work());
export const shownLanguage = () => chosen.getStore() ?? appLanguage();

function texts() {
  const language = shownLanguage();
  if (!language || language === 'en') return undefined;
  if (!loaded.has(language)) loaded.set(language, JSON.parse(readFileSync(new URL(`../../languages/${language}.json`, import.meta.url), 'utf8')) as Texts);
  return loaded.get(language);
}
/**
 * For what the server shows by itself, such as a notification. Answers of the API stay in English, and
 * the client translates them. Each text has to be under "server" in the language files.
 */
export const say = (text: string, values?: Values) => fill(texts()?.server[text] ?? text, values);
export const translated = (message: string) => translateMessage(message, texts());
/** The English name of the language, for the instructions to the model. */
export const languageName = (locale?: string) => { const language = locale?.slice(0, 2) ?? appLanguage(); return language && new Intl.DisplayNames(['en'], { type: 'language' }).of(language); };
