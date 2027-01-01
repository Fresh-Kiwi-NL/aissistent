import { memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type ConversationDetail, type FileRef, type Message, type ToolCall } from '../api';
import { FileCard, pictureType, useOpenFile } from '../files';
import { argName, duration, isNothing, modelName, stepTitle, toolTitle, when } from '../format';
import { useAction, useCopy } from '../hooks';
import { locale, sayPlan, t } from '../i18n';
import { describePattern } from '../../../languages/schedule.mts';
import { FileNames, Icon, NameContext, Notice, Text } from '../ui';
import { Mascot } from '../Mascot';
import { Planned, type PlanStep } from './Planned';
import { canSpeak, silence, speak } from '../voice';

type Answered = Extract<Message, { role: 'assistant' }>;
type Result = Extract<Message, { role: 'tool' }>;
export type Asked = Extract<Message, { role: 'user' }>;
type Turn = { message: Answered; results: Result[] };
/** A message of the user, or everything the assistant did and said until the next one. */
export type Group = { id: number; asked: Asked; turns?: undefined } | { id: number; asked?: undefined; turns: Turn[] };

/** Puts each result with the turn it belongs to. Some models repeat call ids, so the id alone is not enough. */
export function toGroups(messages: Message[]) {
  const groups: Group[] = [];
  for (const m of messages) {
    const last = groups.at(-1);
    if (m.role === 'user') groups.push({ id: m.id, asked: m });
    else if (m.role === 'tool') last?.turns?.at(-1)?.results.push(m);
    else if (last?.turns) last.turns.push({ message: m, results: [] });
    else groups.push({ id: m.id, turns: [{ message: m, results: [] }] });
  }
  return groups;
}

export function Attachment({ file }: { file: FileRef }) {
  const open = useOpenFile();
  const [url, setUrl] = useState('');
  const isImage = /^image\/(png|jpeg|webp|gif)$/.test(file.mime);
  useEffect(() => {
    if (!isImage) return;
    let made = '';
    let gone = false;
    api.blob(`/files/content?path=${encodeURIComponent(file.path)}`).then((b) => {
      if (!gone) setUrl((made = URL.createObjectURL(new Blob([b], { type: file.mime }))));
    }, () => {});
    return () => { gone = true; URL.revokeObjectURL(made); };
  }, [file.path, file.mime, isImage]);
  if (!url) return <FileCard path={file.path} name={file.name} bytes={file.size} />;
  return <button type="button" className="attachment" onClick={() => open(file.path)}><img src={url} alt={file.name} /></button>;
}

type Helpers = ConversationDetail['helpers'];
const HELPER = { running: 'working', waiting: 'waiting', done: 'done', error: 'did not finish', stopped: 'stopped' } as const;
function HelperList({ call, helpers }: { call: ToolCall; helpers: Helpers }) {
  return (
    <div className="step"><span>{t('Working with helpers')}</span>
      <ul>{(call.args.jobs as { title: string }[]).map((job, i) => {
        const helper = helpers.findLast((h) => h.title === job.title.slice(0, 100));
        return <li key={i} className={helper?.status === 'done' ? 'ok' : helper?.status === 'running' ? 'busy' : ''}><span className="state" />{helper ? <a href={`#/c/${helper.id}`}>{job.title}</a> : job.title}{helper && <span>{t(HELPER[helper.status])}</span>}</li>;
      })}</ul>
    </div>
  );
}

