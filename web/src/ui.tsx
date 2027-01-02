import { createContext, isValidElement, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, type Approval, type Models, type Permission, type Settings } from './api';
import { useOpenFile } from './files';
import { argName, modelName, toolTitle } from './format';
import { useAction, useCopy, useHeading, useResource } from './hooks';
import { highlight } from './highlight';
import { fromServer, t } from './i18n';
import { Corner, Mascot } from './Mascot';

/** Whether this server can turn speech into text. */
export const SpeechContext = createContext(false);
/** The voice service for live talking, when this server has one. */
export const LiveContext = createContext<Settings['live']>(null);

/** What the role of this person allows. */
export const CanContext = createContext<Permission[]>([]);
export const useCan = () => { const allowed = useContext(CanContext); return (permission: Permission) => allowed.includes(permission); };

/** The key that this server signs its notifications with. */
export const PushKey = createContext('');
/** Files that came out of an answer. Their names in the text can be tapped. */
export const FileNames = createContext<string[]>([]);

const PATHS = {
  people: 'M9 5a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7zM2.500 20c0-3.500 3-5.500 6.500-5.500s6.500 2 6.500 5.500M15.500 5.300a3.500 3.500 0 0 1 0 6.400M17.500 14.900c2.400.700 4 2.500 4 5.100', key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 12.500L20 4M16.500 7.200l3 3M13.500 10l2 2',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c0-4 3.500-6 8-6s8 2 8 6',
  arrow: 'M12 5v14M6 13l6 6 6-6', pause: 'M8 6v12M16 6v12', play: 'M8 5l11 7-11 7z', undo: 'M5 12a7 7 0 1 0 2-5L5 9M5 4v5h5', mail: 'M4 6h16v12H4zM4 7l8 6 8-6', calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', tick: 'M4 4h16v16H4zM8 12l3 3 5-6', home: 'M4 11l8-7 8 7v9H4zM10 20v-6h4v6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4', spark: 'M12 3l2 6.5 6.5 2.5-6.5 2.5L12 21l-2-6.5L3.500 12 10 9.500z', phone: 'M7 3h10v18H7zM11 18h2', plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4', shield: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6zM9 12l2 2 4-4', bars: 'M5 20v-7M12 20V5M19 20v-11', hat: 'M4 9l8-4 8 4-8 4zM7 11v5c3 2 7 2 10 0v-5',
  alert: 'M12 8v5M12 16.5h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', picture: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01', table: 'M4 5h16v14H4zM4 10h16M10 5v14', code: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  plus: 'M12 5v14M5 12h14', send: 'M12 19V5M6 11l6-6 6 6', stop: 'M7 7h10v10H7z', clip: 'M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8L10 17a1.7 1.7 0 0 1-2.4-2.4L15 7',
  back: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', chat: 'M4 5h16v11H9l-5 4z', clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  note: 'M6 3h12v18l-6-4-6 4z', file: 'M7 3h7l5 5v13H7zM14 3v5h5', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12l5 5 9-10', down: 'M7 10l5 5 5-5',
  pen: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4', talk: 'M5 10v4M9 7v10M13 4v16M17 8v8M21 11v2', globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  copy: 'M9 9h10v11H9zM15 9V4H5v11h4', card: 'M4 5h16v14H4zM9 9a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6.5 16h5M14.5 10h3M14.5 14h3', again: 'M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4',
  board: 'M4 4h7v9H4zM13.500 4H20v5h-6.500zM13.500 11.500H20V20h-6.500zM4 15.500h7V20H4z', sound: 'M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 0 1 0 6',
};
export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg className={name === 'back' || name === 'next' ? 'icon turns' : 'icon'} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

/** The heading of a screen. */
export function Title({ children, dir }: { children: string; dir?: 'auto' }) {
  return <h1 ref={useHeading(children)} tabIndex={-1} dir={dir}>{children}</h1>;
}

/** The name the user gave the assistant. */
export const NameContext = createContext('');

export const Mark = Corner;

