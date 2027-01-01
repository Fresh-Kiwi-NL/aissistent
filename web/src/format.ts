import type { ToolCall } from './api';
import { locale, t, type Key } from './i18n';

export function when(iso: string) {
  const date = new Date(iso);
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const time = date.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return time;
  if (days === 1) return t('Tomorrow {time}', { time });
  if (days === -1) return t('Yesterday');
  if (days > 1 && days < 7) return `${date.toLocaleDateString(locale(), { weekday: 'long' })} ${time}`;
  const day = date.toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
  return days > 0 ? `${day} ${time}` : day;
}

export const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

export const shortPath = (path: string) => path.replace(/^(uploads|images|downloads)\//, '');
const TOOLS: Record<string, [title: Key, detail?: string]> = {
  web_search: ['Search the web', 'query'], read_page: ['Read a web page', 'url'], remember: ['Remember', 'text'], forget: ['Forget a memory', 'id'],
  schedule_task: ['Schedule a task', 'title'], update_task: ['Change a task', 'title'], create_image: ['Make a picture', 'prompt'], list_tasks: ['Look at scheduled tasks'], cancel_task: ['Cancel a task'],
  make_dashboard: ['Make a dashboard', 'title'], fill_dashboard: ['Update the dashboard'], read_dashboard: ['Look at a dashboard'], refresh_dashboard: ['Update a dashboard'],
  list_files: ['Look through files'], read_file: ['Read a file', 'path'], write_file: ['Write a file', 'path'], delete_file: ['Delete a file', 'path'],
  run_code: ['Work something out', 'purpose'], search_conversations: ['Search earlier conversations', 'query'], read_conversation: ['Read an earlier conversation'],
  look_at_file: ['Look at a file', 'path'], transcribe_audio: ['Listen to a recording', 'path'], download_file: ['Download a file', 'url'], track_goal: ['Track a goal', 'title'], read_goal: ['Look at a goal'], update_goal: ['Update a goal', 'progress'], ask_user: ['Ask you a question', 'question'],
  delegate: ['Work with helpers'], read_calendar: ['Look in your calendar'], browser_open: ['Open in the browser', 'url'], browser_read: ['Look at the page'], browser_act: ['Use a website', 'reason'],
  browser_handover: ['Hand over the browser', 'request'], read_skill: ['Look up how to do this well'], save_skill: ['Save a skill', 'name'], read_organization: ['Look up something about the organization', 'title'],
};
const ARGS: Record<string, Key> = {
  cron: 'When', path: 'file', site: 'website', action: 'action', on: 'on', text: 'text', reason: 'reason', url: 'address', query: 'search for', title: 'title', name: 'name',
  instructions: 'instructions', description: 'description', content: 'content', language: 'language', code: 'code',
};
export const argName = (name: string) => (Object.hasOwn(ARGS, name) ? t(ARGS[name]) : name.replace(/_/g, ' '));
let services: Record<string, string> = {};
/** The names that the user gave the connected services. */
export const setServices = (names: Record<string, string>) => { services = names; };
/** Connector tools are named "connector__tool". */
export function toolTitle(name: string) {
  if (TOOLS[name]) return t(TOOLS[name][0]);
  const [connector, ...rest] = name.split('__');
  const words = (s: string) => s.replace(/[_-]+/g, ' ');
  return rest.length ? `${words(rest.join(' ')).replace(/^./, (c) => c.toUpperCase())} (${services[connector] ?? words(connector)})` : words(name);
}
/** What a step in the log says. A program has a purpose in plain words, and an address is shown as its site. */
export function stepTitle(call: Pick<ToolCall, 'name' | 'args'>) {
  if (call.name === 'run_code' && call.args.purpose) return { title: String(call.args.purpose), detail: '' };
  const detail = toolDetail(call);
  return { title: toolTitle(call.name), detail: URL.canParse(detail) && /^https?:/.test(detail) ? new URL(detail).hostname.replace(/^www\./, '') : detail };
}
export function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  const unit = (n: number, unit: string) => new Intl.NumberFormat(locale(), { style: 'unit', unit, unitDisplay: 'short' }).format(n);
  return seconds < 60 ? unit(seconds, 'second') : seconds < 3600 ? unit(Math.round(seconds / 60), 'minute') : `${unit(Math.floor(seconds / 3600), 'hour')} ${unit(Math.round((seconds % 3600) / 60), 'minute')}`;
}
export function toolDetail(call: Pick<ToolCall, 'name' | 'args'>) {
  const key = TOOLS[call.name]?.[1];
  const value = key ? call.args[key] : undefined;
  // The folders of the app itself mean nothing to the user.
  return value === undefined ? '' : key === 'path' ? shortPath(String(value)) : String(value);
}

/** Only says which time zone is meant when the user is in another one than the server. */
export const zoneNote = (zone: string) => (zone === Intl.DateTimeFormat().resolvedOptions().timeZone ? '' : ` (${t('{city} time', { city: zone.split('/').at(-1)!.replace(/_/g, ' ') })})`);
export const isNothing = (text: string) => /^\W*NOTHING_TO_REPORT\W*$/.test(text);
export const count = (n: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: n < 1e6 ? 0 : 1 }).format(n);
/** "openai:gpt-6-luna" becomes "GPT-6 Luna". */
/** In the composer: the word that the choice of models uses, because not everyone knows the names. */
export function modelWord(id: string) {
  const name = id.slice(id.indexOf(':') + 1);
  return /^(gpt-[\d.]+-luna|claude-haiku-)/.test(name) ? t('Fast') : /^(gpt-[\d.]+-sol|claude-sonnet-)/.test(name) ? t('Balanced') : /^(gpt-[\d.]+-astra|claude-opus-)/.test(name) ? t('Most capable') : modelName(id);
}

export function modelName(id: string) {
  const name = id.slice(id.indexOf(':') + 1).split('/').at(-1)!;
  const word = (s = '') => s.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  const gpt = /^gpt-([\d.]+\w?)((?:-[a-z]+)*)$/.exec(name), claude = /^claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?$/.exec(name);
  return gpt ? `GPT-${gpt[1]} ${word(gpt[2])}`.trim() : claude ? `Claude ${word(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}` : name;
}