const DECLINED = 'The user declined this';
/** The user wrote something else or pressed stop, so nothing went wrong. */
const SET_ASIDE = /^(Not approved|Stopped by the user)/;
/** One thing the assistant did. Something that failed is not marked as an alarm, because it usually finds another way. */
function Step({ call, result, active }: { call: ToolCall; result?: Result; active: boolean }) {
  const [full, setFull] = useState('');
  const { title, detail } = stepTitle(call);
  const declined = result?.isError && result.result.startsWith(DECLINED);
  const { code, purpose: _purpose, ...args } = call.args;
  const aside = declined || (!!result && SET_ASIDE.test(result.result));
  return (
    <details onToggle={(e) => {
      if (e.currentTarget.open && result?.clipped && !full) void api.get<Result>(`/messages/${result.id}`).then((m) => setFull(m.result), () => {});
    }} className={`step ${result ? (result.isError ? 'went-wrong' : 'ok') : active ? 'busy' : ''}`}>
      <summary>{result ? <Icon name={!result.isError ? 'check' : aside ? 'close' : 'alert'} /> : active ? <span className="state" /> : <Icon name="clock" />}<span className="title">{title}</span><span className="detail">{detail}</span>{result?.isError && <span className="outcome">{declined ? t('declined') : SET_ASIDE.test(result.result) ? t('not carried out') : t('did not work')}</span>}</summary>
      {call.name === 'read_skill' && result && !result.isError ? <p className="quiet">{t('I read how to do this well before I started. You find it under Skills in the settings.')}</p> : <>
      <dl>{Object.entries(args).filter(([, v]) => v !== '' && v !== null).map(([k, v]) => <div key={k}><dt>{argName(k)}</dt><dd>{k === 'cron' ? describePattern(String(v), sayPlan, locale()) : typeof v === 'string' ? v : JSON.stringify(v)}</dd></div>)}</dl>
      {typeof code === 'string' && <pre dir="ltr">{code}</pre>}
      {result && !declined && <><p className="quiet small-print">{t('Result')}</p><pre dir="auto">{full || result.result}</pre></>}</>}
    </details>
  );
}

/** A question with answers to tap. Once the conversation moved on it only shows what was asked. */
function Question({ call, onAnswer, busy }: { call: ToolCall; onAnswer?: (text: string) => void; busy: boolean }) {
  return (
    <div className="question">
      <p>{String(call.args.question ?? '')}</p>
      {onAnswer && Array.isArray(call.args.options) && (
        <div className="answers">{call.args.options.map((o) => <button key={String(o)} disabled={busy} onClick={() => onAnswer(String(o))}>{String(o)}</button>)}</div>
      )}
    </div>
  );
}

function Handover({ call, onOpen, onDone, busy }: { call: ToolCall; onOpen: () => void; onDone?: () => void; busy: boolean }) {
  return (
    <section className="approval">
      <h3>{t('Your turn in the browser')}</h3>
      <p>{String(call.args.request ?? '')}</p>
      {onDone && <div className="row"><button className="primary" onClick={onOpen}>{t('Open the browser')}</button><button disabled={busy} onClick={onDone}>{t('Done, go on')}</button></div>}
    </section>
  );
}

/** Reads the answer aloud with a voice of the device. */
function Listen({ text }: { text: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => silence, []);
  return <button className="plain small" onClick={() => { if (on) return silence(); setOn(true); void speak(text).finally(() => setOn(false)); }}><Icon name={on ? 'stop' : 'sound'} />{on ? t('Stop') : t('Listen')}</button>;
}

export const Thinking = ({ text }: { text: string }) => (
  <details className="step"><summary><span className="state" /><span className="title">{t('Thinking')}</span></summary><p className="thought">{text}</p></details>
);

/** What the app or the voice said has no model that the user chose. */
const byVoice = (m: Answered) => m.model === 'app' || !!m.model?.startsWith('live:');

const SOURCE = { checkin: 'Check-in', task: 'Scheduled run', helper: 'What I asked this helper' } as const;
export function Mine({ message: m, onEdit }: { message: Asked; onEdit?: () => void }) {
  if (m.relayed) return <details className="step task-start"><summary><Icon name="talk" /><span className="title">{t('Passed on while we talked')}</span></summary><p className="thought">{m.text}</p></details>;
  if (m.source) return <details className="step task-start"><summary><Icon name="clock" /><span className="title">{t(SOURCE[m.source])}, {when(m.createdAt)}</span></summary><p className="thought">{m.text}</p></details>;
  return (
    <div className="mine-row" data-id={m.id}>
      <h2 className={m.from ? 'from' : 'unseen'}>{m.from || t('You')}</h2>
      <div className="mine-line">{onEdit && <button className="plain" aria-label={t('Edit')} title={t('Edit')} onClick={onEdit}><Icon name="pen" /></button>}<div className="mine">{m.files?.map((f) => <Attachment key={f.path} file={f} />)}{m.text && <p dir="auto">{m.text}</p>}</div></div>
    </div>
  );
}

/** Tools that put something in front of the user, so they are not part of the log. */
export const OWN_PLACE = new Set(['ask_user', 'browser_handover', 'delegate']);
const LOOKS_UP = new Set(['web_search', 'read_page', 'browser_open']);
/** Text next to a step is usually "let me look". Something longer can be the answer itself, so that stays visible. */
const LONG = 200;

