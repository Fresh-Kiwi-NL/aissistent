import type { Hono } from 'hono';
import { note } from './organization-api.ts';
import { listSharedRoutines, deleteSharedRoutine, saveRoutine } from './meetings.ts';
import { attempt, body, type Env, missing, needs, once, param, taskInput, text } from './requests.ts';
import { deletePage, deleteSharedSkill, listPages, PAGE_SIZE, savePage, saveSharedSkill, sharedSkills } from './shared.ts';
import { checkSkillName } from './skills.ts';
import { deleteShared, listShared, saveShared } from './tasks.ts';

/** What an organization gives to the assistant of everyone in it. Nobody can set up something for others that they may not do themselves. */
export function sharedRoutes(api: Hono<Env>) {
  const manages = needs('organization');

  // It is for everyone, so everyone can also see what their assistant was told.
  api.get('/organization/pages', (c) => c.json(listPages()));
  api.post('/organization/pages', manages, async (c) => {
    const input = await body(c);
    const page = { title: text(input.title, 'title', 100).replace(/\s+/g, ' '), text: text(input.text, 'text', PAGE_SIZE) };
    return c.json(once(c, input, () => { const saved = attempt(() => savePage(page)); note('shared_saved', saved.title); return saved; }), 201);
  });
  const page = (id: string) => { const found = listPages().find((p) => p.id === id); if (!found) throw missing(); return found; };
  api.patch('/organization/pages/:id', manages, async (c) => {
    const { id } = page(param(c)), input = await body(c);
    const saved = attempt(() => savePage({
      ...(input.title === undefined ? {} : { title: text(input.title, 'title', 100).replace(/\s+/g, ' ') }), ...(input.text === undefined ? {} : { text: text(input.text, 'text', PAGE_SIZE) }),
    }, id));
    note('shared_saved', saved.title);
    return c.json(saved);
  });
  api.delete('/organization/pages/:id', manages, (c) => {
    const { id, title } = page(param(c));
    deletePage(id);
    note('shared_removed', title);
    return c.json({ ok: true });
  });

  api.get('/organization/skills', manages, (c) => c.json(sharedSkills()));
  api.put('/organization/skills/:name', manages, async (c) => {
    const input = await body(c), name = param(c, 'name');
    attempt(() => { checkSkillName(name); saveSharedSkill({ name, description: text(input.description, 'description', 500), instructions: text(input.instructions, 'instructions', 20_000) }); });
    note('shared_saved', name);
    return c.json({ ok: true });
  });
  api.delete('/organization/skills/:name', manages, (c) => {
    if (!deleteSharedSkill(param(c, 'name'))) throw missing();
    note('shared_removed', param(c, 'name'));
    return c.json({ ok: true });
  });

  const read = (input: Record<string, unknown>) => ({ ...taskInput(input), ...(typeof input.auto === 'boolean' ? { auto: input.auto } : {}) });
  api.get('/organization/tasks', manages, (c) => c.json(listShared()));
  api.post('/organization/tasks', manages, needs('tasks'), async (c) => {
    const input = await body(c);
    const wanted = { ...read(input), title: text(input.title, 'title', 200), instructions: text(input.instructions, 'instructions', 20_000) };
    return c.json(once(c, input, () => { const saved = attempt(() => saveShared(wanted)!); note('shared_saved', saved.title); return saved; }), 201);
  });
  api.patch('/organization/tasks/:id', manages, needs('tasks'), async (c) => {
    const input = await body(c);
    const saved = attempt(() => saveShared(read(input), param(c)));
    if (!saved) throw missing();
    note('shared_saved', saved.title);
    return c.json(saved);
  });
  api.delete('/organization/tasks/:id', manages, (c) => {
    const title = listShared().find((t) => t.id === param(c))?.title;
    if (title === undefined || !deleteShared(param(c))) throw missing();
    note('shared_removed', title);
    return c.json({ ok: true });
  });

  api.get('/organization/meeting-routines', manages, (c) => c.json(listSharedRoutines()));
  api.post('/organization/meeting-routines', manages, needs('voice'), async (c) => {
    const input = await body(c);
    return c.json(once(c, input, () => { const saved = attempt(() => saveRoutine(input, undefined, true)!); note('shared_saved', saved.title); return saved; }), 201);
  });
  api.patch('/organization/meeting-routines/:id', manages, needs('voice'), async (c) => {
    const input = await body(c);
    const saved = attempt(() => saveRoutine(input, param(c), true));
    if (!saved) throw missing();
    note('shared_saved', saved.title);
    return c.json(saved);
  });
  api.delete('/organization/meeting-routines/:id', manages, (c) => {
    const title = listSharedRoutines().find((r) => r.id === param(c))?.title;
    if (title === undefined || !deleteSharedRoutine(param(c))) throw missing();
    note('shared_removed', title);
    return c.json({ ok: true });
  });
}
