import { createHash } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import { can } from './accounts.ts';
import { proxyLogin } from './browser-proxy.ts';
import { config } from './config.ts';
import { exec, get, kv } from './db.ts';
import { publish } from './events.ts';
import { inSpace, perSpace, space, type Space } from './space.ts';

/**
 * One browser for the assistant, with one page per conversation. The pages of one person share their cookies, so a
 * site where they signed in once stays signed in. Those of someone else are kept apart from them.
 */
type Session = {
  page: Page; used: number; queue: Promise<unknown>;
  /** Sites where the user approved clicking and typing in this conversation. */
  sites: Set<string>;
  /** How many times in a row a site did not answer. */
  silent: Map<string, number>;
  /** What the user was asked to approve, per element. If the page changed since, the approval does not count. */
  asked: Map<string, string>;
  /** A question in a window of the site, such as "Are you sure?". It was answered with no, and "step" is what brings it back. */
  dialog?: { step: string; text: string };
  /** The question that may be answered with yes, because the user agreed. */
  yes?: string;
  /** What the site said in a window without a question. */
  said?: string;
  /** The last thing the user did here themselves. */
  last?: Input;
  /** The user still has to approve or do something here, so the page is kept open longer. */
  held?: boolean;
};
/** Narrow, so sites use their phone layout and the user can read it on a phone when they take over. */
const VIEW = { width: 560, height: 860 };
const IDLE = 30 * 60_000;
const HELD = 24 * 3_600_000;
const MAX_PAGES = 6;
/** For everyone together, because every open page takes memory. */
const MAX_ALL = 12;
const PART = 24_000;

let browser: Promise<Browser> | undefined;
type Own = { sessions: Map<string, Session>; starting: Map<string, Promise<Session>>; context?: Promise<BrowserContext>; /** Whether it may reach the exceptions in the network of the server. */ local?: boolean };
/** Everyone who has the browser open, for when it stops or gets too full. */
const everyone = new Map<Own, Space>();
const own = perSpace((): Own => ({ sessions: new Map(), starting: new Map() }));

function connect() {
  return (browser ??= chromium.connect(config.browserUrl, { timeout: 15_000 }).then((b) => {
    b.once('disconnected', () => {
      browser = undefined;
      for (const each of everyone.keys()) { each.context = undefined; each.sessions.clear(); }
      everyone.clear();
    });
    return b;
  }, () => { browser = undefined; throw new Error('The browser on the server does not answer. Whoever runs the server can start it again with "docker compose restart browser".'); }));
}

async function openContext() {
  const saved = kv.get('browserState');
  const opened = await (await connect()).newContext({
    viewport: VIEW, timezoneId: config.timezone, serviceWorkers: 'block', acceptDownloads: false,
    proxy: { server: `http://${config.browserProxyHost}:${config.browserProxyPort}`, ...proxyLogin(own().local = can('local')) },
    ...(saved ? { storageState: JSON.parse(saved) } : {}),
  });
  opened.setDefaultTimeout(10_000);
  opened.setDefaultNavigationTimeout(30_000);
  everyone.set(own(), space());
  return opened;
}
/** A role can change while the browser is open. */
const afresh = async () => { const mine = own(); if (mine.context && mine.local !== can('local')) await closeBrowser(); };
const getContext = async () => { await afresh(); const mine = own(); return (mine.context ??= openContext().catch((e) => { mine.context = undefined; throw e; })); };

async function saveState() {
  const current = await own().context;
  if (current) kv.set('browserState', JSON.stringify(await current.storageState({ indexedDB: true }).catch(() => current.storageState())));
}

export async function forgetSignIns() {
  kv.set('browserState', '');
  exec('UPDATE conversations SET page_url = NULL');
  await closeBrowser();
}
/** Closes everything this person has open. Where they are signed in stays saved. */
export async function closeBrowser() {
  const mine = own();
  const current = await mine.context?.catch(() => undefined);
  mine.context = undefined;
  everyone.delete(mine);
  await Promise.all([...mine.sessions.keys()].map(closePage));
  await current?.close().catch(() => {});
}

export async function closePage(conversationId: string) {
  const session = own().sessions.get(conversationId);
  if (!session) return;
  own().sessions.delete(conversationId);
  publish({ type: 'conversation', id: conversationId });
  await session.page.close().catch(() => {});
}
setInterval(() => {
  for (const [mine, target] of [...everyone]) inSpace(target, () => {
    for (const [id, s] of mine.sessions) if (Date.now() - s.used > (s.held ? HELD : IDLE)) void closePage(id);
    if (!mine.sessions.size && !mine.starting.size) void closeBrowser();
  });
}, 60_000).unref();

