import { useEffect, useState } from 'react';
import { api, type Conversation, type Found } from '../api';
import { when } from '../format';
import { plainText } from '../Reminder';
import { Icon, Notice } from '../ui';
import { RecentlyDeleted } from '../RecentlyDeleted';
import { useGone } from '../undo';
import { go, useAction } from '../hooks';
import { locale, t, type Key } from '../i18n';

const STATUS: Partial<Record<Conversation['status'], Key>> = { running: 'Working', waiting: 'Needs you' };

const ConversationList = ({ conversations, current, plain }: { conversations: Conversation[]; current?: string; /** Only the newest, so days say little. */ plain?: boolean }) => {
  const gone = useGone();
  const today = new Date().setHours(0, 0, 0, 0);
  const groupOf = (c: Conversation) => (Date.parse(c.updatedAt) >= today ? t('Today') : Date.parse(c.updatedAt) >= today - 86_400_000 ? t('Yesterday') : t('Earlier'));
  const shown = conversations.filter((c) => !gone(`c/${c.id}`));
  return <ul className={`list ${plain ? 'newest' : ''}`}>
    {shown.map((c, i) => (
      <li key={c.id}>{groupOf(c) !== (shown[i - 1] && groupOf(shown[i - 1])) && !plain && <h3 className="group">{groupOf(c)}</h3>}
        <a href={`#/c/${c.id}`} aria-current={c.id === current ? 'page' : undefined} className={c.unread ? 'unread' : ''}>
          {c.unread && <span className="unseen">{t('Unread')}: </span>}<span className="name" dir="auto">{c.title}</span>
          {STATUS[c.status] ? <span className={`badge ${c.status}`}>{t(STATUS[c.status]!)}</span> : <time>{!plain && groupOf(c) === t('Yesterday') ? new Date(c.updatedAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' }) : when(c.updatedAt)}</time>}
        </a>
      </li>
    ))}
  </ul>;
};

/** The words around the match, so it is clear why a message was found. */
function excerpt(marked: string, query: string) {
  const text = plainText(marked);
  const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  // The search also finds other forms of a word, so look for its beginning when the word itself is not there.
  const at = Math.max(0, plain(query).split(/\s+/).flatMap((w) => [w, w.slice(0, 5), w.slice(0, 4), w.slice(0, 3)]).map((w) => plain(text).indexOf(w)).find((i) => i >= 0) ?? 0);
  // The whole word is marked, wherever the search found its beginning.
  const word = /^[\p{L}\p{N}]*/u.exec(text.slice(at))![0], tidy = (s: string) => s.replace(/\s+/g, ' ');
  return <>{at > 24 ? '…' : ''}{tidy(text.slice(Math.max(0, at - 24), at))}<mark>{word}</mark>{tidy(text.slice(at + word.length, at + 110))}</>;
}

/** The list of conversations, with a search field over their names and everything that was said. */
const FEW = 5;
/** The number at Chats counts these, so they are shown too when they are older. */
const waits = (c: Conversation) => c.unread || c.status === 'waiting';
export function Conversations({ conversations, current, onMore, heading }: { conversations: Conversation[]; current?: string; /** Between other things: only the newest, and the rest and the search field on request. */ heading?: boolean; /** Set when there may be older ones. */ onMore?: () => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found>();
  const [error, setError] = useState('');
  const [searching, setSearching] = useState(!heading);
  const [all, setAll] = useState(!heading);
  const asking = useAction();
  const wanted = query.trim();
  useEffect(() => {
    setError('');
    if (!wanted) return setFound(undefined);
    let old = false;
    const timer = setTimeout(() => {
      api.get<Found>(`/search?q=${encodeURIComponent(wanted)}`).then((f) => { if (!old) setFound(f); }, (e: Error) => { if (!old) setError(e.message); });
    }, 250);
    return () => { old = true; clearTimeout(timer); };
  }, [wanted]);
  if (!conversations.length) return <RecentlyDeleted kind="conversation" />;
  return <>
    {heading && <div className="section-head"><h2>{t('Conversations')}</h2>{!searching && <button className="plain" aria-label={t('Search conversations')} onClick={() => setSearching(true)}><Icon name="search" /></button>}</div>}
    {searching && <input type="search" autoFocus={heading} className="search" placeholder={t('Search conversations')} aria-label={t('Search conversations')} value={query} onChange={(e) => setQuery(e.target.value)} />}
    <Notice>{error}</Notice>
    {!wanted || !found ? <><ConversationList conversations={all ? conversations : conversations.filter((c, i) => i < FEW || waits(c))} current={current} plain={!all} />{!all && conversations.length > FEW && <button className="plain small all" onClick={() => setAll(true)}>{t('All conversations')}<Icon name="down" /></button>}{all && onMore && <button className="earlier" onClick={onMore}>{t('Show older conversations')}</button>}{all && <RecentlyDeleted kind="conversation" />}</> : (
      <div className="found">
        {found.conversations.length > 0 && <ConversationList conversations={found.conversations} current={current} />}
        {/* One place per conversation is enough to find it back. */}
        <ul className="list">{found.messages.filter((m, i) => !found.conversations.some((c) => c.id === m.conversationId) && found.messages.findIndex((x) => x.conversationId === m.conversationId) === i).map((m) => (
          <li key={m.id}><a className="hit" href={`#/c/${m.conversationId}/${m.id}`}><span className="name">{m.title}<small>{m.role === 'user' ? `${t('You')}: ` : ''}{excerpt(m.text, wanted)}</small></span><time>{when(m.createdAt)}</time></a></li>
        ))}</ul>
        {!found.conversations.length && !found.messages.length && <p className="empty">{t('Nothing found for “{words}”.', { words: wanted })}</p>}
        {!found.messages.length && <button disabled={asking.busy} onClick={() => void asking.run(async () => {
          const { id } = await api.post<Conversation>('/conversations', { text: t('Look in our earlier conversations and files for this: {words}', { words: wanted }) });
          go(`c/${id}`);
        })}>{t('Ask me to look for it')}</button>}
        <Notice>{asking.error}</Notice>
      </div>
    )}
  </>;
}
