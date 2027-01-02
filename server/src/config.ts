import path from 'node:path';

const env = process.env;
const int = (name: string, fallback: number) => {
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const config = {
  port: int('PORT', 8080),
  /** There is a proxy in front that says in X-Forwarded-For who is calling. */
  trustProxy: !/^(|no|false|off|0)$/i.test(env.TRUST_PROXY ?? ''),
  password: env.ASSISTANT_PASSWORD ?? '',
  timezone: env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  defaultModel: env.DEFAULT_MODEL ?? '',
  dbPath: path.resolve(env.DB_PATH || 'data/assistant.db'),
  workspace: path.resolve(env.WORKSPACE_DIR || 'data/workspace'),
  /** Where the files of each account are, in folders with names that cannot be guessed. Without it, the first account uses "workspace" itself. */
  spacesDir: env.SPACES_DIR ? path.resolve(env.SPACES_DIR) : '',
  webDir: path.resolve(env.WEB_DIR || '../web/dist'),
  searxngUrl: env.SEARXNG_URL ?? '',
  sandboxUrl: env.SANDBOX_URL ?? '',
  /** The Playwright server that runs Chromium, and the port of the proxy that is its only way to the internet. */
  browserUrl: env.BROWSER_URL ?? '',
  browserProxyPort: int('BROWSER_PROXY_PORT', 8081),
  browserProxyHost: env.BROWSER_PROXY_HOST || 'app',
  /** Addresses inside your own network that the browser may open anyway. */
  browserLocalHosts: (env.BROWSER_LOCAL_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  /** Any server with OpenAI's /audio/transcriptions. OpenAI itself is used when only its key is set. */
  speechUrl: env.SPEECH_BASE_URL || (env.OPENAI_API_KEY ? env.OPENAI_BASE_URL || 'https://api.openai.com/v1' : ''),
  speechKey: env.SPEECH_BASE_URL ? env.SPEECH_API_KEY ?? '' : env.OPENAI_API_KEY ?? '',
  speechModel: env.SPEECH_MODEL || 'gpt-transcribe',
  /** Path of the JSON key of a Firebase service account, for notifications in the native apps. */
  fcmAccount: env.FCM_SERVICE_ACCOUNT ?? '',
  fcmUrl: env.FCM_URL || 'https://fcm.googleapis.com',
  /** How long other devices stay quiet while the user has the app open somewhere. */
  notifyDelayMs: int('NOTIFY_DELAY_MS', 6000),
  /** A device counts as being used for this long after someone did something on it. */
  inUseMs: int('IN_USE_MS', 45_000),
  /** A public list of what models cost, to show usage in money. "off" shows only tokens. */
  pricesUrl: env.PRICES_URL || 'https://openrouter.ai/api/v1/models',
  autoTitles: env.AUTO_TITLES !== 'off',
  autoMemory: env.AUTO_MEMORY !== 'off',
  imageModel: env.IMAGE_MODEL ?? '',
  /** The model that gets recordings to write out. "off" turns it off. */
  audioModel: env.AUDIO_MODEL ?? '',
  /** A model that listens and talks at the same time. "off" turns it off; without one, talking works in turns. */
  liveModel: env.LIVE_MODEL ?? '',
  liveUrl: env.LIVE_BASE_URL ?? '',
  liveKey: env.LIVE_API_KEY ?? '',
  liveVoice: env.LIVE_VOICE ?? '',
  /** The voice model that reads spoken updates. "off" leaves that to the voices of the device. */
  readModel: env.READ_MODEL ?? '',
  /** A live conversation is paid by the minute, so it ends when nobody has said anything for this long. */
  liveIdleMs: int('LIVE_IDLE_SECONDS', 300) * 1000,
  vapidSubject: env.PUSH_CONTACT || 'mailto:admin@example.com',
  /** Extra browser origins that may call the API. The native app origins are always allowed. */
  corsOrigins: ['capacitor://localhost', 'https://localhost', 'http://localhost',
    ...(env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)],
  maxOutputTokens: int('MAX_OUTPUT_TOKENS', 32000),
  /** The older part is summarised once a conversation is estimated to be larger than this, or sooner when the model can read less. */
  contextTokens: int('CONTEXT_TOKENS', 100_000),
  /** The unit of the waiting times after a provider error, and how long a connection may be silent. */
  retryUnitMs: int('RETRY_UNIT_MS', 1000),
  silenceMs: int('SILENCE_MS', 10 * 60_000),
  /** A reminder is shown in its own words when the model has not said anything after this long. */
  plainAfterMs: int('PLAIN_AFTER_MS', 75_000),
  pdfMs: int('PDF_MS', 30_000),
  maxSteps: int('MAX_STEPS', 50),
  /** Space for old versions of files. */
  versionBytes: int('VERSIONS_MB', 2000) * 1024 * 1024,
  maxUploadBytes: int('MAX_UPLOAD_MB', 25) * 1024 * 1024,
};