async function start(conversationId: string) {
  const { sessions, starting } = own();
  const existing = sessions.get(conversationId);
  if (existing && !existing.page.isClosed()) return existing;
  const busy = starting.get(conversationId) ?? newSession(conversationId).finally(() => starting.delete(conversationId));
  starting.set(conversationId, busy);
  return busy;
}
async function newSession(conversationId: string) {
  const page = await (await getContext()).newPage();
  const session: Session = { page, used: Date.now(), queue: Promise.resolve(), sites: new Set(), silent: new Map(), asked: new Map() };
  const follow = (p: Page) => {
    p.on('dialog', (d) => {
      const text = d.message().trim().slice(0, 500) || '?';
      if (d.type() === 'alert') session.said = text;
      if (d.type() === 'alert' || d.type() === 'beforeunload') return void d.accept().catch(() => {});
      const agreed = session.yes === text;
      session.yes = undefined;
      if (agreed) return void d.accept(d.defaultValue()).catch(() => {});
      session.dialog = { step: '', text };
      void d.dismiss().catch(() => {});
    });
    // A site that opens a new tab takes the conversation there, and closing that tab brings it back.
    p.on('popup', (next) => { session.page = next; follow(next); next.once('close', () => { if (session.page === next) session.page = p; }); });
  };
  follow(page);
  const { sessions } = own();
  sessions.set(conversationId, session);
  const oldest = [...sessions].sort((a, b) => +!!a[1].held - +!!b[1].held || a[1].used - b[1].used)[0];
  if (sessions.size > MAX_PAGES && oldest[1] !== session) void closePage(oldest[0]);
  const all = [...everyone].flatMap(([each, target]) => [...each.sessions].map(([id, s]) => ({ target, id, s })));
  const idle = all.filter(({ s }) => !s.held && s !== session).sort((a, b) => a.s.used - b.s.used)[0];
  if (all.length > MAX_ALL && idle) void inSpace(idle.target, () => closePage(idle.id));
  publish({ type: 'conversation', id: conversationId });
  return session;
}
/** The page of this conversation. One that was closed since, for example by a restart, is opened again at its last address. */
async function current(conversationId: string) {
  await afresh();
  const session = own().sessions.get(conversationId);
  if (session && !session.page.isClosed()) {
    session.used = Date.now();
    return { session, reopened: false };
  }
  const url = get<{ page_url: string | null }>('SELECT page_url FROM conversations WHERE id = ?', conversationId)?.page_url;
  if (!url) throw new Error('No page is open. Open an address first.');
  const again = await start(conversationId);
  await inTurn(again, async () => { await again.page.goto(url, { waitUntil: 'domcontentloaded' }).catch((e) => { throw tidy(e); }); await settle(again.page); });
  return { session: again, reopened: true };
}
const remember = async (conversationId: string, page: Page) => {
  if (/^https?:/.test(page.url())) exec('UPDATE conversations SET page_url = ? WHERE id = ?', page.url(), conversationId);
  await saveState();
};
/** Keeps the page as it is while the user has something to do there. */
export const holdPage = async (conversationId: string) => { (await current(conversationId)).session.held = true; };
const CLOSED = 'The page had been closed in the meantime, so this was not done. It is open again at the same address, but what was filled in may be gone. This is the page now:';
/** Steps on one page never overlap, also when the model asks for several at once or the user takes over. */
function inTurn<T>(session: Session, work: () => Promise<T>): Promise<T> {
  const result = session.queue.then(work);
  session.queue = result.catch(() => {});
  return result;
}
const tidy = (error: unknown) => new Error((error as Error).message.replace(/\u001b\[\d+m/g, '').split('\n')[0].slice(0, 300));
const settle = (page: Page) => page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});

const SECRET = 'input[type=password], input[autocomplete^="cc-"], input[autocomplete="one-time-code"]';

/** Card numbers end in a check digit, which tells them from dates and tracking numbers. */
function isCard(found: string) {
  if (/\b(19|20)\d\d-\d\d-\d\d/.test(found)) return false;
  const digits = [...found.replace(/\D/g, '')].reverse().map(Number);
  return digits.reduce((sum, d, i) => sum + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;
}

/** Also finds a card number when other numbers stand next to it, such as the date on which it expires. */
export const hideCards = (text: string): string => text.replace(/\d(?:[ \u00a0\u2009\u202f.-]?\d){12,}/g, (run) => {
  const groups = [...run.matchAll(/\d+/g)];
  for (let i = 0; i < groups.length; i++) {
    for (let j = i; j < groups.length; j++) {
      const end = groups[j].index + groups[j][0].length;
      const part = run.slice(groups[i].index, end);
      const { length } = part.replace(/\D/g, '');
      if (length > 19) break;
      if (length >= 13 && /^[2-6]/.test(part) && isCard(part)) return `${run.slice(0, groups[i].index)}[number hidden]${hideCards(run.slice(end))}`;
    }
  }
  return run;
});

/** Ends the loading of a page when the user presses stop, so the page is free for the next step. */
async function stoppable<T>(page: Page, signal: AbortSignal | undefined, work: () => Promise<T>) {
  signal?.throwIfAborted();
  const stop = () => { void page.evaluate(() => window.stop()).catch(() => {}); };
  signal?.addEventListener('abort', stop, { once: true });
  try { return await work(); } finally { signal?.removeEventListener('abort', stop); }
}

/** The page as text, with a reference for everything that can be used. Secrets the user typed are taken out. */
async function describe(page: Page, part = 1) {
  const secrets = async () => (await Promise.all(page.frames().map((f) => f.locator(SECRET).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)).catch(() => [])))).flat();
  // Before and after, because the page can go on to another one in the meantime.
  const before = await secrets();
  let text = await page.ariaSnapshot({ mode: 'ai', timeout: 15_000 });
  for (const secret of new Set([...before, ...await secrets()])) if (secret) text = text.replaceAll(secret, '[hidden]');
  text = hideCards(text);
  const parts = Math.max(1, Math.ceil(text.length / PART));
  const shown = text.slice((part - 1) * PART, part * PART);
  return `Address: ${page.url()}\nTitle: ${await page.title()}${parts > 1 ? `\nPart ${part} of ${parts}` : ''}\n\n${shown || '(empty page)'}`;
}