/** The tasks that were planned, changed or deleted. The last thing that happened to each one counts. */
function planSteps(turns: Turn[]) {
  const plans = new Map<string, PlanStep>();
  for (const { message, results } of turns) for (const r of results) {
    const call = message.toolCalls.find((c) => c.id === r.callId);
    if (r.isError || !call || !['schedule_task', 'make_dashboard', 'update_task', 'cancel_task'].includes(call.name)) continue;
    const id = call.name === 'schedule_task' || call.name === 'make_dashboard' ? /"id": "([\w-]+)"/.exec(r.result)?.[1] : String(call.args.id).slice(0, 8);
    if (!id) continue;
    const tool = plans.get(id)?.tool === 'schedule_task' ? 'schedule_task' : call.name as PlanStep['tool'];
    plans.set(id, { id, tool });
  }
  return [...plans.values()];
}

function madeFiles(turns: Turn[], text: string) {
  const made = new Map<string, FileRef>();
  for (const { message, results } of turns) for (const r of results) {
    const call = message.toolCalls.find((c) => c.id === r.callId);
    if (call?.name === 'delete_file' && !r.isError) made.delete(String(call.args.path));
    for (const f of r.files ?? []) {
      made.delete(f.path); // the latest one counts
      made.set(f.path, { ...f, name: call?.name === 'create_image' ? String(call.args.prompt) : f.path.split('/').at(-1)!, mime: pictureType(f) });
    }
  }
  const all = [...made.values()];
  const named = all.filter((f) => text.includes(f.path.split('/').at(-1)!));
  // Without a name in the answer, programs and other helping files are left out.
  return named.length ? named : all.filter((f) => !/\.(py|sh|js|log|tmp)$/i.test(f.path)).slice(-6);
}

type Props = {
  turns: Turn[]; helpers: Helpers; /** Work on this is going on now. */ active: boolean; busy: boolean; /** The answer is being written. */ talking?: boolean; /** How long it takes. */ status?: ReactNode; /** When it was asked, so the time at the end is the time that was counted. */ since?: string;
  /** The model of the conversation. When another one wrote the answer, it says so. */ model: string;
  remembered?: ConversationDetail['remembered'];
  /** Set on the last answer once it is finished: answering a question, going on after a handover, or trying again. */
  onAnswer?: (text: string) => void; onAgain?: () => void; onBrowser: () => void;
};

