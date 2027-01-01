import { api, isNative, type Device } from './api';
import { t } from './i18n';

const webSupported = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window;
export const pushSupported = () => isNative || webSupported();
const native = () => import('./native');

async function webSubscription() {
  if (!webSupported()) return null;
  return (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;
}

/** Whether this device is registered, both here and at the server. */
export async function pushOn() {
  const here = isNative ? await (await native()).nativeOn() : !!await webSubscription();
  return here && (await api.get<Device[]>('/devices')).some((d) => d.current && d.push);
}

async function subscribe(publicKey: string) {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  await api.post('/push', subscription.toJSON());
}

export async function enablePush(publicKey: string) {
  if (isNative) return (await native()).enableNative();
  if (await Notification.requestPermission() !== 'granted') throw new Error(t('Notifications are blocked for this site. Allow them in your browser settings first.'));
  await subscribe(publicKey);
}

/** The server forgets a device that was signed out. When it is still subscribed, it says so again. */
export async function renewPush(publicKey: string) {
  if (isNative) return (await native()).renewNative();
  const subscription = await webSubscription();
  if (!subscription) return;
  const made = new Uint8Array(subscription.options.applicationServerKey ?? new ArrayBuffer(0));
  const current = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  // A server that was set up again has another key, and cannot use the old subscription.
  if (made.length !== current.length || made.some((b, i) => b !== current[i])) { await subscription.unsubscribe(); await subscribe(publicKey); }
  else await api.post('/push', subscription.toJSON());
}

export async function disablePush() {
  if (isNative) return (await native()).disableNative();
  const subscription = await webSubscription();
  if (!subscription) return;
  await api.delete(`/push?endpoint=${encodeURIComponent(subscription.endpoint)}`);
  await subscription.unsubscribe();
}
