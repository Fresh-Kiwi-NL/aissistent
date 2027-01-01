import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { asked } from '../ask';
import { whenPresent } from '../presence';
import { api, newMark, onEvent, type Approval, type ConversationDetail, type FileRef } from '../api';
import { BrowserSheet } from '../BrowserSheet';
import { Composer } from '../Composer';
import { duration, modelName, modelWord } from '../format';
import { go, useAction, useResource } from '../hooks';
import { Live } from '../Live';
import { canTalkLive, unlockLive } from '../liveCall';
import { Mascot } from '../Mascot';
import { Talk } from '../Talk';
import { ApprovalCard, Empty, Icon, Loading, LiveContext, Menu, ModelSheet, Notice, SpeechContext, Text, Title, useCan } from '../ui';
import { NotifyOffer } from '../push-offer';
import { LaterButtons } from '../Reminder';
import { deleteSoon } from '../undo';
import { canRecord, unlockSpeech, useSpeaking } from '../voice';
import { Answer, Mine, Thinking, toGroups, type Asked, OWN_PLACE } from './Answer';
import { fromServer, locale, t } from '../i18n';

type Writing = { text: string; thinking: string };
/** Messages never change, so a copy that is on screen stays, which saves drawing it again. */
const merge = (old: ConversationDetail | undefined, fresh: ConversationDetail): ConversationDetail => {
  if (!old) return fresh;
  const known = new Map(old.messages.map((m) => [m.id, m]));
  const first = fresh.messages[0]?.id ?? 0;
  // After a long time away there can be messages in between that we do not have. Then only the new part counts,
  // and the rest can be loaded again.
  const joined = known.has(first);
  const earlier = fresh.more && joined ? old.messages.filter((m) => m.id < first) : [];
  return { ...fresh, more: earlier.length ? old.more : fresh.more, messages: [...earlier, ...fresh.messages.map((m) => known.get(m.id) ?? m)] };
};

/** Holds a conversation and keeps it in step with the event stream. */
function useConversation(id: string, whole: boolean) {
  const [state, setState] = useState<ConversationDetail>();
  /** The answer that is being written. Apart from the rest, because it changes many times a second. */
  const [live, setLive] = useState<Writing | null>(null);
  const [error, setError] = useState('');
  const changes = useRef(0);
  const writing = useRef<Writing | null>(null);
  const frame = useRef(0);
  const show = useCallback((value: Writing | null) => {
    writing.current = value;
    frame.current ||= requestAnimationFrame(() => { frame.current = 0; setLive(writing.current); });
  }, []);
  const reload = useCallback(async () => {
    for (;;) {
      const before = changes.current;
      try {
        const detail = await api.get<ConversationDetail>(`/conversations/${id}?limit=${whole ? 1000 : 60}`);
        if (changes.current !== before) continue; // something happened while loading, so this copy may be old
        setState((s) => merge(s, detail));
        show(detail.live);
        setError('');
      } catch (e) { setError((e as Error).message); }
      return;
    }
  }, [id, whole, show]);
  const loadEarlier = async () => {
    const page = await api.get<Pick<ConversationDetail, 'messages' | 'more'>>(`/conversations/${id}/messages?limit=${whole ? 1000 : 60}&before=${state!.messages[0].id}`);
    setState((s) => s && { ...s, more: page.more, messages: [...page.messages, ...s.messages] });
  };

  useEffect(() => {
    void reload();
    const off = onEvent((e) => {
      if (e.type === 'connected') return void reload();
      if (e.type === 'conversation' && e.id === id) return void reload();
      if (e.type === 'conversation.deleted' && e.id === id) return go('');
      if (!('conversationId' in e) || e.conversationId !== id) return;
      if (e.type === 'delta') {
        const now = writing.current ?? { text: '', thinking: '' };
        const have = now[e.kind].length;
        if (e.offset > have) return void reload();
        if (e.offset < have && e.offset > 0) return; // already part of the loaded copy
        return show({ ...now, [e.kind]: (e.offset === 0 ? '' : now[e.kind]) + e.text });
      }
      changes.current++;
      if (e.type !== 'run' || e.retryAt) show(null);
      setState((s) => {
        if (!s) return s;
        if (e.type === 'run') return { ...s, status: e.status, run: { id: e.runId, status: e.status, error: e.error ?? null, retryAt: e.retryAt ?? null } };
        if (e.type === 'messages.removed') return { ...s, messages: s.messages.filter((m) => m.id < e.from) };
        if (s.messages.some((m) => m.id === e.message.id)) return s;
        const queued = e.message.role === 'user' ? s.queued.slice(1) : s.queued;
        return { ...s, queued, messages: [...s.messages, e.message] };
      });
    });
    return () => { off(); cancelAnimationFrame(frame.current); frame.current = 0; };
  }, [id, reload, show]);
  return { state, live, error, reload, loadEarlier };
}

