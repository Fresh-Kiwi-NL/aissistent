import { useState } from 'react';
import { t } from './i18n';
import { Sheet } from './ui';

type Question = { title: string; action: string; /** Set when a text is asked. */ value?: string; amount?: boolean; done: (answer?: string) => void };
let put: (question: Question) => void = () => {};

/** Asks "are you sure?" in a sheet of the app. */
export const confirmed = (title: string, action: string) => new Promise<boolean>((done) => put({ title, action, done: (answer) => done(answer !== undefined) }));
/** Asks for a short text. */
export const asked = (title: string, value: string, amount = false) => new Promise<string | undefined>((done) => put({ title, action: t('Save'), value, amount, done }));

export function AskSheet() {
  const [question, setQuestion] = useState<Question>();
  const [value, setValue] = useState('');
  put = (q) => { setValue(q.value ?? ''); setQuestion(q); };
  if (!question) return null;
  const end = (answer?: string) => { setQuestion(undefined); question.done(answer); };
  return (
    <Sheet title={question.title} onClose={() => end()}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); end(value); }}>
        {question.value !== undefined && <input data-first required {...(question.amount ? { inputMode: 'decimal' as const, pattern: '[0-9]+([.,][0-9]+)?', title: t('A number, such as 10 or 12.50') } : {})} aria-label={question.title} value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} />}
        <div className="row choices"><button className={question.value === undefined ? 'primary danger' : 'primary'}>{question.action}</button><button type="button" onClick={() => end()}>{t('Cancel')}</button></div>
      </form>
    </Sheet>
  );
}