/** Everything the assistant did after one message: a log that folds away, the answer, and the files that came out. */
export const Answer = memo(function Answer({ turns, helpers, active, busy, talking, status, since, model, remembered, onAnswer, onAgain, onBrowser }: Props) {
  const { copied, copy } = useCopy();
  const name = useContext(NameContext);
  const box = useRef<HTMLDivElement>(null);
  const last = turns.at(-1)!.message;
  const steps = turns.flatMap(({ message, results }) => message.toolCalls.map((call) => ({ call, id: `${message.id}-${call.id}`, result: results.find((r) => r.callId === call.id) })))
    .filter(({ call, result }) => !OWN_PLACE.has(call.name) || (result?.isError && call.name !== 'delegate'));
  const decided = steps.flatMap(({ id, result }) => (result?.decision ? [{ id, failed: !!result.isError, ...result.decision }] : []));
  const plans = planSteps(turns);
  const lookups = steps.filter((s) => LOOKS_UP.has(s.call.name) && s.result);
  const unchecked = lookups.length > 0 && lookups.some((s) => s.call.name === 'web_search') && lookups.every((s) => s.result!.isError) && !steps.some((s) => s.call.name.startsWith('browser_')); // a site that does not open is a failure, not an answer from memory
  const quiet = isNothing(last.text);
  const answer = last.text && !last.toolCalls.length && !quiet;
  const shown = turns.filter(({ message: m }) => m.text && (m === last || !m.toolCalls.length || m.text.length > LONG));
  const files = active ? [] : madeFiles(turns, turns.map((x) => x.message.text).join('\n'));
  const now = active ? steps.findLast((s) => !s.result) ?? steps.at(-1) : undefined;
  // The same thing several times in a row, such as a few attempts with code, takes one line.
  // What went wrong is told once for each kind of step; what went well keeps its own line until it repeats itself.
  const nameOf = (s: (typeof steps)[number]) => (s.result?.isError && s.call.name !== 'run_code' ? toolTitle(s.call.name) : stepTitle(s.call).title);
  const kindOf = (s?: (typeof steps)[number]) => (s ? `${!!s.result?.isError} ${s.result?.isError ? nameOf(s) : JSON.stringify(stepTitle(s.call))}` : '');
  const runs = new Map<string, typeof steps>(), hidden = new Set<string>();
  for (let i = 0, j; i < steps.length; i = j) {
    for (j = i + 1; kindOf(steps[j]) === kindOf(steps[i]); j++);
    if (j - i > (steps[i].result?.isError ? 1 : 2)) { runs.set(steps[i].id, steps.slice(i, j)); for (const s of steps.slice(i + 1, j)) hidden.add(s.id); }
  }
  const recent: { step: (typeof steps)[number]; times: number }[] = [];
  if (active && !talking) for (const step of steps) if (step.result && step !== now && !(now && !now.result && step.result.isError && toolTitle(step.call.name) === toolTitle(now.call.name))) {
    const before = recent.at(-1);
    if (before && toolTitle(before.step.call.name) === toolTitle(step.call.name)) { before.step = step; before.times++; } else recent.push({ step, times: 1 });
  }
  const log = turns.flatMap(({ message: m }) => [
    m.thinking && <Thinking key={`t${m.id}`} text={m.thinking} />,
    m.text && m !== last && m.toolCalls.length > 0 && m.text.length <= LONG && <p key={`m${m.id}`} data-id={m.id} className="thought">{m.text}</p>,
    ...steps.filter((s) => s.id.startsWith(`${m.id}-`) && !hidden.has(s.id)).map((s) => (runs.has(s.id)
      ? <details key={s.id} className={`step ${s.result?.isError ? 'went-wrong' : 'ok'}`}><summary><Icon name={runs.get(s.id)!.at(-1)!.result?.isError ? 'alert' : 'check'} /><span className="title">{nameOf(s)}</span><span className="detail">{runs.get(s.id)!.length}×</span>{s.result?.isError && <span className="outcome">{t('did not work')}</span>}</summary><div className="log">{runs.get(s.id)!.map((x) => <Step key={x.id} call={x.call} result={x.result} active={active} />)}</div></details>
      : <Step key={s.id} call={s.call} result={s.result} active={active} />)),
  ]).filter(Boolean);
  const started = Date.parse(since ?? turns[0].message.createdAt), ended = Date.parse(turns.at(-1)!.results.at(-1)?.createdAt ?? last.createdAt);

  return (
    <div className="theirs">
      <h2 className="unseen">{name}</h2>
      {steps.length + turns.filter((x) => x.message.thinking).length === 1 && !active ? log : log.length > 0 && (
        <details className={`work ${active ? 'busy' : ''}`}>
          <summary>{active && <Mascot mood="thinking" />}<span className="title">{talking ? t('Writing the answer') : now ? <>{stepTitle(now.call).title}<span className="detail">{stepTitle(now.call).detail}</span></>
            : active ? t('Working on it') : steps.length ? `${ended - started > 5000 ? t('Worked for {time}', { time: duration(ended - started) }) : t('What I did')} · ${t('Steps: {number}', { number: steps.length })}` : t('Thinking')}</span>{active && status}<Icon name="down" /></summary>
          <div className="log">{log}</div>
        </details>
      )}
      {recent.length > 0 && <ul className="so-far">{recent.slice(-3).map(({ step: s, times }) => <li key={s.id} className={s.result!.isError ? 'wrong' : ''}><Icon name={s.result!.isError ? 'alert' : 'check'} /><span>{times > 1 ? `${toolTitle(s.call.name)} ${times}×` : [stepTitle(s.call).title, stepTitle(s.call).detail].filter(Boolean).join(' · ')}</span></li>)}</ul>}
      <FileNames value={files.map((f) => f.path)}><div className="said" ref={box}>
        {shown.map(({ message: m }) => <div key={m.id} data-id={m.id}>{isNothing(m.text) ? <p className="quiet">{t('Nothing new to report.')}</p> : <Text>{m.text}</Text>}</div>)}
      </div></FileNames>
      {turns.flatMap(({ message: m, results }) => m.toolCalls.map((c) => {
        if (!OWN_PLACE.has(c.name) || (results.find((r) => r.callId === c.id)?.isError && c.name !== 'delegate')) return null;
        const key = `${m.id}-${c.id}`;
        if (c.name === 'ask_user') return <Question key={key} call={c} busy={busy} onAnswer={m === last ? onAnswer : undefined} />;
        if (c.name === 'browser_handover') return <Handover key={key} call={c} busy={busy} onOpen={onBrowser} onDone={m === last && onAnswer ? () => onAnswer(t('Done, go on.')) : undefined} />;
        return Array.isArray(c.args.jobs) && <HelperList key={key} call={c} helpers={helpers} />;
      }))}
      {answer && !active && unchecked && <p className="unchecked"><Icon name="search" />{t('I could not look this up on the web, so check this before you rely on it.')}</p>}
      {answer && !active && <Sources steps={lookups} text={last.text} />}
      {decided.length > 0 && <ul className="decided">{decided.map((d) => <li key={d.id}><Icon name={d.approved && !d.failed ? 'check' : 'close'} /><span><b>{!d.approved ? t('Declined') : d.failed ? t('Approved, but it did not work') : t('Approved')}</b> {d.question}</span></li>)}</ul>}
      {!active && plans.length > 0 && <Planned steps={plans} />}
      {files.length > 0 && <div className="made">{files.map((f) => <Attachment key={`${f.path}-${f.size}`} file={f} />)}</div>}
      {!!remembered?.length && !active && <Remembered items={remembered} />}
      {answer && last.model && last.model !== model && !byVoice(last) && <p className="quiet small-print">{t('Written by {model}', { model: modelName(last.model) })}</p>}
      {answer && !active && (
        <div className={`actions ${onAnswer ? '' : 'icons'}`}>
          <button className="plain small" aria-label={copied ? t('Copied') : t('Copy')} onClick={() => copy(box.current?.innerText.trim() || last.text)}><Icon name={copied ? 'check' : 'copy'} />{onAnswer && <span>{copied ? t('Copied') : t('Copy')}</span>}</button>
          {onAnswer && canSpeak() && <Listen text={last.text} />}
          {onAgain && !byVoice(last) && <button className="plain small" disabled={busy} onClick={onAgain}><Icon name="again" />{t('Try again')}</button>}
        </div>
      )}
    </div>
  );
}, (a, b) => a.turns.length === b.turns.length
  && a.turns.every((x, i) => x.message === b.turns[i].message && x.results.length === b.turns[i].results.length && x.results.every((r, j) => r === b.turns[i].results[j]))
  && a.active === b.active && a.talking === b.talking && a.busy === b.busy && a.model === b.model && !a.onAnswer === !b.onAnswer && !a.onAgain === !b.onAgain
  && a.remembered?.length === b.remembered?.length
  && (a.helpers === b.helpers || !a.turns.some((x) => x.message.toolCalls.some((c) => c.name === 'delegate'))));

