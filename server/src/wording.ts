import { describePattern } from '../../languages/schedule.mts';
import { config } from './config.ts';
import { serviceName } from './connectors.ts';
import { get, type MemoryRow } from './db.ts';
import { say, shownLanguage } from './languages.ts';
import { findTask } from './tasks.ts';

type Args = Record<string, any>;
export type Explained = { question: string; details: { name: string; text: string }[] };

const locale = () => shownLanguage()?.replace(/^en$/, 'en-GB') ?? 'en-GB';
const moment = (at: string) => new Date(at).toLocaleString(locale(), { timeZone: config.timezone, dateStyle: 'full', timeStyle: 'short' });
const planned = ({ cron, at, hook }: { cron?: string | null; at?: string | null; hook?: unknown }) =>
  cron ? describePattern(cron, say, locale()) : at ? moment(at) : hook ? say('When another program calls') : '';
const known = (ref: string) => { try { return findTask(ref); } catch { return undefined; } };
const goalTitle = (id: unknown) => get<{ title: string }>('SELECT title FROM goals WHERE id = ?', Number(id))?.title;
/** The folders of the app itself mean nothing to the user. */
const shortPath = (path: string) => String(path).replace(/^(uploads|images|downloads)\//, '');
const human = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();

/** Values of a service in lines a person can read. */
function readable(value: unknown): string {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value))) return new Date(`${value}T12:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC', dateStyle: 'full' });
  if (typeof value === 'string') return /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/.test(value) ? moment(value) : value;
  if (Array.isArray(value)) return value.map(readable).join('\n');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${human(k)}: ${readable(v)}`).join('\n');
  return String(value);
}

/**
 * What an approval is about, as a question and details that someone can judge without knowing how the app works.
 * Undefined when there is nothing better to say than the name of the tool.
 */
export function explain(tool: string, args: Args): Explained | undefined {
  const as = (question: string, values: Record<string, string> = {}, details: [name: string, text: unknown][] = []): Explained =>
    ({ question: say(question, values), details: details.filter(([, text]) => text).map(([name, text]) => ({ name: name && say(name), text: readable(text) })) });
  switch (tool) {
    case 'remember': return as('Remember this?', {}, [['', args.text]]);
    case 'forget': { const memory = get<MemoryRow>('SELECT * FROM memories WHERE id = ?', Number(args.id)); return memory && as('Forget this?', {}, [['', memory.text]]); }
    case 'schedule_task': return as('Plan the task “{title}”?', { title: args.title }, [['When', planned({ ...args, hook: args.on_event })], ['What I will do', args.instructions]]);
    case 'make_dashboard': return as('Make the dashboard “{title}”?', { title: args.title }, [['When', args.cron || args.on_event ? planned({ ...args, hook: args.on_event }) : ''], ['What it should show', args.instructions]]);
    case 'fill_dashboard': return as('Update the dashboard?', {}, [['', args.attention || args.spoken]]);
    case 'update_task': {
      const task = known(args.id);
      const when = planned(args);
      return task && as('Change the task “{title}”?', { title: task.title }, [
        ...(when ? [['When it is now', planned({ cron: task.cron, at: task.run_at, hook: task.hook })], ['When it will be', when]] as [string, string][] : []),
        ['New name', args.title !== task.title && args.title], ['What I will do', args.instructions]]);
    }
    case 'cancel_task': { const task = known(args.id); return task && as('Delete the task “{title}”?', { title: task.title }, [['When', planned({ cron: task.cron, at: task.run_at, hook: task.hook })]]); }
    case 'track_goal': return as('Keep track of “{title}”?', { title: args.title }, [['Notes', args.notes], ['Next step', args.next_step], ['Waiting for', args.waiting_on], ['Due', args.due]]);
    case 'update_goal': {
      const title = goalTitle(args.id);
      return title === undefined ? undefined : as(args.done ? 'Mark the goal “{title}” as done?' : 'Update the goal “{title}”?', { title }, [
        ['Progress', args.progress], ['New name', args.title], ['Notes', args.notes], ['Next step', args.next_step], ['Waiting for', args.waiting_on], ['Due', args.due]]);
    }
    case 'delete_file': return as('Delete {name}?', { name: shortPath(args.path) }, [['', say('You can put it back for 30 days, under Files.')]]);
    case 'write_file': return as('Save the file {name}?', { name: shortPath(args.path) }, [['Text', args.content]]);
    case 'save_skill': return as('Save the skill “{name}”?', { name: human(args.name) }, [['When to use it', args.description], ['Instructions', args.instructions]]);
    case 'run_code': return as('Run a small program?', {}, [['What for', args.purpose], ['Program', args.code]]);
    case 'create_image': return as('Make a picture?', {}, [['', args.prompt]]);
    case 'web_search': return as('Search the web?', {}, [['', args.query]]);
    case 'read_page': case 'browser_open': return as('Open this address?', {}, [['', args.url]]);
    case 'download_file': return as('Download this file?', {}, [['', args.url]]);
    case 'browser_act': {
      const values = { site: args.site, what: args.on, text: args.text ?? '' };
      const question = { click: 'Press “{what}” on {site}?', fill: 'Fill in “{what}” on {site}?', select: 'Choose “{text}” on {site}?', press: 'Press the key {text} on {site}?', back: 'Go back a page on {site}?' }[args.action as 'click'];
      return question ? as(question, values, [['The site asks', args.asks], ['What for', args.reason], ['Text', args.action === 'fill' && args.text], ['In', ['select', 'press'].includes(args.action) && args.on], ['Filled in', (args.fields as { name: string; text: string }[] | undefined)?.map((f) => (f.name ? `${f.name}: ${f.text}` : f.text)).join('\n')], ['Leads to', args.url]]) : undefined;
    }
  }
  const service = tool.includes('__') && serviceName(tool);
  if (!service) return undefined;
  const isId = (name: string) => /(^|_)id$|Id$/.test(name);
  // Codes come last, but are always shown: they can say who something goes to.
  const plain = Object.entries(args).filter(([, value]) => value !== '' && value !== null).sort(([a], [b]) => +isId(a) - +isId(b));
  return { question: say('{action} in {service}?', { action: human(tool.slice(tool.indexOf('__') + 2)).replace(/^./, (c) => c.toUpperCase()), service }), details: plain.map(([name, value]) => ({ name: human(name), text: readable(value) })) };
}

/** The same in one line, for a notification. With "bare" it leaves out how to undo it, for when it was decided already. */
export const shortly = (tool: string, args: Args, bare = false) => {
  const { question = human(tool), details = [] } = explain(tool, args) ?? {};
  const about = tool.includes('__') ? details.slice(0, 4).map((d) => `${d.name}: ${d.text.slice(0, 60)}`).join(', ') : !(bare && tool === 'delete_file') && details.find((d) => !d.name)?.text;
  return [question, about].filter(Boolean).join(' ').slice(0, 200);
};