/** Something that went wrong. It comes into view, because the button that was tapped can be far away on a long page. */
export function Notice({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const shown = !!children;
  useEffect(() => { if (shown) ref.current?.scrollIntoView({ block: 'nearest' }); }, [shown]);
  return shown ? <p ref={ref} className="notice" role="alert"><Icon name="alert" /><span>{children}</span></p> : null;
}

/** Something could not be loaded, which is not the same as that there is nothing. */
export const Failed = ({ children, onRetry }: { children: ReactNode; onRetry: () => void }) => <div className="notice failed-load" role="alert"><Icon name="alert" /><p>{children}</p><button onClick={onRetry}>{t('Try again')}</button></div>;

/** Grey bars in the place of what is still coming. Shown only when it takes a moment. */
export const Loading = ({ like = 'cards' }: { /** Looks like what is coming, so that little moves when it is there. */ like?: 'cards' | 'rows' | 'chat' }) => <div className={`loading ${like}`} role="status"><span className="unseen">{t('Loading…')}</span><i /><i /><i /><i /></div>;

/** A page or list without anything on it yet. */
export const Empty = ({ children, action, sorry, working }: { children: ReactNode; action?: ReactNode; /** Something is coming. */ working?: boolean; /** It went wrong, so this is no time to sleep. */ sorry?: boolean }) => <div className="empty" role={sorry ? 'alert' : undefined}><Mascot mood={sorry ? 'sorry' : working ? 'thinking' : 'asleep'} /><p>{children}</p>{action}</div>;

function Code({ children }: { children?: ReactNode }) {
  const { copied, copy } = useCopy();
  const box = useRef<HTMLPreElement>(null);
  const { className, children: text } = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : {};
  const coloured = className?.includes('language-') && typeof text === 'string';
  const language = /language-([\w+#-]+)/.exec(className ?? '')?.[1] ?? '';
  return <div className="code" dir="ltr"><span className="language">{language}</span><pre ref={box} tabIndex={0}>{coloured ? <code>{highlight(text, language)}</code> : children}</pre><button className="plain" aria-label={copied ? t('Copied') : t('Copy code')} onClick={() => copy(box.current!.innerText)}><Icon name={copied ? 'check' : 'copy'} /></button></div>;
}

/** Models point to files in the workspace in several ways, such as sandbox:/a.pdf, /workspace/a.pdf or a.pdf. */
const FILE = 'workspace:';
const address = (url: string) => {
  const file = /^(?:sandbox:|file:\/\/)?\/*(?:workspace\/+)?(.+)$/.exec(url)?.[1];
  return file && !/^([a-z][\w+.-]*:|#|\/\/)/i.test(url.replace(/^(sandbox|file):/, '')) ? FILE + file : defaultUrlTransform(url);
};
function Link({ href, children }: { href: string; children: ReactNode }) {
  const open = useOpenFile();
  if (/^#\/|^mailto:/.test(href)) return <a href={href}>{children}</a>;
  if (!href.startsWith(FILE)) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
  let path = href.slice(FILE.length);
  try { path = decodeURIComponent(path); } catch { /* it has a real percent sign */ }
  return <a href="#" onClick={(e) => { e.preventDefault(); open(path); }}>{children}</a>;
}
/** Bold words and code. Models write the names of files this way. */
function Named({ tag: Tag, children }: { tag: 'strong' | 'code'; children?: ReactNode }) {
  const files = useContext(FileNames);
  const open = useOpenFile();
  const path = typeof children === 'string' ? files.find((f) => f === children || f.split('/').at(-1) === children) : undefined;
  return <Tag>{path ? <a href="#" onClick={(e) => { e.preventDefault(); open(path); }}>{children}</a> : children}</Tag>;
}

type Part = { type: string; align?: (string | null)[]; value?: string; children?: Part[]; data?: { hProperties?: Record<string, string> } };
const wordsOf = (n: Part): string => n.value ?? n.children?.map(wordsOf).join('') ?? '';
type Leaf = { type: string; value?: string; children?: Leaf[]; data?: { hName: string } };
const SMALL = '⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉';
/** Small digits come from several fonts when they are written as signs of their own, so they are drawn as ordinary ones. */
const raise = () => (tree: unknown) => {
  const walk = (node: Leaf) => {
    node.children = node.children?.flatMap((n) => (n.type !== 'text' ? (walk(n), [n]) : n.value!.split(/([⁰¹²³⁴⁵⁶⁷⁸⁹]+|[₀₁₂₃₄₅₆₇₈₉]+)/).filter(Boolean).map((part) => {
      const at = SMALL.indexOf(part[0]);
      return at < 0 ? { type: 'text', value: part } : { type: 'emphasis', data: { hName: at < 10 ? 'sup' : 'sub' }, children: [{ type: 'text', value: [...part].map((c) => SMALL.indexOf(c) % 10).join('') }] };
    })));
  };
  walk(tree as Leaf);
};

/** Gives each cell the name of its column, for phones, where a table with much text is shown as cards. */
const nameCells = () => (tree: Part) => {
  for (const node of tree.children ?? []) {
    if (node.type !== 'table') { nameCells()(node); continue; }
    const [head, ...rows] = node.children!.map((r) => r.children!);
    const names = head.map(wordsOf);
    // One or two columns with sentences still fit beside a first column that stays in place.
    const long = names.map((_, i) => i > 0 && rows.some((r) => r[i] && wordsOf(r[i]).length > 32));
    if (long.filter(Boolean).length > 2 || long.length > 4 || (long.length > 3 && long.filter(Boolean).length > 1)) node.data = { hProperties: { className: 'wordy' } };
    // Only short things such as amounts are easier to compare at the right side.
    node.align = node.align?.map((side, i) => (rows.some((r) => r[i] && wordsOf(r[i]).length > 14) ? null : side));
    for (const row of rows) row.forEach((cell, i) => { cell.data = { hProperties: { 'data-label': names[i] ?? '', className: long[i] ? 'long' : wordsOf(cell).length < 27 ? 'short' : 'some' } }; });
  }
};

type Hast = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Hast[] };
const TICKS = 'ticks';
/** One line of a checklist. What is ticked is kept on this device, per conversation. */
function Item({ node, className, children }: { node?: unknown; className?: string; children?: ReactNode }) {
  const li = node as Hast | undefined;
  const isTask = !!className?.includes('task-list-item');
  const all = (n: Hast): Hast[] => (n.tagName === 'ul' || n.tagName === 'ol' ? [] : [n, ...(n.children ?? []).flatMap(all)]);
  const parts = isTask && li ? (li.children ?? []).flatMap(all) : [];
  const text = parts.map((n) => n.value ?? '').join('').trim();
  const key = `${location.hash.split('/').slice(1, 3).join('/')} ${text}`;
  const [on, setOn] = useState<boolean>(() => (JSON.parse(localStorage.getItem(TICKS) ?? '{}') as Record<string, boolean>)[key] ?? !!parts.find((n) => n.tagName === 'input')?.properties?.checked);
  if (!isTask) return <li className={className}>{children}</li>;
  const tick = () => {
    const kept = Object.entries({ ...JSON.parse(localStorage.getItem(TICKS) ?? '{}') as Record<string, boolean>, [key]: !on }).slice(-500);
    localStorage.setItem(TICKS, JSON.stringify(Object.fromEntries(kept)));
    setOn(!on);
  };
  return <li className={`tick ${on ? 'on' : ''}`}><input type="checkbox" checked={on} aria-label={text} onChange={tick} /><div onClick={(e) => { e.stopPropagation(); if (!(e.target as Element).closest('a, button, input')) tick(); }}>{children}</div></li>;
}

/** Formatting is slow on a phone, so it is only done again when the text changes. */
export const Text = memo(function Text({ children }: { children: string }) {
  return (
    <div className="prose" dir="auto">
      <Markdown
        remarkPlugins={[remarkGfm, nameCells, raise]}
        urlTransform={address}
        components={{
          a: ({ href, children }) => <Link href={href ?? ''}>{children}</Link>,
          // Loading an image from an address the model wrote could leak data, so it becomes a link.
          img: ({ src, alt }) => <Link href={String(src ?? '')}>{alt || t('Image')}</Link>,
          li: Item, input: () => null, // the box of a checklist is drawn by its line
          pre: Code, strong: ({ children }) => <Named tag="strong">{children}</Named>, code: ({ children }) => <Named tag="code">{children}</Named>,
          table: ({ children, className }) => <div className="scroll" dir="auto" tabIndex={0}><table className={className}>{children}</table></div>,
        }}
      >{children}</Markdown>
    </div>
  );
});

export function Sheet({ title, wide, keep, look = '', by, onClose, children }: { title: string; wide?: boolean; look?: string; /** The button it belongs to: where there is room it opens beside that. */ by?: string; /** What is typed in it is not lost by a tap beside it. */ keep?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const sheet = ref.current!, button = by && matchMedia('(min-width: 52rem) and (min-height: 40rem)').matches ? document.querySelector(by)?.getBoundingClientRect() : undefined;
    if (button) {
      const above = button.top > innerHeight / 2;
      sheet.classList.add('by-button');
      sheet.style.maxHeight = `${(above ? button.top : innerHeight - button.bottom) - 24}px`;
      sheet.style.inset = `${above ? 'auto' : `${button.bottom + 8}px`} auto ${above ? `${innerHeight - button.top + 8}px` : 'auto'} ${Math.max(16, Math.min(button.left, innerWidth - 26 * 16))}px`;
    }
    const before = document.activeElement as HTMLElement | null;
    sheet.showModal();
    // A browser would start at the cross. What has to be filled in goes first, but not on a phone, where the keyboard would cover the rest.
    if (matchMedia('(pointer: fine)').matches) sheet.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => { if (!document.activeElement || document.activeElement === document.body || sheet.contains(document.activeElement)) before?.focus(); };
  }, []);
  // Going back closes the sheet, and not the page behind it.
  useEffect(() => {
    const mark = { sheet: Math.random() };
    history.pushState(mark, '');
    const back = () => { if (history.state?.sheet !== mark.sheet) ref.current?.close(); };
    addEventListener('popstate', back);
    return () => { removeEventListener('popstate', back); setTimeout(() => { if (history.state?.sheet === mark.sheet) history.back(); }); };
  }, []);
  return (
    <dialog ref={ref} className={`sheet ${wide ? 'wide' : ''} ${look}`} aria-label={title} onClose={onClose} onClick={(e) => !keep && e.target === ref.current && ref.current.close()}>
      <header><h2>{title}</h2><button className="plain" aria-label={t('Close')} onClick={() => ref.current?.close()}><Icon name="close" /></button></header>
      {children}
    </dialog>
  );
}

