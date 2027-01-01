import type { ReactNode } from 'react';

/** Fixed words for each kind of language, so a name that is a fixed word somewhere else keeps its own colour. */
const WORDS = {
  script: 'as async await break case catch class const continue default delete do else export extends false finally for from function if implements import in instanceof interface let new null of private public readonly return static super switch this throw true try type typeof undefined var void while with yield',
  python: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case',
  shell: 'if then else elif fi for in do done while case esac function return export local set echo cd exit source',
  sql: 'SELECT FROM WHERE AND OR NOT NULL INSERT INTO UPDATE DELETE CREATE TABLE JOIN LEFT INNER ON GROUP BY ORDER LIMIT VALUES SET AS DISTINCT HAVING select from where and or not null insert into update delete create table join left inner on group by order limit values set as distinct having',
  other: 'and as async await break case catch class const continue default defer do else enum extends false finally fn for foreach from func if impl import in int interface let match mod mut new nil null package private protected pub public return self static string struct super switch this throw throws true try type use using var void while bool float double char end def then',
};
const KIND: Record<string, keyof typeof WORDS> = { js: 'script', jsx: 'script', ts: 'script', tsx: 'script', mjs: 'script', javascript: 'script', typescript: 'script', json: 'script', py: 'python', python: 'python', sh: 'shell', bash: 'shell', shell: 'shell', zsh: 'shell', sql: 'sql' };
const partsOf = (words: string) => new RegExp(`((?<![:\\w])//[^\\n]*|(?<![\\w"'])#(?=[\\s!])[^\\n]*|/\\*[\\s\\S]*?\\*/|<!--[\\s\\S]*?-->)|("""[\\s\\S]*?"""|"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(${words.split(' ').join('|')})\\b`, 'g');
const KINDS = ['', 'note', 'string', 'number', 'word'];

/** Light colours for code in any common language: notes, texts, numbers and fixed words. No more than that. */
export function highlight(code: string, language = ''): ReactNode {
  if (code.length > 60_000) return code;
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of code.matchAll(partsOf(WORDS[KIND[language.toLowerCase()] ?? 'other']))) {
    if (m.index > at) out.push(code.slice(at, m.index));
    out.push(<span key={m.index} className={`c-${KINDS[m.findIndex((x, i) => i > 0 && x !== undefined)]}`}>{m[0]}</span>);
    at = m.index + m[0].length;
  }
  return [...out, code.slice(at)];
}
