import { randomUUID } from 'node:crypto';
import { accountsDb, me, members } from './accounts.ts';
import { now } from './db.ts';
import { publish } from './events.ts';
import { inSpace, spaceOf } from './space.ts';

/**
 * What an organization gives to the assistant of everyone in it: background to know, skills, routines on a schedule and routines for
 * meetings. It is kept with the organization, and everyone works with it in their own space, with their own services and files.
 */
const { all, get, exec } = accountsDb;
const mine = () => me().org_id;

/** Does something in the space of everyone in the organization of whoever does this. */
export function forEveryone(work: () => void) {
  for (const { id, state } of members(mine())) {
    const target = state === 'active' && spaceOf(id);
    // A problem with one may not keep it from the others, or look as if nothing was saved.
    if (target) try { inSpace(target, work); } catch (e) { console.error(`Account ${id}:`, (e as Error).message); }
  }
}

// ---- What to know

type PageRow = { id: string; title: string; text: string; updated_at: string };
export const PAGE_SIZE = 50_000;
const MOST = 50;
export const listPages = () => all<PageRow>('SELECT * FROM shared_pages WHERE org_id = ? ORDER BY rowid', mine()).map((p) => ({ id: p.id, title: p.title, text: p.text, updatedAt: p.updated_at }));
const pagesChanged = () => forEveryone(() => publish({ type: 'settings' }));

/** Without an id it is a new one. Two pages never have the same title, because the assistant asks for them by it. */
export function savePage(input: { title?: string; text?: string }, id: string = randomUUID()) {
  const pages = listPages(), old = pages.find((p) => p.id === id);
  const title = input.title ?? old?.title ?? '', text = input.text ?? old?.text ?? '';
  if (!old && pages.length >= MOST) throw new Error('There can be 50 of these at most.');
  if (pages.some((p) => p.id !== id && p.title.toLowerCase() === title.toLowerCase())) throw new Error('There already is one with that name.');
  exec('INSERT INTO shared_pages (id, org_id, title, text, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, text = excluded.text, updated_at = excluded.updated_at', id, mine(), title, text, now());
  pagesChanged();
  return listPages().find((p) => p.id === id)!;
}
export function deletePage(id: string) {
  exec('DELETE FROM shared_pages WHERE id = ? AND org_id = ?', id, mine());
  pagesChanged();
}

/** The pages that fit in this many characters, and the names of the others. */
export function background(room: number) {
  const shown: string[] = [], others: string[] = [];
  for (const { title, text } of listPages()) {
    const page = `## ${title}\n${text}`;
    if (page.length <= room) { shown.push(page); room -= page.length; } else others.push(title);
  }
  return { shown, others };
}
export function readPage(title: string) {
  const wanted = String(title).trim().toLowerCase();
  const page = listPages().find((p) => p.title.toLowerCase() === wanted);
  if (!page) throw new Error(`There is no page with that name. There are: ${listPages().map((p) => p.title).join(', ') || 'none'}.`);
  return page.text;
}

// ---- Skills

type Skill = { name: string; description: string; instructions: string };
export const sharedSkills = () => all<Skill>('SELECT name, description, instructions FROM shared_skills WHERE org_id = ? ORDER BY name', mine());
const skillsChanged = () => forEveryone(() => publish({ type: 'skills' }));
export function saveSharedSkill({ name, description, instructions }: Skill) {
  const names = sharedSkills().map((s) => s.name);
  if (!names.includes(name) && names.length >= MOST) throw new Error('There can be 50 of these at most.');
  exec(`INSERT INTO shared_skills (org_id, name, description, instructions, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(org_id, name) DO UPDATE SET description = excluded.description, instructions = excluded.instructions, updated_at = excluded.updated_at`, mine(), name, description, instructions, now());
  skillsChanged();
}
export function deleteSharedSkill(name: string) {
  const { changes } = exec('DELETE FROM shared_skills WHERE org_id = ? AND name = ?', mine(), name);
  skillsChanged();
  return changes > 0;
}

// ---- Routines on a schedule. In tasks.ts everyone gets a task of their own for each of these.

export type SharedTask = { id: string; title: string; instructions: string; cron: string | null; run_at: string | null; /** On for everyone, until someone pauses it. Otherwise off until someone turns it on. */ auto: number };
export const sharedTasks = () => all<SharedTask>('SELECT * FROM shared_tasks WHERE org_id = ? ORDER BY rowid', mine());
export function keepSharedTask(task: SharedTask) {
  if (!sharedTasks().some((t) => t.id === task.id) && sharedTasks().length >= MOST) throw new Error('There can be 50 of these at most.');
  exec(`INSERT INTO shared_tasks (id, org_id, title, instructions, cron, run_at, auto, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, instructions = excluded.instructions, cron = excluded.cron, run_at = excluded.run_at, auto = excluded.auto`,
  task.id, mine(), task.title, task.instructions, task.cron, task.run_at, task.auto, now());
}
export const dropSharedTask = (id: string) => exec('DELETE FROM shared_tasks WHERE id = ? AND org_id = ?', id, mine()).changes > 0;
/** Not everyone at the same second, because a model provider allows only so many requests at a time. */
export const turnOf = () => Math.min(members(mine()).findIndex((m) => m.id === me().id) * 2000, 5 * 60_000);

// ---- Routines for meetings. What they mean is in meetings.ts.

export type SharedRoutine = { id: string; title: string; instructions: string; keep_sound: number; targets: string; created_at: string };
export const sharedRoutines = () => all<SharedRoutine>('SELECT * FROM shared_routines WHERE org_id = ? ORDER BY rowid', mine());
export const sharedRoutine = (id: string) => get<SharedRoutine>('SELECT * FROM shared_routines WHERE id = ? AND org_id = ?', id, mine());
export function keepSharedRoutine(r: SharedRoutine) {
  if (!sharedRoutine(r.id) && sharedRoutines().length >= MOST) throw new Error('There can be 50 of these at most.');
  exec(`INSERT INTO shared_routines (id, org_id, title, instructions, keep_sound, targets, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, instructions = excluded.instructions, keep_sound = excluded.keep_sound, targets = excluded.targets`,
  r.id, mine(), r.title, r.instructions, r.keep_sound, r.targets, r.created_at);
}
export const dropSharedRoutine = (id: string) => exec('DELETE FROM shared_routines WHERE id = ? AND org_id = ?', id, mine()).changes > 0;