const TIERS = { fast: ['Fast', 'Quick answers and simple work. Costs the least.'], balanced: ['Balanced', 'Good for most things.'], smart: ['Most capable', 'For difficult work. Slower, and costs the most.'] } as const;

export function ModelSheet({ current, all: everything, onPick, onClose }: { current: string; /** Also those that people in this organization may not use. */ all?: boolean; onPick: (id: string) => void; onClose: () => void }) {
  const { data, error } = useResource<Models>(everything ? '/models?all=1' : '/models');
  const [query, setQuery] = useState('');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = data?.models.filter((m) => words.every((w) => `${m.id} ${m.name} ${modelName(m.id)}`.toLowerCase().includes(w))) ?? [];
  const picks = (Object.keys(TIERS) as (keyof typeof TIERS)[]).flatMap((tier) => data?.models.filter((m) => m.tier === tier) ?? []);
  const several = new Set(picks.map((m) => m.provider)).size > 1;
  const option = (m: Models['models'][number], title: string, note = '', name = '') => (
    <button key={m.id} className="option" aria-pressed={m.id === current} onClick={() => onPick(m.id)}>
      <span>{title}{note && <small>{note}</small>}{name && <small>{name}</small>}</span><span className="chosen">{m.id === current && <Icon name="check" />}</span>
    </button>
  );
  const all = <>
    <input type="search" className="search" placeholder={t('Search models')} aria-label={t('Search models')} value={query} onChange={(e) => setQuery(e.target.value)} />
    {!found.length && <p className="quiet">{query ? t('No model matches that.') : t('No models found. Add a provider key to the .env file on your server.')}</p>}
    {found.map((m, i) => {
      const title = m.name === m.id.slice(m.id.indexOf(':') + 1) ? modelName(m.id) : m.name;
      return <div key={m.id}>{m.provider !== found[i - 1]?.provider && <h3>{m.provider}</h3>}{option(m, title)}</div>;
    })}
  </>;
  return (
    <Sheet title={t('Choose a model')} by=".composer .model" onClose={onClose}>
      <div className="options">
        <Notice>{error || data?.errors.map((e) => `${e.provider}: ${fromServer(e.message)}`).join(' ')}</Notice>
        {!data && !error && <Loading like="rows" />}
        {picks.length > 0
          ? <>{picks.map((m) => option(m, t(TIERS[m.tier!][0]), t(TIERS[m.tier!][1]), `${modelName(m.id)}${several ? `, ${m.provider}` : ''}`))}
              <details open={!!current && !picks.some((m) => m.id === current)}><summary>{t('All models')}</summary>{all}</details></>
          : data && all}
      </div>
    </Sheet>
  );
}