export async function openPage(conversationId: string, address: string, signal?: AbortSignal) {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error('Give a full address, starting with https://.');
  const session = await start(conversationId);
  session.held = false;
  return inTurn(session, async () => {
    const response = await stoppable(session.page, signal, () => session.page.goto(url.href, { waitUntil: 'domcontentloaded' })).catch((e) => {
      const times = (session.silent.get(url.host) ?? 0) + 1;
      session.silent.set(url.host, times);
      const { message } = tidy(e);
      throw new Error(times > 1 ? `${message} That is ${times} times now for ${url.host}. Do not try this site again in this answer: say that it does not answer and offer to try again later.` : message);
    });
    session.silent.delete(url.host);
    await settle(session.page);
    await remember(conversationId, session.page);
    return `${response && response.status() >= 400 ? `The site answered with status ${response.status()}.\n` : ''}${await describe(session.page)}`;
  });
}
export const readOpenPage = async (conversationId: string, part?: number) => {
  const { session } = await current(conversationId);
  session.held = false;
  return inTurn(session, () => describe(session.page, part));
};

export type Act = { action: 'click' | 'fill' | 'select' | 'press' | 'back'; ref?: string; text?: string; reason: string };

/** Words on a button that commits the user to something. Checked by the server, whatever the model says about it. */
export const COMMITS = new RegExp(`(?<!\\p{L})(${[
  'pay', 'buy', 'order', 'purchase', 'check ?out', 'book', 'reserve', 'subscribe', 'donate', 'bid', 'send', 'submit', 'post', 'publish', 'share',
  'delete', 'remove', 'cancel', 'confirm', 'sign up', 'register', 'transfer', 'apply', 'agree', 'place', 'ok', 'okay', 'yes', 'save', 'continue', 'proceed', 'complete', 'finish',
  'get', 'claim', 'upgrade', 'accept offer', 'checkout', 'unsubscribe', 'approve', 'deactivate', 'withdraw', 'add to (?:cart|basket|bag)', 'uitschrijven', 'afmelden', 'goedkeuren', 'abmelden', 'genehmigen', 'désabonner', 'approuver', 'aprobar',
  'betaal', 'betalen', 'koop', 'kopen', 'bestel', 'bestellen', 'afrekenen', 'boek', 'boeken', 'reserveer', 'reserveren', 'abonneer', 'doneer', 'verstuur', 'versturen',
  'verzend', 'verzenden', 'plaats', 'plaatsen', 'verwijder', 'verwijderen', 'annuleer', 'annuleren', 'opzeggen', 'bevestig', 'bevestigen', 'akkoord', 'registreer', 'registreren', 'delen', 'ja', 'opslaan', 'doorgaan', 'voltooi', 'voltooien', 'afronden',
  'kaufen', 'bezahlen', 'zahlungspflichtig', 'buchen', 'senden', 'absenden', 'löschen', 'bestätigen', 'kündigen', 'speichern', 'fortfahren', 'abschließen',
  'acheter', 'payer', 'commander', 'réserver', 'envoyer', 'supprimer', 'confirmer', 'valider', 'oui', 'continuer', 'enregistrer', 'terminer', 'comprar', 'pagar', 'reservar', 'enviar', 'eliminar', 'confirmar', 'continuar', 'guardar', 'finalizar',
  'compra', 'encomendar', 'finalizar', 'excluir', 'apagar', 'cancelar', 'assinar', 'publicar', 'transferir', 'salvar', 'concluir', 'sim', 'sí',
  'acquista', 'compra', 'ordina', 'paga', 'prenota', 'invia', 'elimina', 'conferma', 'annulla', 'pubblica', 'iscriviti', 'sì', 'salva', 'continua', 'procedi', 'completa',
  'купить', 'оплатить', 'заказать', 'оформить', 'забронировать', 'отправить', 'удалить', 'подтвердить', 'отменить', 'опубликовать', 'перевести', 'подписаться', 'да', 'сохранить', 'продолжить', 'завершить',
  'شراء', 'اشتر', 'اشتري', 'ادفع', 'دفع', 'الدفع', 'اطلب', 'احجز', 'حجز', 'إرسال', 'أرسل', 'حذف', 'تأكيد', 'إلغاء', 'نشر', 'اشترك', 'تحويل', 'نعم', 'حفظ', 'متابعة', 'إتمام', 'موافق',
].join('|')})(?!\\p{L})|${[
  // These are written without spaces or with signs that are not letters, so they count anywhere in the text.
  'खरीद', 'ख़रीद', 'भुगतान', 'ऑर्डर', 'बुक करें', 'भेजें', 'हटाएं', 'हटाएँ', 'मिटाएं', 'पुष्टि', 'रद्द', 'सबमिट', 'पोस्ट करें', 'हाँ', 'सहेजें', 'सेव करें', 'जारी रखें',
  '购买', '購買', '支付', '付款', '下单', '订购', '结算', '结账', '预订', '预定', '发送', '提交', '删除', '确认', '取消', '发布', '转账', '订阅', '确定', '保存', '继续', '完成',
  '購入', '支払', '注文', '予約', '送信', '削除', '確認', '確定', 'キャンセル', '投稿', '公開', '振込', '申し込', '登録', 'はい', '続ける', '続行', '次へ進む', '完了',
].join('|')}`, 'iu');

