/** Notifications in the Android and Apple apps, through Firebase. Only loaded inside those apps. */
import { registerPlugin } from '@capacitor/core';
import type { FirebaseMessagingPlugin, Importance } from '@capacitor-firebase/messaging';
import { api, isAndroid, signedIn } from './api';
import { t } from './i18n';

// Not imported from the plugin itself, because that also brings in Firebase for browsers.
const messaging = registerPlugin<FirebaseMessagingPlugin>('FirebaseMessaging');

/** The user's choice on this phone. The server forgets the phone when it is signed out, so it is told again at every start. */
const wanted = {
  get: () => localStorage.getItem('push') === 'on',
  set: (on: boolean) => (on ? localStorage.setItem('push', 'on') : localStorage.removeItem('push')),
};
const allowed = async () => (await messaging.checkPermissions()).receive === 'granted';

const announce = (installation: string) => api.post('/push', { type: 'fcm', token: installation });
let waiting: ((installation: string) => void) | undefined;

const ready = (async () => {
  await messaging.addListener('registered', ({ installationId }) => {
    if (waiting) waiting(installationId);
    // Firebase can give the phone a new address at any time.
    else if (wanted.get() && signedIn()) void announce(installationId).catch(() => {});
  });
  await messaging.addListener('notificationActionPerformed', ({ notification }) => {
    const { conversationId, dashboardId, listenId } = (notification.data ?? {}) as { conversationId?: string; dashboardId?: string; listenId?: string };
    location.hash = listenId ? `/listen/${listenId}` : dashboardId ? `/dashboards/${dashboardId}` : conversationId ? `/c/${conversationId}` : '/tasks';
  });
  if (isAndroid) await messaging.createChannel({ id: 'messages', name: t('Messages'), importance: 4 satisfies Importance.High as Importance });
})();

/** Asks Firebase for the address of this phone and passes it to the server. */
async function register() {
  await ready;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const installation = await new Promise<string>((resolve, reject) => {
      waiting = resolve;
      timer = setTimeout(() => reject(new Error(t('Firebase does not answer. Check your connection and try again.'))), 30_000);
      messaging.register().catch((error: Error) => reject(new Error(t('Firebase could not register this phone. Was the app built with your Firebase settings? ({reason})', { reason: error.message }))));
    });
    await announce(installation);
  } finally {
    waiting = undefined;
    clearTimeout(timer);
  }
}

export const nativeOn = async () => wanted.get() && await allowed();

export async function enableNative() {
  if ((await messaging.requestPermissions()).receive !== 'granted') throw new Error(t('Notifications are blocked for this app. Allow them in the settings of your phone first.'));
  await register();
  wanted.set(true);
}

export async function disableNative() {
  if (!wanted.get()) return;
  wanted.set(false);
  await api.delete('/push');
  await messaging.unregister();
}

/** After every start and sign-in. */
export async function renewNative() {
  await ready;
  if (await nativeOn()) await register();
}