/** What is not needed often, behind three dots. */
export function Menu({ children, of }: { children: ReactNode; /** What it is about, for who cannot see the row it is in. */ of?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => { if (ref.current?.open && !(e.type === 'keydown' ? (e as KeyboardEvent).key !== 'Escape' : ref.current.contains(e.target as Node))) ref.current.open = false; };
    addEventListener('pointerdown', close);
    addEventListener('keydown', close);
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', close); };
  }, []);
  return <details ref={ref} className="menu" onToggle={(e) => {
    // Near the bottom of the screen it opens upwards.
    const box = e.currentTarget, panel = box.querySelector('div')!, room = box.closest('main, dialog')?.getBoundingClientRect().bottom ?? innerHeight;
    box.classList.toggle('up', box.open && box.getBoundingClientRect().bottom + panel.offsetHeight + 8 > room);
  }} onClick={(e) => { if ((e.target as Element).closest('button, a')) { ref.current!.open = false; ref.current!.querySelector('summary')!.focus(); } }}><summary className="plain" aria-label={of ? `${t('More')}: ${of}` : t('More')}><Icon name="more" /></summary><div>{children}</div></details>;
}

const show = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

/** The one loud element in the app: something will not happen until the user decides. */
export function ApprovalCard({ approval, where }: { approval: Approval; where?: boolean }) {
  const { busy, error, run } = useAction();
  const decide = (approve: boolean, always = false) => run(() => api.post(`/approvals/${approval.id}`, { approve, always }));
  // Someone who works without a mouse goes on at the next question, or at the top of the page.
  useEffect(() => () => { setTimeout(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('main .approval h3, main h1')?.focus({ preventScroll: true });
  }); }, []);
  const raw = Object.entries(approval.args).map(([k, v]) => <div key={k}><dt>{argName(k)}</dt><dd dir="auto">{show(v)}</dd></div>);
  const details = <dl>{approval.question ? approval.details.map((d, i) => <div key={i}>{d.name && <dt>{d.name}</dt>}<dd dir="auto">{d.text}</dd></div>) : raw}</dl>;
  // Between other things a long one takes one line. Nobody can approve it there without having seen all of it.
  const gist = approval.details[0]?.text;
  const brief = where && !!approval.question && approval.details.map((d) => d.text).join().length > 90;
  const [open, setOpen] = useState(false);
  const title = approval.question || t('{action}?', { action: toolTitle(approval.tool) });
  const whole = <>
    {where && <a className="quiet" dir="auto" href={`#/c/${approval.conversationId}`}>{approval.title}</a>}
    {details}
    {approval.question && approval.tool.includes('__') && <details><summary>{t('Everything that is sent')}</summary><dl>{raw}</dl></details>}
  </>;
  const choices = <>
    <Notice>{error}</Notice>
    <div className="row choices">
      <button className="primary" disabled={busy} onClick={() => decide(true)}>{t('Approve')}</button>
      <button disabled={busy} onClick={() => decide(false)}>{t('Decline')}</button>
      {approval.canAlways && <button className="plain" disabled={busy} onClick={() => decide(true, true)}>{approval.tool === 'browser_act' ? t('Always allow, except for orders and sending') : t('Always allow this: {action}', { action: toolTitle(approval.tool) })}</button>}
    </div>
  </>;
  if (brief) return (
    <section className="approval short">
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}><span><h3>{title}</h3><span className="gist" dir="auto">{gist}</span></span><b>{t('View')}</b></button>
      {open && <Sheet title={title} onClose={() => setOpen(false)}><div className="asks">{whole}</div><div className="foot">{choices}</div></Sheet>}
    </section>
  );
  return (
    <section className="approval">
      <h3 tabIndex={-1}>{title}</h3>
      {whole}
      {choices}
      {!where && <small>{t('If you write a message instead, this is not carried out.')}</small>}
    </section>
  );
}

/** Turns what a browser says about itself into something a person recognises. */
export function deviceName(agent: string) {
  const system = /iPhone|iPad|Android|Windows|Mac|CrOS|Linux/.exec(agent)?.[0];
  const browser = /Edg|OPR|Firefox|SamsungBrowser|Chrome|Safari/.exec(agent)?.[0];
  const names: Record<string, string> = { Edg: 'Edge', OPR: 'Opera', SamsungBrowser: 'Samsung Internet', CrOS: 'Chromebook' };
  return system && browser ? t('{browser} on {system}', { browser: names[browser] ?? browser, system: names[system] ?? system }) : agent;
}