/** A site that does not answer looks the same as an assistant that hangs, so say which one it is. */
function SlowPage({ since }: { since: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSlow(true), Math.max(0, Date.parse(since) + 12_000 - Date.now())); return () => clearTimeout(timer); }, [since]);
  return slow ? <span role="status">{t('The website is slow to answer. I am still trying.')}</span> : null;
}

/** How long it takes so far, once that is worth knowing. */
function Elapsed({ since }: { since?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const passed = since ? now - Date.parse(since) : 0;
  return passed > 5000 ? <span aria-hidden="true"> · {duration(passed)}</span> : null;
}

/** Closes bold text that is still being written, so its signs are never seen. */
const closed = (text: string) => {
  // The number or dash of a line of a list waits for its words.
  const sure = text.replace(/\*+$/, '').replace(/(^|\n)[ \t]*(?:[-+*]|\d{1,3}[.)]?)?[ \t]*$/, '$1');
  return sure.slice(sure.lastIndexOf('\n') + 1).split('**').length % 2 ? sure : `${sure}**`;
};

export function Chat({ id, find, title = '' }: { id: string; find?: number; /** Known before the rest is loaded. */ title?: string }) {
  const { state, live, error, reload, loadEarlier } = useConversation(id, !!find);
  const approvals = useResource<Approval[]>('/approvals', ['approvals']).data?.filter((a) => a.conversationId === id) ?? [];
  const [picking, setPicking] = useState(false);
  const canChoose = useCan()('models');
  const [browsing, setBrowsing] = useState(false);
  const [talking, setTalking] = useState(false);
  const [editing, setEditing] = useState<Asked>();
  const [announcement, setAnnouncement] = useState('');
  const speech = useContext(SpeechContext) && canRecord();
  const canLive = !!useContext(LiveContext) && canTalkLive();
  const speaking = useSpeaking();
  const action = useAction();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(!find);
  const top = useRef(0);
  const groups = useMemo(() => toGroups(state?.messages ?? []), [state?.messages]);
  const { run } = state ?? {};
  const running = run?.status === 'running';

  const [below, setBelow] = useState(false);
  const measure = () => { const el = scroller.current; if (el) setBelow(Math.max(0, ...[...el.firstElementChild!.children].map((x) => x.getBoundingClientRect().bottom)) - el.getBoundingClientRect().bottom > 24); };
  /** An answer is being made, or was a moment ago: the question stands at the top and the answer grows under it. */
  const growing = useRef(false);
  growing.current ||= running;
  /** Goes along with what is written, until the question is at the top. From there people read at their own speed. */
  const follow = () => {
    const el = scroller.current;
    if (!el || !pinned.current) return;
    // An approval is shown from its first line, because that says what it is about.
    const question = [...el.querySelectorAll(approvals.length ? '.approval' : '.mine-row')].at(approvals.length ? -approvals.length : -1);
    const start = question && !el.querySelector('.queued') ? question.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12 : Infinity;
    if (growing.current && question && start < Infinity && !approvals.length) (el.firstElementChild as HTMLElement).style.minHeight = `${Math.floor(start + el.clientHeight)}px`;
    const end = el.scrollHeight - el.clientHeight;
    // Whoever went to the newest text stays there.
    if (el.scrollTop > start + 80 && !approvals.length) { el.scrollTop = end; return; }
    // Little is left under it: then all of it is shown, with the buttons.
    el.scrollTop = !growing.current && end - start < 110 ? end : Math.min(end, start);
    if (start < end - 80) pinned.current = false;
  };
  // What waits for the user comes into sight, wherever they were.
  const asks = useRef(0);
  useLayoutEffect(() => {
    if (approvals.length > asks.current && !find) pinned.current = true;
    asks.current = approvals.length;
    follow();
    measure();
  }, [state, live, approvals.length]);
  useEffect(() => { if (state?.unread) return whenPresent(() => void api.patch(`/conversations/${id}`, { unread: false }).catch(() => {})); }, [id, state?.unread]);
  const loaded = !!state;
  // Pictures get their size after they are loaded, which would push the last message out of sight.
  useEffect(() => {
    const el = scroller.current;
    if (!el?.firstElementChild) return;
    const watch = new ResizeObserver(() => follow());
    watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, [loaded]);
  const more = !!state?.more;
  const oldest = state?.messages[0]?.id;
  const found = useRef(0);
  useEffect(() => {
    if (!find || !loaded || found.current === find) return;
    const hit = scroller.current?.querySelector(`[data-id="${find}"]`);
    if (!hit) { if (more && !action.busy && !action.error) void action.run(loadEarlier); return; }
    found.current = find;
    const folded = hit.closest('details');
    if (folded) folded.open = true;
    pinned.current = false;
    hit.scrollIntoView({ block: 'center' });
    scroller.current!.querySelector('.hit-here')?.classList.remove('hit-here');
    hit.classList.add('hit-here');
  }, [find, loaded, more, oldest, action.busy]);
  // A screen reader hears one sentence when something is finished, and not every word as it is written.
  const before = useRef(running);
  useEffect(() => {
    if (before.current && !running) setAnnouncement(run?.status === 'waiting' ? t('Your approval is needed.') : run?.status === 'error' ? '' : run?.status === 'stopped' ? t('You stopped this.') : t('The answer is ready.'));
    if (running) setAnnouncement('');
    before.current = running;
  }, [running, run?.status]);

  if (!state && !error) return (
    <main className="chat">
      <header className="bar"><a className="plain mobile" href="#/" aria-label={t('Back')}><Icon name="back" /></a><h1 dir="auto">{title}</h1></header>
      <div className="messages"><div className="column"><Loading like="chat" /></div></div>
      <div className="column dock"><div className="composer waiting-room" /></div>
    </main>
  );
  if (!state) {
    const lost = error === fromServer('Not found.');
    return <main className="page"><Empty sorry action={<div className="row">{!lost && <button className="primary" onClick={() => void reload()}>{t('Try again')}</button>}<a className="button" href="#/">{t('To the conversations')}</a></div>}>{lost ? t('This conversation is no longer here. Maybe it was deleted.') : error}</Empty></main>;
  }
  const send = async (text: string, files: FileRef[] = [], more: { spoken?: boolean; clientId?: string; replaces?: number } = {}) => {
    pinned.current = true;
    await api.post(`/conversations/${id}/messages`, { text, files, clientId: newMark(), ...more });
  };
  const finished = run?.status === 'done';
  // Once there are steps the kiwi stands in their row, so nothing moves while it works.
  const inRow = running && !!groups.at(-1)?.turns?.some((x) => x.message.thinking || x.message.toolCalls.some((c) => !OWN_PLACE.has(c.name)));
  const lastAsked = groups.findLast((g) => g.asked)?.asked;
  const planned = groups.at(-1)?.turns?.some((x) => x.message.toolCalls.some((c) => c.name === 'schedule_task'));
  const latest = groups.at(-1)?.turns?.at(-1);
  const loading = latest && !latest.results.length && latest.message.toolCalls.some((c) => /^(browser_|read_page|download_file)/.test(c.name)) ? latest.message : undefined;
  const idle = !running && !state.parentId;
  const own = groups.findLast((g) => g.asked)?.asked;
  const again = own && !own.source && !own.relayed ? () => void action.run(() => send(own.text, own.files, { replaces: own.id })) : undefined;

  return (
    <main className="chat">
      <header className="bar">
        <a className={`plain ${state.parentId ? '' : 'mobile'}`} href={state.parentId ? `#/c/${state.parentId}` : '#/'} aria-label={t('Back')}><Icon name="back" /></a>
        <Title dir="auto">{state.title}</Title>
        {state.browser && <button className="plain" aria-label={t('Show the browser')} onClick={() => setBrowsing(true)}><Icon name="globe" /></button>}
        {!state.parentId && <a className="plain mobile" href="#/" aria-label={t('New conversation')}><Icon name="plus" /></a>}
        <Menu>
        <button className="plain" onClick={async () => {
          const title = await asked(t('Name of this conversation'), state.title);
          if (title?.trim()) void action.run(() => api.patch(`/conversations/${id}`, { title }));
        }}><Icon name="pen" />{t('Rename')}</button>
        {!(state.parentId && running) && <button className="plain" onClick={() => {
          deleteSoon(`c/${id}`, t('Conversation deleted.'), () => api.delete(`/conversations/${id}`));
          go('');
        }}><Icon name="trash" />{t('Delete')}</button>}
        </Menu>
      </header>
      <p className="unseen" role="status">{announcement}</p>

      <div className="messages" ref={scroller} onScroll={(e) => {
        // Only going up means that someone wants to read back. The page also gets longer by itself.
        const el = e.currentTarget;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) pinned.current = true;
        else if (el.scrollTop < top.current) pinned.current = false;
        top.current = el.scrollTop;
        measure();
      }}>
        <div className="column">
          {state.more && <button className="earlier" disabled={action.busy} onClick={() => void action.run(async () => {
            const el = scroller.current!;
            const fromEnd = el.scrollHeight - el.scrollTop;
            await loadEarlier();
            requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - fromEnd; });
          })}>{t('Show earlier messages')}</button>}
          {groups.map((g, i) => {
            const isLast = i === groups.length - 1;
            if (g.asked) return <Mine key={g.id} message={g.asked} onEdit={idle && g.asked === own && !own.source && !own.relayed ? () => { localStorage.setItem(`draft:edit-${own.id}`, own.text); setEditing(own); } : undefined} />;
            return <Answer key={g.id} turns={g.turns} helpers={state.helpers} active={running && isLast} talking={running && isLast && !!live?.text} status={<Elapsed since={own?.createdAt} />} since={groups[i - 1]?.asked?.createdAt} busy={action.busy} model={state.model} onBrowser={() => setBrowsing(true)}
              remembered={isLast ? state.remembered : undefined}
              onAnswer={isLast && finished && !state.parentId ? (text) => void action.run(() => send(text)) : undefined}
              onAgain={isLast && idle && run?.status !== 'stopped' ? again : undefined} />;
          })}
          {running && (
            <div className="theirs writing">
              {live?.thinking && <Thinking text={live.thinking} />}
              {live?.text && <Text>{closed(live.text)}</Text>}
              {run.retryAt
                ? <div className="waiting-on"><p>{run.error && fromServer(run.error)} {t('I will try again at {time}.', { time: new Date(run.retryAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}</p>
                    <button disabled={action.busy} onClick={() => void action.run(() => api.post(`/runs/${run.id}/retry`))}>{t('Try now')}</button></div>
                : null}
            </div>
          )}
          {state.queued.map((text, i) => <div key={i} className="mine queued"><p>{text}</p><small>{t('I will read this before my next step.')}</small><button className="plain small" disabled={action.busy} onClick={() => void action.run(() => api.post(`/conversations/${id}/stop`))}>{t('Do this now')}</button></div>)}
          {state.pendingRuns > 0 && <p className="quiet">{t('Asked again while this was going on. The task runs again after this.')}</p>}
          {approvals.map((a) => <ApprovalCard key={a.id} approval={a} />)}
          {approvals.length > 1 && !approvals.some((a) => a.tool === 'browser_act') && <div className="row"><button disabled={action.busy} onClick={() => void action.run(async () => { for (const a of approvals) await api.post(`/approvals/${a.id}`, { approve: true, always: false }); })}>{t('Approve all ({number})', { number: approvals.length })}</button></div>}
          {finished && !state.settled && state.taskId && lastAsked?.source === 'task' && <LaterButtons taskId={state.taskId} onDone={() => void api.patch(`/conversations/${id}`, { settled: true }).catch(() => {})} />}
          {!running && planned && <NotifyOffer />}
          {run?.status === 'stopped' && <p className="quiet stopped">{t('You stopped this.')} {run.error && fromServer(run.error)}{again && idle && <><br /><button className="plain small" disabled={action.busy} onClick={again}><Icon name="again" />{t('Try again')}</button></>}</p>}
          {run?.status === 'error' && (
            <div className="notice" role="alert"><p>{run.error && fromServer(run.error)}</p>
              <button disabled={action.busy} onClick={() => void action.run(() => api.post(`/runs/${run.id}/retry`))}>{t('Continue')}</button></div>
          )}
          <Notice>{action.error || error}</Notice>
          <div className={`presence ${(running && !inRow) || speaking ? '' : 'resting'} ${inRow ? 'gone' : ''}`}>
            <Mascot mood={speaking ? 'talking' : running ? 'thinking' : 'idle'} />
            {running && !inRow && !live?.text && !run.retryAt && <p className="working">{t('Working on it')}<Elapsed since={own?.createdAt} /></p>}
          </div>
          {running && !inRow && !live?.text && !run.retryAt && <div className="to-come" aria-hidden="true"><i /><i /><i /></div>}
          {loading && running && <p className="quiet slow-page"><SlowPage key={loading.id} since={loading.createdAt} /></p>}
        </div>
      </div>

      {!state.parentId && <div className="column dock">
        {below && <button className="round to-end" aria-label={t('To the newest text')} onClick={() => { const el = scroller.current!; el.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }}><Icon name="arrow" />{running && <i />}</button>}
        {editing && idle && <p className="editing">{t('Editing your message. The answers after it will be replaced.')}<button className="plain small" onClick={() => setEditing(undefined)}>{t('Cancel')}</button></p>}
        <Composer key={editing && idle ? `edit-${editing.id}` : id} draftKey={editing && idle ? `edit-${editing.id}` : id} initialFiles={editing && idle ? editing.files : undefined} autoFocus={!!editing || matchMedia('(pointer: fine)').matches}
          placeholder={running ? t('Add something while I work') : t('Reply')} working={running}
          toRequest={(text, files, clientId) => ({ path: `/conversations/${id}/messages`, body: { text, files, clientId, ...(editing && idle ? { replaces: editing.id } : {}) } })}
          onSend={async ({ path, body }) => {
            pinned.current = true;
            await api.post(path, body);
            if (editing) localStorage.removeItem(`draft:edit-${editing.id}`);
            setEditing(undefined);
          }}
          onStop={() => void action.run(() => api.post(`/conversations/${id}/stop`))}>
          {canChoose && <button type="button" className="plain model" aria-label={t('Model: {name}', { name: modelName(state.model) })} onClick={() => setPicking(true)}><Icon name="spark" /><span>{modelWord(state.model)}</span><Icon name="down" /></button>}
          {(canLive || speech) && <button type="button" className="plain speak-live" aria-label={t('Talk')} onClick={() => { if (canLive) unlockLive(); else unlockSpeech(); setTalking(true); }}><Icon name="talk" /></button>}
        </Composer>
      </div>}
      {browsing && <BrowserSheet id={id} onClose={() => setBrowsing(false)} />}
      {talking && canLive && <Live conversationId={id} onClose={() => setTalking(false)} />}
      {talking && !canLive && <Talk state={state} send={(text) => send(text, [], { spoken: true })} onClose={() => setTalking(false)} />}
      {picking && <ModelSheet current={state.model} onClose={() => setPicking(false)}
        onPick={(model) => void action.run(async () => { await api.patch(`/conversations/${id}`, { model }); await reload(); setPicking(false); })} />}
    </main>
  );
}
