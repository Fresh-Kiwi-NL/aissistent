import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { useAction } from './hooks';
import { Icon, Notice, Sheet } from './ui';
import { t } from './i18n';

type View = { url: string; title: string; image: string; width: number; height: number; secret: boolean; focused: string; dialog: string; said: string };

/** The page the assistant has open. What the user types here goes to the page only, not into the conversation. */
export function BrowserSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [view, setView] = useState<View>();
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const action = useAction();
  const busy = useRef(false);
  const [round, setRound] = useState(0);
  const path = `/conversations/${id}/browser`;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (!busy.current) {
        try {
          const next = await api.get<View>(path);
          if (!stopped && !busy.current) { setView(next); setError(''); }
        } catch (e) { if (!stopped) setError((e as Error).message); }
      }
      if (!stopped) timer = setTimeout(refresh, 1200);
    };
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [path, round]);

  const step = (input: Record<string, unknown>) => action.run(async () => {
    busy.current = true;
    try { setView(await api.post<View>(path, input)); } finally { busy.current = false; }
  });
  if (!view) return (
    <Sheet title={t('Browser')} onClose={onClose}>
      {error ? <><Notice>{error}</Notice><div className="row"><button className="primary" onClick={() => { setError(''); setRound(round + 1); }}>{t('Try again')}</button><button onClick={onClose}>{t('Close')}</button></div></>
        : <p className="quiet" role="status">{t('Loading the page…')}</p>}
    </Sheet>
  );
  return (
    <Sheet title={t('Browser')} wide onClose={onClose}>
      <p className="quiet address">{view.url}</p>
      <Notice>{action.error || error}</Notice>
      {view.dialog && <div className="approval"><h3>{t('The site asks')}</h3><p>{view.dialog}</p><div className="row"><button className="primary" disabled={action.busy} onClick={() => void step({ type: 'yes' })}>{t('Yes')}</button><button disabled={action.busy} onClick={() => void step({ type: 'no' })}>{t('No')}</button></div></div>}
      {view.said && <p className="notice" role="status">{t('The site says: {text}', { text: view.said })}</p>}
      <div className="screen">
        {view && <img alt={t('The page {title}', { title: view.title })} src={`data:image/jpeg;base64,${view.image}`} onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          void step({ type: 'click', x: ((e.clientX - box.left) / box.width) * view.width, y: ((e.clientY - box.top) / box.height) * view.height });
        }} />}
      </div>
      <p className="unseen" role="status">{view?.focused && t('Selected: {name}', { name: view.focused })}</p>
      <form className="row type" onSubmit={(e) => { e.preventDefault(); void step({ type: 'text', text }).then((ok) => ok && setText('')); }}>
        <input type={view?.secret ? 'password' : 'text'} autoComplete="off" autoCapitalize="none" placeholder={t('Tap a field above, then type here')} aria-label={t('Text for the selected field')} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="primary" disabled={!text || action.busy}>{t('Type')}</button>
      </form>
      <div className="row">
        <button className="plain" aria-label={t('Back')} onClick={() => step({ type: 'back' })}><Icon name="back" /></button>
        <button onClick={() => step({ type: 'key', text: 'Shift+Tab' })}>{t('Previous field')}</button>
        <button onClick={() => step({ type: 'key', text: 'Tab' })}>{t('Next field')}</button>
        <button onClick={() => step({ type: 'key', text: 'Enter' })}>{t('Enter')}</button>
        <button onClick={() => step({ type: 'key', text: 'Backspace' })}>{t('Erase')}</button>
        <button aria-label={t('Scroll up')} onClick={() => step({ type: 'scroll', y: -700 })}>{t('Up')}</button>
        <button aria-label={t('Scroll down')} onClick={() => step({ type: 'scroll', y: 700 })}>{t('Down')}</button>
      </div>
    </Sheet>
  );
}
