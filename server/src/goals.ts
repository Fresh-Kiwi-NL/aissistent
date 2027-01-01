import { all, exec, get, now } from './db.ts';
import { keepGoal } from './deleted.ts';
import { publish } from './events.ts';

type GoalRow = {
  id: number; title: string; notes: string; next_step: string; waiting_on: string; due: string; done: number; created_at: string; updated_at: string;
};
type Changes = { title?: string; notes?: string; next_step?: string; waiting_on?: string; due?: string; done?: boolean; progress?: string };

const row = (id: number) => {
  const goal = get<GoalRow>('SELECT * FROM goals WHERE id = ?', id);
  if (!goal) throw new Error('There is no goal with that number.');
  return goal;
};
const checkDue = (due?: string) => {
  if (due && !(/^\d{4}-\d\d-\d\d$/.test(due) && new Date(`${due}T00:00:00Z`).toISOString().startsWith(due))) throw new Error('"due" must be a real date, like 2027-01-31.');
};
const log = (id: number) => all<{ text: string; created_at: string }>('SELECT text, created_at FROM goal_log WHERE goal_id = ? ORDER BY id', id);

export function createGoal(input: { title: string; notes: string; next_step: string; waiting_on?: string; due?: string }) {
  checkDue(input.due);
  const { lastInsertRowid } = exec('INSERT INTO goals (title, notes, next_step, waiting_on, due, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    input.title, input.notes, input.next_step, input.waiting_on ?? '', input.due ?? '', now(), now());
  publish({ type: 'goals' });
  return `Now tracking goal ${lastInsertRowid}. Nothing runs by itself for a goal; schedule a task if something has to happen at a certain time.`;
}

export function updateGoal(id: number, changes: Changes) {
  const goal = row(id);
  checkDue(changes.due);
  exec('UPDATE goals SET title = ?, notes = ?, next_step = ?, waiting_on = ?, due = ?, done = ?, updated_at = ? WHERE id = ?',
    changes.title || goal.title, changes.notes ?? goal.notes, changes.next_step ?? goal.next_step, changes.waiting_on ?? goal.waiting_on,
    changes.due ?? goal.due, changes.done === undefined ? goal.done : Number(changes.done), now(), id);
  if (changes.progress) exec('INSERT INTO goal_log (goal_id, text, created_at) VALUES (?, ?, ?)', id, changes.progress, now());
  publish({ type: 'goals' });
  return 'Updated.';
}

export function readGoal(id: number) {
  const { created_at: _c, done, ...goal } = row(id);
  return { ...goal, done: !!done, progress: log(id) };
}

export function deleteGoal(id: number) {
  keepGoal(id);
  exec('DELETE FROM goals WHERE id = ?', id);
  publish({ type: 'goals' });
}

export const activeGoals = () => all<GoalRow>('SELECT * FROM goals WHERE done = 0 ORDER BY id');
export const listGoals = () => all<GoalRow>(`SELECT * FROM goals ORDER BY done, CASE WHEN due = '' THEN 1 ELSE 0 END, due, updated_at DESC`).map((g) => ({
  id: g.id, title: g.title, notes: g.notes, nextStep: g.next_step, waitingOn: g.waiting_on, due: g.due, done: !!g.done,
  progress: log(g.id).map((l) => ({ text: l.text, createdAt: l.created_at })),
}));