/** Buttons that only change what you see. Any other button outside a form asks first, because a site can put anything behind it. */
const HARMLESS = new Set(`next previous prev back forward menu more less show hide see view read all search find close open expand collapse filter filters sort by details info help
  play pause mute home top page pages load results tab tabs list grid map zoom in out language english nederlands deutsch français español the to of and up down left right skip refresh
  volgende vorige terug meer minder toon tonen bekijk bekijken lees alle alles zoek zoeken sluit sluiten open openen uitklappen inklappen sorteer sorteren op info hulp kaart lijst laden resultaten naar boven
  weiter zurück mehr weniger anzeigen ansehen alle suchen suche schließen öffnen filtern sortieren nach hilfe karte liste laden ergebnisse
  suivant précédent retour plus moins voir afficher tout tous rechercher recherche fermer ouvrir filtrer trier par aide carte liste charger résultats
  siguiente anterior volver más menos ver mostrar todo todos buscar cerrar abrir filtrar ordenar por ayuda mapa lista cargar resultados`.split(/\s+/));
const harmless = (words: string) => /\bcookies?\b/i.test(words) || /^[\d\s«»‹›<>←→…]+$/.test(words)
  || (/\p{L}/u.test(words) && words.toLowerCase().match(/\p{L}+/gu)!.every((w) => HARMLESS.has(w)));

/** Names of keys that may be pressed. The browser knows more spellings, such as a line break for Enter, and those would get past the checks. */
const KEY_NAMES = /^(Enter|Space|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|F\d{1,2})$/;
function keyOf(act: Act) {
  const wanted = act.text || 'Enter';
  const parts = wanted.length === 1 ? [wanted] : wanted.split('+');
  const key = ({ ' ': 'Space', '\n': 'Enter', '\r': 'Enter', '\r\n': 'Enter', NumpadEnter: 'Enter', Return: 'Enter', Esc: 'Escape' } as Record<string, string>)[parts.at(-1)!] ?? parts.at(-1)!;
  if (!(KEY_NAMES.test(key) || /^[^\p{C}\p{Z}]$/u.test(key)) || !parts.slice(0, -1).every((p) => /^(Shift|Control|Alt|Meta|ControlOrMeta)$/.test(p))) {
    throw new Error('That is not a key. Use a name such as Enter, Tab, Escape, ArrowDown or Control+a. To type text, use "fill".');
  }
  return { key, press: [...parts.slice(0, -1), key].join('+') };
}

