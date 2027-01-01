import { useSyncExternalStore } from 'react';
import { fill, isLanguage, translateMessage, type Language, type Texts, type Values } from '../../languages/translate.mts';
import type dutch from '../../languages/nl.json';

/** A text the app shows, in English. The compiler refuses one that is missing from the files in "languages". */
export type Key = keyof typeof dutch.app;

const files = import.meta.glob<Texts>('../../languages/*.json', { import: 'default' });
let language: Language = 'en';
let texts: Texts | undefined;
const listeners = new Set<() => void>();

/** Shows the app in another language. Only the file of that language is loaded. */
export async function setLanguage(next: Language) {
  texts = next === 'en' ? undefined : await files[`../../languages/${next}.json`]();
  language = next;
  localStorage.setItem('language', next);
  document.documentElement.lang = next;
  document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
  listeners.forEach((f) => f());
}
/** What the app was last shown in here, or else the first language of the device that the app knows. */
export const firstLanguage = (): Language =>
  [localStorage.getItem('language'), ...navigator.languages.map((l) => l.split('-')[0].toLowerCase())].find(isLanguage) ?? 'en';

export const useLanguage = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => language);

/** For dates, numbers and voices: the regional form that the device uses, when it is of the chosen language. */
export const locale = () => navigator.languages.find((l) => l.split('-')[0].toLowerCase() === language) ?? language;

export const t = (text: Key, values?: Values) => fill(texts?.app[text] ?? text, values);
/** For the words of a schedule, which the server uses too. */
export const sayPlan = (text: string, values?: Values) => t(text as Key, values);
/** Translates a message that the server sent. */
export const fromServer = (message: string) => translateMessage(message, texts);
