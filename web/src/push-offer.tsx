import { useContext, useEffect, useState } from 'react';
import { useAction } from './hooks';
import { t } from './i18n';
import { enablePush, pushOn, pushSupported } from './push';
import { Notice, PushKey } from './ui';

const LATER = 'no-push-offer';
/** Something was planned while this device cannot be told about it. */
export function NotifyOffer() {
  const key = useContext(PushKey);
  const [show, setShow] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (!key || localStorage.getItem(LATER)) return;
    void pushOn().then((on) => setShow(!on), () => {});
  }, [key]);
  if (!show) return null;
  const later = () => { localStorage.setItem(LATER, '1'); setShow(false); };
  return (
    <section className="card">
      <h3>{t('Get a notification?')}</h3>
      <p>{t('Notifications are off on this device, so you would only see this when you open the app.')}</p>
      {!pushSupported() && <p className="quiet">{t('Not available here. Notifications need a secure (https) address, and on an iPhone or iPad the app must first be added to the Home Screen from Safari’s share menu.')}</p>}
      <div className="row">
        {pushSupported() && <button className="primary" disabled={busy} onClick={() => run(async () => { await enablePush(key); setShow(false); })}>{t('Turn on notifications')}</button>}
        <button onClick={later}>{t('Not now')}</button>
      </div>
      <Notice>{error}</Notice>
    </section>
  );
}