const target = (session: Session, act: Act) => {
  if (!act.ref) throw new Error('Give the reference of the element, such as e12.');
  return session.page.getByRef(act.ref);
};
async function inspect(session: Session, act: Act) {
  const site = new URL(session.page.url()).host;
  if (act.action === 'back') return { site, element: '', address: '', follows: false, commits: false, fields: [], amounts: [] };
  const key = act.action === 'press' ? keyOf(act).key : '';
  const found = await target(session, act).evaluate((node, [action, secret, key, text]) => {
    const el = node as HTMLElement;
    const named = (e: Element) => (e.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((id) => (e.getRootNode() as Document).getElementById(id)?.innerText ?? '').join(' ') || null;
    const label = (e?: Element | null) => (e ? [named(e), e.getAttribute('aria-label'), (e as HTMLElement).innerText, (e as HTMLInputElement).value, e.getAttribute('title'), e.querySelector('img')?.alt]
      .find((t) => typeof t === 'string' && t.trim())?.trim().replace(/\s+/g, ' ').slice(0, 120) ?? '' : '');
    /** Everything a button is called, for example a different name for screen readers. */
    const words = (e?: Element | null) => (e ? [named(e), e.getAttribute('aria-label'), (e as HTMLElement).innerText, (e as HTMLInputElement).value, e.getAttribute('title'), e.querySelector('img')?.alt]
      .filter((t) => typeof t === 'string').join(' ').trim().slice(0, 500) : '');
    // A key goes to whatever is in use on the page, and that is not always this element: a heading or a field that is off cannot be.
    if (action === 'press') el.focus();
    const using = (el.getRootNode() as Document | ShadowRoot).activeElement;
    const elsewhere = action === 'press' && (using !== el || !!el.shadowRoot || el.matches('iframe, :disabled'));
    if (elsewhere && (window !== window.top || document.activeElement !== document.body)) return 'elsewhere';
    const field = el as HTMLInputElement;
    const isField = el.isContentEditable || el.matches('input:not([type=button],[type=submit],[type=image],[type=reset]), textarea, select, [contenteditable]');
    const real = el.closest('button, a, summary, [role=button], [role=link], [role=menuitem], [role=option], [role=tab], [role=switch], input[type=submit], input[type=image], input[type=button]');
    const button = real ?? el;
    const form = (button as HTMLButtonElement).form ?? el.closest('form');
    const SEARCH = 'input[type=search], [role=searchbox], input[name=q], input[name=s], input[name=query], input[name*=search i], input[name*=keyword i], input[name*=zoek i], input[name*=such i], input[name*=recherche i], input[name*=busca i]';
    const search = !!el.closest('search, [role=search]') || el.matches(SEARCH)
      || (!!form && (!!form.querySelector(SEARCH) || (form.method === 'get' && /search|zoek|such|recherche|busca|filter/i.test(form.getAttribute('action') ?? ''))));
    // A link without a real address is a button in disguise, and so is one to a place on this page that does not exist.
    const href = button.getAttribute('href') ?? '';
    const spot = href.startsWith('#') && !/^#!?\//.test(href) ? href.slice(1) : undefined;
    const goes = button.matches('a[href]') && !/^\s*(#!?|javascript:.*)$/is.test(href) && (spot === undefined || !!document.getElementById(spot) || !!document.getElementsByName(spot).length);
    // What a page wrote on the element itself. A handler that a script added later cannot be seen from here.
    const acts = (e: Element | null) => !!e && !!((e as HTMLElement).onclick || (e as HTMLElement).onchange || (e as HTMLElement).oninput);
    /** Boxes beside a list usually filter it. That only counts when the page put nothing else behind them. */
    const sifts = !!el.closest('aside, [class*=filter i], [class*=facet i], [id*=filter i], [id*=facet i]')
      && (!acts(el) || (form?.method === 'get' && /^\s*(this\.)?form\.(submit|requestSubmit)\(\);?\s*$/.test(el.getAttribute('onchange') ?? el.getAttribute('onclick') ?? '')));
    const activates = action === 'click' || key === 'Enter' || key === 'Space';
    const submits = form && (isField ? key === 'Enter' : activates && button.matches('button:not([type]), button[type=submit], input[type=submit], input[type=image]'));
    const send = form?.querySelector('button:not([type]), button[type=submit], input[type=submit], input[type=image]');
    // Without a button to send it, a box does what it says as soon as it is ticked, unless it filters a list.
    const box = isField && el.matches('input[type=checkbox], input[type=radio]') && (action === 'click' || key === 'Space')
      && (!send || acts(el) || acts(form)) && !search && !sifts;
    const chosen = action === 'select' ? text : '';
    // A list or a field where the page wrote down that something happens as soon as it changes.
    const reacts = isField && (action === 'select' || action === 'fill') && (acts(el) || acts(form)) && !search && !sifts;
    // A field can be a button in disguise.
    const disguised = isField && action === 'click' && !el.matches('input[type=checkbox], input[type=radio], select') && (!!el.onclick || field.readOnly);
    // What goes along when this is pressed: the other fields, and the amounts that the user sees there.
    const around: ParentNode = form ?? el.closest('dialog, [role=dialog]') ?? document;
    const fields = [...around.querySelectorAll<HTMLElement>('input:not([type=hidden],[type=button],[type=submit],[type=image],[type=reset]), textarea, select, [contenteditable=""], [contenteditable=true]')]
      .filter((e) => e !== el || !isField || action !== 'fill').slice(0, 200).flatMap((e) => {
        const input = e as HTMLInputElement;
        const tick = e.matches('[type=checkbox], [type=radio]');
        const value = tick ? (input.checked ? '✓' : '') : e.matches('select') ? [...(e as HTMLSelectElement).selectedOptions].map((o) => o.text.trim()).join(', ') : e.isContentEditable ? e.innerText.trim() : input.value;
        const name = input.labels?.[0]?.innerText?.trim() || named(e) || e.getAttribute('aria-label') || input.placeholder || input.name || '';
        return value ? [{ name: name.replace(/\s+/g, ' ').slice(0, 80), value: value.slice(0, 5000), secret: e.matches(secret), seen: e.checkVisibility() }] : [];
      });
    const priced = (e: Element | null) => (e as HTMLElement | null)?.innerText.match(/[€$£¥]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[€$£¥]|(?:eur|euros?|usd|gbp|dollars?|pounds?)\b)/gi)?.slice(0, 100) ?? [];
    const near = priced(form ?? el.closest('dialog, [role=dialog]'));
    const amounts = near.length ? near : priced(document.querySelector('main') ?? document.body);
    const MONEY = /[€$£¥]|\b(eur|euros?|usd|gbp|dollars?)\b/i;
    return {
      host: location.host,
      element: isField ? field.labels?.[0]?.innerText?.trim() || el.getAttribute('aria-label') || field.placeholder || field.name || 'a field' : label(button) || 'something without a name',
      sendLabel: submits && isField ? label(send) : '',
      words: isField ? (submits ? words(send) : el.matches('input[type=checkbox], input[type=radio]') && (action === 'click' || key === 'Space') ? field.labels?.[0]?.innerText || label(el) : disguised ? words(el) : '') : activates ? words(button) : '',
      // Where this leads, because a friendly name can hide an address that does something.
      address: goes && activates ? (button as HTMLAnchorElement).href : submits ? form!.action : '',
      secret: el.matches(secret), fields, amounts,
      turns: action === 'press' && !/^(Tab|Escape)$/.test(key) && el.matches('select, input[type=radio], input[type=range], [role=radio], [role=radiogroup], [role=option], [role=listbox], [role=slider], [role=spinbutton], [role=switch], [role=menuitemradio]') && !(real && /^(Enter|Space)$/.test(key) && !real.matches('[role=option], [role=switch]')),
      follows: goes && activates && window === window.top && /^https?:/.test((button as HTMLAnchorElement).href),
      // Links go somewhere, and tabs, options and what folds open show something. The rest can do anything, also
      // an ordinary element that the site made clickable.
      button: activates && !isField && !(submits && search) && !(button.matches('summary, [role=tab], [role=option]') && !acts(button)) && !goes ? words(button) : '',
      // A price on a button, or any button on a page where people pay.
      paying: MONEY.test(chosen) || (activates && !isField && !!real && (MONEY.test(words(real))
        || (!real.matches('a') && /check-?out|\bcart\b|basket|payment|\bpay\b|winkelwagen|winkelmand|kassa|bestelling|warenkorb|kasse|panier|paiement|carrito|pago/i.test(`${location.pathname} ${document.title}`)))),
      // These count whatever the button says: sending a form that is not a search, Enter in a text field, as in a
      // chat, a button without a name, and keys outside a field, because sites use those as shortcuts.
      sends: (elsewhere && !/^(Tab|Escape|Home|End|Arrow\w+|Page\w+)$/.test(key)) || box || reacts || (disguised && !!el.onclick && !search) || (!!submits && (!search || !!form!.querySelector(secret)))
        || (isField ? key === 'Enter' && !search : action === 'click' ? !goes && !words(button)
          : action === 'press' && !(real && activates) && !/^(Tab|Escape|Home|End|Arrow\w+|Page\w+)$/.test(key)),
    };
  }, [act.action, SECRET, key, act.text ?? ''] as const).catch(() => { throw new Error('That element is not on the page any more. Read the page again.'); });
  if (found === 'elsewhere') throw new Error('Keys do not go to this element, because it cannot be selected and something else on the page is. Use the element itself, with "click" if it is a button.');
  if (found.secret && act.action !== 'click') throw new Error('Passwords, codes and card details are only filled in by the user. Use browser_handover.');
  // Keys choose something in a list without saying what, so the user could not be asked about it.
  if (found.turns) throw new Error('Keys are not used on lists and options. Use the action "select" for a list, or "click" on the option itself.');
  const commits = act.action === 'click' || act.action === 'press' ? COMMITS.test(found.words) || found.sends || found.paying || (!!found.button && !harmless(found.button))
      || (!!found.address && actsAtOnce(found.address, await signedInAt(found.address)))
    : found.sends || act.action === 'select' && (found.paying || COMMITS.test(act.text ?? '')); // some lists do what you choose right away
  // Something in a frame belongs to the site of that frame.
  return { site: found.host || site, element: found.sendLabel ? `${found.element} (${found.sendLabel})` : found.element, address: found.address, follows: found.follows, commits, fields: found.fields, amounts: found.amounts };
}
/** Words in an address that say that opening it already does something. */
const DOES = /^(unsubscribe|opt-?out|confirm(ation)?|verify|delete|remove|cancel|approve|accept|decline|reject|activate|deactivate|withdraw|logout|sign-?out|afmelden|uitschrijven|bevestig(en)?|verwijder(en)?|annuleer|annuleren|opzeggen|abmelden|bestaetigen|loeschen|kuendigen|confirmer|supprimer|annuler|confirmar|eliminar|cancelar|excluir|conferma|elimina|annulla)$/i;
/** Words that are also names of things, such as a book or an order. They only count at the end of an address, on a site where the user is signed in. */
const MAY = /^(pay|payment|transfer|purchase|buy|order|donate|subscribe|submit|send|book|reserve|rsvp|vote|betaal|betalen|bestel(len)?|bezahlen|payer|pagar|paga)$/i;
/** Whether opening this address may carry something out, going by its words. It needs an id or a code too, because an address without one is a page about it. */
export function actsAtOnce(address: string, signedIn: boolean) {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  const clear = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const parts = url.pathname.split('/').map(clear).filter(Boolean).map((p) => p.replace(/\.\w{2,5}$/, ''));
  const query = [...url.searchParams].filter(([k]) => !/^utm_/.test(k));
  const does = (s: string) => { const words = s.split(/[^\p{L}\p{N}]+/u); return DOES.test(s) || (words.length <= 2 && words.some((w) => DOES.test(w))); };
  // What someone searched for or sorted by says nothing, but "action=delete" and "confirm=1" do.
  const asked = query.some(([k, v]) => does(k) || (/^(action|act|do|cmd|command|op|operation|method|event|task)$/i.test(k) && (does(v) || MAY.test(v))));
  const code = query.some(([, v]) => /\d|^\S{12,}$/.test(v)) || parts.some((p) => !does(p) && /^(?=.*\d)[\w~.-]{8,}$|^[A-Za-z]{12,}$/.test(p));
  if (asked || parts.some(does)) return signedIn || code;
  return signedIn && MAY.test(parts.at(-1) ?? '') && (query.length > 0 || parts.some((p) => /\d/.test(p)));
}
const signedInAt = async (address: string) => (await getContext().then((c) => c.cookies(address)).catch(() => [])).length > 0;
/** Whether the user has to approve opening an address: it may do something, or it is behind a button or link on the open page that would ask. */
export async function checkOpen(conversationId: string, address: string) {
  if (actsAtOnce(address, await signedInAt(address))) return true;
  const session = own().sessions.get(conversationId);
  if (!session || session.page.isClosed() || !URL.canParse(address)) return false;
  const words = await session.page.evaluate((address) => {
    const same = (href: string, whole: boolean) => { const [a, b] = [new URL(href, location.href), new URL(address)]; return a.origin + a.pathname + (whole ? a.search : '') === b.origin + b.pathname + (whole ? b.search : ''); };
    const say = (e: Element) => [e.getAttribute('aria-label'), (e as HTMLElement).innerText, (e as HTMLInputElement).value, e.getAttribute('title')].filter((t) => typeof t === 'string').join(' ').slice(0, 500);
    return [
      ...[...document.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => URL.canParse(a.href) && same(a.href, true)),
      ...[...document.forms].filter((f) => URL.canParse(f.action) && same(f.action, false)).flatMap((f) => [...f.querySelectorAll('button, input[type=submit]')]),
    ].map(say);
  }, address).catch(() => []);
  return words.some((w) => COMMITS.test(w));
}
type Seen = Awaited<ReturnType<typeof inspect>>;
/** What the user said yes to. A step that sends something also covers what is filled in and the amounts on the page. A hash, because fields can hold secrets. */
const print = (act: Act, seen: Seen, question = '') => createHash('sha256').update(JSON.stringify([question, seen.site, seen.element, seen.address, act.action, act.text, ...(seen.commits ? [seen.fields, seen.amounts] : [])])).digest('hex');
const approvalNeeded = (session: Session, seen: { site: string; commits: boolean }, always: boolean) =>
  seen.commits || !(always || session.sites.has(seen.site));

/** Whether the user has to approve this step, and what the server really sees on the page. */
export async function checkAct(conversationId: string, act: Act, always: boolean) {
  const { session, reopened } = await current(conversationId);
  if (reopened) throw new Error(`${CLOSED}\n${await inTurn(session, () => describe(session.page))}`);
  const seen = await inTurn(session, () => inspect(session, act));
  const step = `${act.action} ${act.ref}`;
  const asks = session.dialog?.step === step ? session.dialog.text : '';
  if (!asks && !approvalNeeded(session, seen, always)) return null;
  session.asked.set(step, print(act, seen, asks));
  session.held = true;
  return { site: seen.site, action: act.action, on: seen.element, ...(seen.address ? { url: seen.address.slice(0, 300) } : {}), ...(act.text ? { text: act.text } : {}),
    ...(seen.commits && ['click', 'press'].includes(act.action) ? { fields: seen.fields.filter((f) => f.seen).slice(0, 30).map((f) => ({ name: f.name, text: f.secret ? '•••' : hideCards(f.value).slice(0, 300) })) } : {}), ...(asks ? { asks } : {}), reason: act.reason };
}

export async function actOnPage(conversationId: string, act: Act, approved: boolean, always: boolean, signal?: AbortSignal) {
  const { session, reopened } = await current(conversationId);
  if (reopened) throw new Error(`${CLOSED}\n${await inTurn(session, () => describe(session.page))}`);
  session.held = false;
  return inTurn(session, async () => {
    signal?.throwIfAborted();
    const seen = await inspect(session, act);
    const key = `${act.action} ${act.ref}`;
    const question = session.dialog?.step === key ? session.dialog.text : '';
    const asks = !!question || approvalNeeded(session, seen, always);
    if (asks && !(approved && session.asked.get(key) === print(act, seen, question))) {
      throw new Error('The page changed in the meantime, so this was not done. Read the page again.');
    }
    session.asked.delete(key);
    Object.assign(session, { dialog: undefined, said: undefined, yes: question || undefined });
    session.sites.add(seen.site);
    const { page } = session;
    try {
      await stoppable(page, signal, async () => {
        if (act.action === 'back') await page.goBack({ waitUntil: 'domcontentloaded' });
        // A link that did not need approval is followed by its address, so nothing else that a site put behind it runs.
        else if (seen.follows && !asks) await page.goto(seen.address, { waitUntil: 'domcontentloaded', referer: page.url() });
        else if (act.action === 'click') await target(session, act).click();
        else if (act.action === 'fill') await target(session, act).fill(act.text ?? '');
        else if (act.action === 'select') await target(session, act).selectOption({ label: act.text ?? '' });
        else await target(session, act).press(keyOf(act).press);
      });
    } catch (e) { throw tidy(e); }
    await session.page.waitForTimeout(150).catch(() => {}); // a new tab or address takes a moment to begin
    await settle(session.page);
    session.yes = undefined;
    const { dialog, said } = session as Session;
    if (dialog) dialog.step = key;
    await remember(conversationId, session.page);
    return (dialog ? `The site asked: "${dialog.text}" and got no for an answer, so this was probably not carried out. To answer yes, do exactly the same step again: the user then gets to see this question.\n\n` : '')
      + (said ? `The site said: "${said}"\n\n` : '') + await describe(session.page);
  });
}

/** Address and title for the app, when a page is open. */
export const pageInfo = (conversationId: string) => {
  const session = own().sessions.get(conversationId);
  return session && !session.page.isClosed() ? { url: session.page.url() } : null;
};

/** What the user sees while they take over: a picture, and whether the selected field holds a secret. */
export async function view(conversationId: string) {
  const { session } = await current(conversationId);
  const { page } = session;
  const image = await page.screenshot({ type: 'jpeg', quality: 65, timeout: 10_000 }).catch(() => { throw new Error('This page does not load.'); });
  let secret = false, focused = '';
  for (const frame of page.frames()) {
    secret ||= await frame.evaluate((s) => !!document.activeElement?.matches(s), SECRET).catch(() => false);
    focused ||= await frame.evaluate(() => {
      const el = document.activeElement as HTMLInputElement | null;
      if (!el || el === document.body || el.tagName === 'IFRAME') return '';
      return (el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.placeholder || el.innerText || el.name || el.tagName.toLowerCase()).trim().slice(0, 120);
    }).catch(() => '');
  }
  return { url: page.url(), title: await page.title(), image: image.toString('base64'), ...VIEW, secret, focused, dialog: session.dialog?.step === 'user' ? session.dialog.text : '', said: session.said ?? '' };
}

const KEYS = new Set(['Enter', 'Tab', 'Shift+Tab', 'Backspace', 'Escape', 'ArrowUp', 'ArrowDown']);
export type Input = { type?: unknown; x?: unknown; y?: unknown; text?: unknown; url?: unknown };
/** A step by the user themselves. Nothing they type is stored or shown to the model. */
export async function userInput(conversationId: string, input: Input) {
  const { session } = await current(conversationId);
  await inTurn(session, async () => {
    const { page } = session;
    const question = session.dialog?.text;
    Object.assign(session, { dialog: undefined, said: undefined });
    // Yes to a question of the site means doing the same again, and this time agreeing.
    if (input.type === 'yes' && question && session.last) { input = session.last; session.yes = question; }
    else if (input.type === 'yes' || input.type === 'no') return;
    session.last = input;
    const text = String(input.text ?? '');
    if (input.type === 'click') await page.mouse.click(Number(input.x) || 0, Number(input.y) || 0);
    else if (input.type === 'text') await page.keyboard.insertText(text);
    else if (input.type === 'key' && KEYS.has(text)) await page.keyboard.press(text);
    else if (input.type === 'scroll') await page.mouse.wheel(0, Number(input.y) || 0);
    else if (input.type === 'back') await page.goBack({ waitUntil: 'commit' });
    else if (input.type === 'open' && /^https?:\/\//.test(String(input.url))) await page.goto(String(input.url), { waitUntil: 'commit' });
    else throw new Error('Unknown step.');
    await page.waitForTimeout(250);
    session.yes = undefined;
    if (session.dialog) (session as Session).dialog!.step = 'user';
    await remember(conversationId, page);
  });
}