/** The pages that were read for this answer and are not linked in it already. */
function Sources({ steps, text }: { steps: { id: string; call: ToolCall; result?: Result }[]; text: string }) {
  const pages = [...new Set(steps.filter((s) => s.call.name !== 'web_search' && !s.result!.isError).map((s) => String(s.call.args.url)))].filter((url) => /^https?:/.test(url) && URL.canParse(url) && !text.includes(url)).slice(0, 5);
  if (!pages.length) return null;
  return <p className="quiet small-print">{t('Read for this:')} {pages.map((url, i) => <span key={url}>{i > 0 && ', '}<a href={url} target="_blank" rel="noopener noreferrer">{new URL(url).hostname.replace(/^www\./, '')}</a></span>)}</p>;
}

/** Says what was saved in memory, with a way to take it back. */
function Remembered({ items }: { items: NonNullable<Props['remembered']> }) {
  const [gone, setGone] = useState<number[]>([]);
  const action = useAction();
  const left = items.filter((m) => !gone.includes(m.id));
  if (!left.length) return null;
  return (
    <details className="step"><summary><Icon name="note" /><span className="title">{t('Saved in my memory')}</span><span className="detail">{left.map((m) => m.text).join(' ')}</span></summary>
      <ul>{left.map((m) => <li key={m.id}><span>{m.text}{m.replaced && <small>{t('Instead of: {text}', { text: m.replaced })}</small>}</span><button className="plain small" disabled={action.busy} onClick={() => void action.run(async () => { await api.delete(`/memories/${m.id}`); setGone([...gone, m.id]); })}>{t('Forget this')}</button></li>)}</ul>
      <Notice>{action.error}</Notice>
    </details>
  );
}
