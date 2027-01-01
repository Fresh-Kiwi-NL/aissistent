import { activeRun, all, exec, get, now, type RunRow, type TaskRow } from './db.ts';
import { publish } from './events.ts';
import { createTask, findTask, fire, publicTask } from './tasks.ts';

/**
 * A dashboard is a task that keeps a page up to date. Everything about when it runs, for whom, pausing and deleting is that of
 * the task. The page itself is in the column "board": pieces that the app draws, never HTML, because what is in it can come from the web.
 */
type Item = { label: string; value?: string; change?: string; mood?: 'good' | 'bad' | 'neutral'; note?: string; url?: string };
export type Block = { title?: string } & (
  | { type: 'figures' | 'list'; items: Item[] }
  | { type: 'chart'; kind: 'line' | 'bar'; unit?: string; labels: string[]; series: { name: string; values: (number | null)[] }[] }
  | { type: 'table'; columns: string[]; rows: string[][] }
  | { type: 'text'; text: string });
export type Content = { /** Empty when nothing stands out. */ attention: string; /** What is read aloud. */ spoken: string; blocks: Block[]; sources: { title: string; url: string }[] };
type Board = { updatedAt?: string; content?: Content };

const words = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const link = (value: unknown) => { const url = words(value, 2000); return URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? url : ''; };
/** Leaves out what is empty, so an app only gets what there is to show. */
const filled = <T extends object>(values: T) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '' && v !== undefined)) as T;

type Raw = Record<string, any>;
function readBlock(raw: Raw, i: number): Block {
  const wrong = (reason: string) => new Error(`Block ${i + 1} (${raw.type}): ${reason}`);
  const title = words(raw.title, 120), base = title ? { title } : {};
  switch (raw.type) {
    case 'figures': case 'list': {
      const items = ((raw.items ?? []) as Raw[]).slice(0, raw.type === 'figures' ? 12 : 50).map((x): Item => filled({
        label: words(x.label, 300), value: words(x.value, 60), change: words(x.change, 60), mood: x.mood, note: words(x.note, 500), url: link(x.url),
      })).filter((x) => x.label);
      if (!items.length) throw wrong('"items" needs at least one item with a "label".');
      if (raw.type === 'figures' && items.some((x) => !x.value)) throw wrong('each item needs a "value". Leave out a figure that you do not have.');
      return { ...base, type: raw.type, items };
    }
    case 'chart': {
      const labels = ((raw.labels ?? []) as unknown[]).map((x) => words(x, 60)), series = (raw.series ?? []) as { name: string; values: (number | null)[] }[];
      if (labels.length < 2 || labels.length > 400) throw wrong('"labels" needs 2 to 400 labels, such as dates. For a single value use figures.');
      if (!series.length || series.length > 4) throw wrong('"series" needs one to four series. Make a second chart for more.');
      for (const { name, values } of series) {
        if (values.length !== labels.length) throw wrong(`the series "${name}" has ${values.length} values for ${labels.length} labels. Give one for each label, and null where there is none.`);
        if (!values.some((v) => v !== null)) throw wrong(`the series "${name}" has no values.`);
      }
      const unit = words(raw.unit, 12);
      return { ...base, type: 'chart', kind: raw.kind === 'bar' ? 'bar' : 'line', ...(unit ? { unit } : {}), labels, series: series.map((s) => ({ name: words(s.name, 60), values: s.values })) };
    }
    case 'table': {
      const columns = ((raw.columns ?? []) as unknown[]).map((x) => words(x, 60)), rows = ((raw.rows ?? []) as unknown[][]).slice(0, 100).map((r) => r.map((x) => words(x, 300)));
      if (!columns.length || columns.length > 8 || !rows.length) throw wrong('it needs one to eight "columns" and at least one row.');
      if (rows.some((r) => r.length !== columns.length)) throw wrong(`each row needs ${columns.length} cells.`);
      return { ...base, type: 'table', columns, rows };
    }
    default: {
      const text = words(raw.text, 6000);
      if (!text) throw wrong('"text" is empty.');
      return { ...base, type: 'text', text };
    }
  }
}

/** Throws in words that help the model to do it right the next time. */
export function readContent(raw: Raw): Content {
  const spoken = words(raw.spoken, 2000);
  if (!spoken) throw new Error('"spoken" is empty.');
  return {
    attention: words(raw.attention, 500), spoken, blocks: (raw.blocks as Raw[]).map(readBlock),
    sources: ((raw.sources ?? []) as Raw[]).map((s) => ({ title: words(s.title, 200), url: link(s.url) })).filter((s) => s.url).slice(0, 20),
  };
}

const boardOf = (task: TaskRow) => JSON.parse(task.board!) as Board;
export const hasDashboards = () => !!get('SELECT 1 FROM tasks WHERE board IS NOT NULL LIMIT 1');
/** The dashboard that is kept up to date in this conversation. */
export const dashboardIn = (conversationId: string) => get<TaskRow>('SELECT * FROM tasks WHERE conversation_id = ? AND board IS NOT NULL', conversationId);

export function fillDashboard(conversationId: string, raw: Raw) {
  const task = dashboardIn(conversationId);
  if (!task) throw new Error('This conversation has no dashboard.');
  exec('UPDATE tasks SET board = ? WHERE id = ?', JSON.stringify({ updatedAt: now(), content: readContent(raw) } satisfies Board), task.id);
  publish({ type: 'tasks' });
}

function findDashboard(ref: string) {
  const task = findTask(ref);
  if (task.board === null) throw new Error('That task has no dashboard.');
  return task;
}
export function readDashboard(ref: string) {
  const task = findDashboard(ref), { updatedAt, content } = boardOf(task);
  return { title: task.title, updatedAt: updatedAt ?? 'never', ...(content ?? { note: 'It has not been filled yet.' }) };
}
export async function refreshDashboard(ref: string) {
  const task = findDashboard(ref);
  await fire(task.id, undefined, false);
  return task;
}

export function publicDashboard(task: TaskRow) {
  const { updatedAt = null, content = null } = boardOf(task);
  const run = task.conversation_id ? activeRun(task.conversation_id) : undefined;
  const last = task.conversation_id ? get<RunRow>(`SELECT * FROM runs WHERE conversation_id = ? AND source = 'task' ORDER BY rowid DESC LIMIT 1`, task.conversation_id) : undefined;
  // An update that ended without anything new on the page did not work, whatever the model said about it.
  const missed = !!task.last_run_at && (updatedAt ?? '') < task.last_run_at && last?.status !== 'stopped';
  const state = run ? (run.status === 'waiting' ? 'waiting' : 'updating') : missed ? 'failed' : 'ready';
  return { ...publicTask(task), state, error: state === 'failed' && last?.status === 'error' ? last.error : null, updatedAt, content };
}
export const listDashboards = () => all<TaskRow>('SELECT * FROM tasks WHERE board IS NOT NULL ORDER BY created_at, rowid').map(publicDashboard);

/** The first version is made right away, in a conversation of its own, in the same way as all later ones. */
export function createDashboard(input: Parameters<typeof createTask>[0], own = false) {
  if (input.at) throw new Error('A dashboard is updated on a repeating schedule, not at one moment.');
  const task = createTask({ ...input, board: true }, own);
  void fire(task.id, 'This is the first time, so choose the parts that show this best.', false);
  return task;
}
