import { recording, viewable } from './providers/shared.ts';
import { Ajv } from 'ajv';
import { actOnPage, holdPage, openPage, readOpenPage, type Act } from './browser.ts';
import { can } from './accounts.ts';
import { canListen, transcribeFile } from './audio.ts';
import { config } from './config.ts';
import { isPdf, partOf, pdfText } from './documents.ts';
import { hasCalendars, readCalendars } from './calendars.ts';
import { callConnector, connectorTools } from './connectors.ts';
import { createDashboard, dashboardIn, fillDashboard, hasDashboards, readDashboard, refreshDashboard } from './dashboards.ts';
import { all, exec, get, now, type MemoryRow } from './db.ts';
import { keepMemory, keepTask } from './deleted.ts';
import { publish } from './events.ts';
import { canNotify } from './push.ts';
import { LANGUAGES } from '../../languages/translate.mts';
import { createGoal, readGoal, updateGoal } from './goals.ts';
import { canMakeImages, makeImage } from './images.ts';
import { aboutUser, ownAddresses, speakerIn, readConversation, searchConversations } from './recall.ts';
import { readSkill, saveSkill } from './skills.ts';
import { canRun, runInSandbox } from './sandbox.ts';
import { listPages, readPage } from './shared.ts';
import { changeable, createTask, deleteTask, describeTask, findTask, listTasks, updateTask } from './tasks.ts';
import type { Permission } from './permissions.ts';
import type { Policy, RunSource, ToolSpec } from './types.ts';
import { withProgram, withVersions, type Changed } from './versions.ts';
import { fetchFile, fetchPage, searchWeb } from './web.ts';
import { partsOf, deleteWorkspaceFile, listWorkspace, readWorkspaceFile, saveUpload, writeWorkspaceFile } from './workspace.ts';

type Args = Record<string, any>;
export type Job = { title: string; instructions: string };
export type ToolContext = {
  conversationId: string; signal: AbortSignal;
  /** The user approved this very call. */
  approved: boolean;
  /** Files that a tool made or changed, to show with the result. */
  files: Changed[];
  delegate: (jobs: Job[]) => Promise<string>;
  source: RunSource;
};
type BuiltIn = ToolSpec & {
  policy: Policy;
  /** Also offered during check-ins: it only reads, or only changes the assistant's own notes. */
  checkin?: boolean;
  /** Never offered to helpers: these belong to the conversation with the user. */
  main?: boolean;
  enabled?: () => boolean;
  /** Only offered in the conversation in which a dashboard is kept up to date. */
  onDashboard?: boolean;
  /** What the role of this person has to allow. */
  needs?: Permission;
  run: (args: Args, context: ToolContext) => unknown;
};

const str = (description: string) => ({ type: 'string', description });
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });

const part = { type: 'integer', minimum: 1, description: 'Which part, when it comes in parts. Starts at 1' };

const builtIns: BuiltIn[] = [
  {
    name: 'web_search', policy: 'allow', checkin: true, enabled: () => !!config.searxngUrl,
    description: 'Search the web. Returns titles, addresses and short excerpts. Open a result with read_page when the excerpt is not enough.',
    parameters: object({ query: str('What to search for') }),
    run: (a, { signal }) => searchWeb(a.query, signal),
  },
  {
    name: 'read_page', policy: 'allow', checkin: true,
    description: 'Open a public web address and return its text. Reads PDFs too. A long page comes in parts. It cannot sign in, click or run scripts.',
    parameters: object({ url: str('Full address, starting with https://'), part }, ['url']),
    run: async (a, { signal }) => partOf(await fetchPage(a.url, signal), a.part),
  },
  {
    name: 'download_file', policy: 'allow',
    description: 'Save a file from a public web address in the workspace, such as a spreadsheet, picture or PDF, so you can work with it or give it to the user.',
    parameters: object({ url: str('Full address, starting with https://') }),
    run: async (a, { signal, files }) => {
      const { name, content } = await fetchFile(a.url, signal);
      signal.throwIfAborted();
      files.push({ path: await withVersions(() => saveUpload(name, content, 'downloads')), size: content.length });
      return `Saved as ${files[0].path} (${content.length} bytes).`;
    },
  },
  {
    name: 'remember', policy: 'allow', main: true, checkin: true,
    description: 'Save a lasting fact or preference of the user, or about the people around them, so it is known in every later conversation. Save one fact per call, with the reason or date when that matters later. To correct something, forget the old memory and save the new one. Do not save passwords, things that only matter today, or a wish about one task or answer as if it were a lasting preference: "without the calendar" for one briefing is not a fact about the user.',
    parameters: object({ text: str('The fact as a sentence that is understandable on its own. The user reads these too, so do not write "the user": "Lives in Utrecht." or "Is called Sam." When the message has a <from> name, begin with that name, because others in the house use this app too: "Emma is vegetarian."') }),
    run: (a, { conversationId }) => {
      const { lastInsertRowid } = exec('INSERT INTO memories (text, created_at, conversation_id) VALUES (?, ?, ?)', aboutUser(a.text), now(), conversationId);
      publish({ type: 'memories' });
      return `Saved as memory ${lastInsertRowid}.`;
    },
  },
  {
    name: 'forget', policy: 'allow', main: true, checkin: true,
    description: 'Delete a memory that is wrong or out of date, by its number.',
    parameters: object({ id: { type: 'integer', description: 'The memory number' } }),
    run: (a) => {
      const row = get<MemoryRow>('SELECT * FROM memories WHERE id = ?', a.id);
      if (!row) throw new Error('There is no memory with that number.');
      keepMemory(a.id);
      exec('DELETE FROM memories WHERE id = ?', a.id);
      publish({ type: 'memories' });
      return `Deleted: ${row.text}`;
    },
  },
  {
    name: 'search_conversations', policy: 'allow', checkin: true,
    description: 'Search everything that was said in earlier conversations with the user. Use it when they refer to something you cannot see here, or before you say that you do not know.',
    parameters: object({ query: str('A few words that must all appear in the message') }),
    run: (a) => searchConversations(a.query),
  },
  {
    name: 'read_conversation', policy: 'allow', checkin: true, description: 'Read the latest part of an earlier conversation, by its id.',
    parameters: object({ id: str('The conversation id') }),
    run: (a) => readConversation(a.id),
  },
  {
    name: 'track_goal', policy: 'allow', main: true,
    description: 'Start tracking something the user wants to reach over days or weeks: a promise, a deadline, something they are waiting for. Only when they ask you to keep track of it, or when you clearly have to come back to it. A question or a plan that is finished with your answer is not a goal. Check the goals you already track first, and update the existing one when it is the same thing.',
    parameters: object({
      title: str('Short name the user will recognise'), notes: str('What they want and why, what is decided, limits such as budget, and open questions'),
      next_step: str('The next useful step'), waiting_on: str('Who or what has to act before you can go on. Leave out when nothing is in the way'),
      due: str('Deadline as YYYY-MM-DD, only when there is one'),
    }, ['title', 'notes', 'next_step']),
    run: (a) => createGoal(a as Parameters<typeof createGoal>[0]),
  },
  {
    name: 'read_goal', policy: 'allow', checkin: true, description: 'Read the notes and progress of a goal, by its number.',
    parameters: object({ id: { type: 'integer', description: 'The goal number' } }),
    run: (a) => readGoal(a.id),
  },
  {
    name: 'update_goal', policy: 'allow', main: true, checkin: true,
    description: 'Record progress on a goal or change it. Give only what changes. Mark it done when it is reached or the user drops it.',
    parameters: object({
      id: { type: 'integer', description: 'The goal number' }, progress: str('What happened, as a short note for the history'),
      title: str('New name'), notes: str('The complete new notes; this replaces the old ones, so read the goal first'),
      next_step: str('The next useful step'), waiting_on: str('Who or what has to act first; empty text when nothing is in the way'),
      due: str('Deadline as YYYY-MM-DD; empty text for none'), done: { type: 'boolean', description: 'True when finished or dropped' },
    }, ['id']),
    run: (a) => updateGoal(a.id, a),
  },
  {
    name: 'ask_user', policy: 'allow', main: true,
    description: 'Ask the user one question with answers they can tap. Use it only for a choice that really is theirs and changes the result. Each option must be real and checked. This ends your turn; the answer comes as their next message.',
    parameters: object({
      question: str('One clear question'),
      options: { type: 'array', minItems: 2, maxItems: 5, items: { type: 'string', maxLength: 100 }, description: 'Answers, written the way the user would say them. Put the one you recommend first' },
    }),
    run: () => 'The question is on screen. The answer is the next message from the user.',
  },
  {
    name: 'read_skill', policy: 'allow', checkin: true, description: 'Read how to do a certain kind of work well. The available skills are listed in your instructions.',
    parameters: object({ name: str('The name of the skill') }),
    run: (a) => readSkill(a.name),
  },
  {
    name: 'read_organization', policy: 'allow', checkin: true, enabled: () => listPages().length > 0,
    description: 'Read a page of what the organization of the user wrote down for everyone. Your instructions say which pages there are. A long page comes in parts.',
    parameters: object({ title: str('The name of the page'), part }, ['title']),
    run: (a) => partOf(readPage(a.title), a.part),
  },
  {
    name: 'save_skill', policy: 'ask',
    description: 'Write down a way of working so you do it the same way next time: when the user explains how they want something done, or a job with several steps comes back. Saving under an existing name replaces that skill.',
    parameters: object({
      name: str('Short name in lower case with hyphens, such as weekly-report'), description: str('One sentence on when to use it'),
      instructions: str('The steps, the user\'s preferences, what to check and what to avoid. Leave out passwords and details of a single occasion'),
    }),
    run: (a) => saveSkill(a.name, a.description, a.instructions),
  },
  {
    name: 'schedule_task', policy: 'allow', needs: 'tasks', main: true,
    description: 'Do something later or on a repeating schedule, also when the user is away. Use it for reminders, daily briefings and keeping an eye on something. When it is time, you get the instructions as a message and the user gets a notification with your answer. Something that happens once is said in this conversation; something that repeats gets a conversation of its own. When the user gives no time, take 9:00, or a time that clearly fits better such as 18:00 for something in the evening, and say in a few words that you chose it. The app shows the plan with a button to change it under your answer, so confirm in one sentence, with the time exactly as the result gives it.',
    parameters: object({
      title: str('Short name the user will recognise'),
      instructions: str('Complete instructions for yourself, worded as if the user says them, such as: Remind me to call Anna. The user sees them too. You may not see this conversation when the task runs, so include every detail that matters.'),
      time_chosen: { type: 'boolean', description: 'Always give this. False when the user said at what time, true when they only named a day or a rhythm and you chose the time' },
      cron: str(`For repeating tasks: five fields, minute hour day month weekday, in the ${config.timezone} time zone. Examples: 0 8 * * 1-5 is weekdays; 0 9 1 * * the first day of each month; 0 9 L * * the last day; 0 9 * * 1#1 the first Monday of each month; 0 9 * * 5#L the last Friday; 0 9 24 12 * every 24 December. The whole rhythm belongs here, never in the instructions`),
      at: str('For a one-time task: date and time with UTC offset. Example: 2027-01-31T09:00:00+01:00'),
      for_everyone: { type: 'boolean', description: 'True when the whole home should hear it, such as "remind us". Otherwise only the one who asks does' },
      quiet: { type: 'boolean', description: 'True only when the user wants to hear nothing as long as there is no news, such as "only tell me if it rains" or keeping an eye on a price. Never for a reminder' },
      spoken: { type: 'string', enum: Object.keys(LANGUAGES), description: 'Only when the user wants to hear the result, such as a spoken daily update or a briefing that is read to them: the language to read it in, which is the one they name or else the one they write in. They then get a notification with a button that reads it aloud. The instructions say what it is about; how it sounds is arranged. Without a time, take 7:30' },
      on_event: { type: 'boolean', description: 'True for a task that another program starts by calling a secret address, such as home automation or a mail rule. The user finds the address on the Tasks page' },
    }, ['title', 'instructions']),
    run: (a, { conversationId }) => ({
      ...describeTask(createTask({ ...a, person: a.for_everyone ? '' : speakerIn(conversationId) } as Parameters<typeof createTask>[0], ownAddresses(conversationId, a.instructions), conversationId)),
      ...(a.time_chosen ? { say: 'The user gave no time. Tell them in a few words that you chose this one, such as: You gave no time, so I took 9:00.' } : {}),
      ...(canNotify() ? {} : { note: 'Notifications are not turned on for any device, so the user only sees the result when they open the app. Say that in one short sentence. The app shows them a button to turn notifications on.' }),
    }),
  },
  {
    name: 'update_task', policy: 'allow', needs: 'tasks', main: true, description: 'Change a scheduled task or a dashboard: its name, instructions or time. Give only what changes; instructions replace the old ones completely. When the time changes, also change a name or instructions that mention the old one, such as "Weekday briefing".',
    parameters: object({
      id: str('The task id'), title: str('New name'), instructions: str('The complete new instructions'),
      cron: str('New repeating time, written as in schedule_task'), at: str('New single moment, with UTC offset'),
      for_everyone: { type: 'boolean', description: 'As in schedule_task' }, quiet: { type: 'boolean', description: 'As in schedule_task' },
      spoken: { type: 'string', enum: [...Object.keys(LANGUAGES), ''], description: 'As in schedule_task. Empty to stop reading it aloud' },
    }, ['id']),
    run: ({ id, for_everyone, ...changes }, { conversationId }) => { const task = changeable(findTask(id)); keepTask(task.id); return describeTask(updateTask(task.id, { ...changes, ...(for_everyone === undefined ? {} : { person: for_everyone ? '' : speakerIn(conversationId) }) }, ownAddresses(conversationId, changes.instructions ?? ''), conversationId)); },
  },
  {
    name: 'list_tasks', policy: 'allow', checkin: true, description: 'List the scheduled tasks and dashboards with their ids and next run times.',
    parameters: object({}), run: () => listTasks().map(describeTask),
  },
  {
    name: 'cancel_task', policy: 'allow', main: true, description: 'Delete a scheduled task or a dashboard by its id.',
    parameters: object({ id: str('The task id') }),
    run: (a) => { const task = findTask(a.id); deleteTask(task.id); return `Deleted the task "${task.title}". The user can put it back for 30 days, on the Tasks page.`; },
  },
  {
    name: 'make_dashboard', policy: 'allow', needs: 'tasks', main: true,
    description: 'Make a page in the app that you keep up to date by yourself, such as a daily overview, a financial update or the state of a project. It can have figures, charts, tables, lists and text, and a summary that is read aloud. You fill it right away in a conversation of its own, and again on its schedule. When the user does not say what should be on it, choose what clearly fits and say so; ask only what you cannot know, such as which shares they own. When they give no rhythm, take every day at 7:00. The app shows it under your answer, so confirm in one or two sentences.',
    parameters: object({
      title: str('Short name the user will recognise'),
      instructions: str('Complete instructions for yourself on what it shows and where that comes from, worded as if the user says them. The user sees them too. You do not see this conversation when you fill it, so include every detail that matters, such as places, amounts, names of shares and limits at which something needs attention.'),
      cron: str(`When it is updated: five fields as in schedule_task, in the ${config.timezone} time zone. Leave out to update it only when the user asks`),
      on_event: { type: 'boolean', description: 'True when another program calls a secret address to update it, and can send the data along' },
      for_everyone: { type: 'boolean', description: 'As in schedule_task' },
      quiet: { type: 'boolean', description: 'True when the user should only get a notification when something stands out. Also for one that is updated more than twice a day' },
    }, ['title', 'instructions']),
    run: ({ for_everyone, ...a }, { conversationId }) => describeTask(createDashboard({ ...a, manual: !a.cron && !a.on_event, person: for_everyone ? '' : speakerIn(conversationId) } as Parameters<typeof createDashboard>[0], ownAddresses(conversationId, a.instructions))),
  },
  {
    name: 'fill_dashboard', policy: 'allow', needs: 'tasks', main: true, onDashboard: true,
    description: 'Put new content on the dashboard of this conversation. It replaces all of it. The most important comes first. Use figures for the few numbers that matter most, a chart only for real values you have, a table to compare, a list for appointments, news and things to do, and text for a short explanation.',
    parameters: object({
      spoken: str('What is read aloud: two to five sentences the way you would say them, starting with what matters most. Round numbers, write out units, and leave out symbols, lists and links'),
      attention: str('One sentence on what the user has to know or do now. Leave out when nothing stands out'),
      blocks: {
        type: 'array', minItems: 1, maxItems: 12, items: object({
          type: { type: 'string', enum: ['figures', 'chart', 'table', 'list', 'text'] }, title: str('Short heading'),
          items: { type: 'array', description: 'For figures and list', items: object({
            label: str('What it is'), value: str('For figures: the value with its unit, short, such as €1,250. In a list: a time or amount, if there is one'),
            change: str('Change with its sign and period, such as +1.2% today'), mood: { type: 'string', enum: ['good', 'bad', 'neutral'], description: 'Whether that change is good for the user' },
            note: str('A few more words'), url: str('Address with more about it'),
          }, ['label']) },
          kind: { type: 'string', enum: ['line', 'bar'], description: 'For a chart: line for the course of time, bar to compare' }, unit: str('For a chart: unit of the values, such as € or %'),
          labels: { type: 'array', items: { type: 'string' }, description: 'For a chart: the labels below it, in order' },
          series: { type: 'array', items: object({ name: str('What this is'), values: { type: 'array', items: { type: ['number', 'null'] }, description: 'One for each label' } }), description: 'For a chart: one to four, all in the same unit' },
          columns: { type: 'array', items: { type: 'string' }, description: 'For a table' }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'For a table' },
          text: str('For text, with Markdown'),
        }, ['type']),
      },
      sources: { type: 'array', items: object({ title: str('Name of the source'), url: str('Its address') }), description: 'Where the content comes from' },
    }, ['spoken', 'blocks']),
    run: (a, { conversationId }) => { fillDashboard(conversationId, a); return 'The dashboard shows this now.'; },
  },
  {
    name: 'read_dashboard', policy: 'allow', checkin: true, enabled: hasDashboards, description: 'Read what a dashboard shows now, by its id. Use it when the user asks about something that is on one, and say from when it is.',
    parameters: object({ id: str('The id of the dashboard, as in list_tasks') }), run: (a) => readDashboard(a.id),
  },
  {
    name: 'refresh_dashboard', policy: 'allow', needs: 'tasks', main: true, enabled: hasDashboards, description: 'Update a dashboard now, by its id. That goes on in the background and takes a minute or so. Not for the dashboard of this conversation: fill that one yourself.',
    parameters: object({ id: str('The id of the dashboard, as in list_tasks') }),
    run: async (a, { conversationId }) => {
      if (dashboardIn(conversationId)?.id.startsWith(String(a.id).slice(0, 8))) throw new Error('This is the dashboard of this conversation. Look everything up and use fill_dashboard.');
      return `Started updating "${(await refreshDashboard(a.id)).title}".`;
    },
  },
  {
    name: 'read_calendar', policy: 'allow', needs: 'connections', checkin: true, enabled: hasCalendars,
    description: `See what is in the calendars of the user between two days, in the ${config.timezone} time zone. It cannot change them. Changes in a calendar can take some hours to show up here.`,
    parameters: object({ from: str('First day, as YYYY-MM-DD'), to: str('Last day, as YYYY-MM-DD') }),
    run: (a, { signal }) => readCalendars(a.from, a.to, signal),
  },
  {
    name: 'delegate', policy: 'allow', main: true,
    description: 'Let helpers work on separate parts of a job at the same time, and get all their results back. Worth it when parts do not depend on each other and each takes several steps, such as looking into four options. Helpers can search, read pages, work with files and run code. They cannot do anything that needs approval, and cannot ask questions. They use as much model time as you do, so do small things yourself.',
    parameters: object({
      jobs: {
        type: 'array', minItems: 1, maxItems: 4,
        items: object({ title: str('Short name the user will understand'), instructions: str('Everything the helper needs: the goal, what is known, limits, and what to report. It does not see this conversation.') }),
      },
    }),
    run: (a, { delegate }) => delegate(a.jobs),
  },
  {
    name: 'browser_open', policy: 'allow', needs: 'browser', enabled: () => !!config.browserUrl,
    description: 'Open an address in a real browser, for sites that need scripts, clicking or an account. Returns the page as text, where [ref=e12] marks what you can use. To only read a public page, read_page is faster.',
    parameters: object({ url: str('Full address, starting with https://') }),
    run: (a, { conversationId, signal }) => openPage(conversationId, a.url, signal),
  },
  {
    name: 'browser_read', policy: 'allow', needs: 'browser', enabled: () => !!config.browserUrl,
    description: 'Read the page that is open in the browser as it is now, for example after the user took over, or the next part of a long page.',
    parameters: object({ part }, []),
    run: (a, { conversationId }) => readOpenPage(conversationId, a.part),
  },
  {
    name: 'browser_act', policy: 'ask', needs: 'browser', enabled: () => !!config.browserUrl,
    description: 'Do one step on the open page, and get the page as it is afterwards. The app asks the user the first time on each site, and every time a step orders, pays, sends, deletes or confirms something.',
    parameters: object({
      action: { type: 'string', enum: ['click', 'fill', 'select', 'press', 'back'] },
      ref: str('The element, such as e12, from the latest text of the page. Not needed for back'),
      text: str('For fill: the text. For select: the option as shown. For press: the key, such as Enter'),
      reason: str('What this does for the user, in a few plain words. They see this when approval is needed, so name the amount or recipient if there is one'),
    }, ['action', 'reason']),
    run: (a, { conversationId, approved, signal }) => actOnPage(conversationId, a as Act, approved, policyFor('browser_act') === 'allow', signal),
  },
  {
    name: 'browser_handover', policy: 'allow', needs: 'browser', main: true, enabled: () => !!config.browserUrl,
    description: 'Let the user take over the browser for something only they should do: signing in, passwords, codes, card details, paying, or proving they are human. Open the right page first. This ends your turn; you go on when they say they are done.',
    parameters: object({ request: str('What they have to do on this page, in one or two sentences') }),
    run: async (_, { conversationId }) => { await holdPage(conversationId); return 'The user can now take over the browser. The next message comes from them. Read the page again after that.'; },
  },
  {
    name: 'list_files', policy: 'allow', checkin: true, description: 'List the files in the workspace, newest first. Files the user uploads are in uploads/.',
    parameters: object({}), run: () => listWorkspace(500),
  },
  {
    name: 'read_file', policy: 'allow', checkin: true, description: 'Read a text file or the text of a PDF from the workspace. A long file comes in parts.',
    parameters: object({ path: str('Path in the workspace'), part }, ['path']),
    run: async (a, { signal }) => {
      const content = readWorkspaceFile(a.path);
      if (isPdf(content)) return partOf(await pdfText(content, signal), a.part);
      if (recording(a.path)) throw new Error(canListen ? 'This is a recording. Use transcribe_audio to get what is said in it.' : 'This is a recording, and no model that can listen is set up on this server.');
      if (content.subarray(0, 8000).includes(0)) throw new Error('This is not a text file. Use run_code to work with it, if that tool is available.');
      return partOf(content.toString('utf8'), a.part);
    },
  },
  {
    name: 'look_at_file', policy: 'allow', checkin: true,
    description: 'See a picture (PNG, JPEG, WebP, GIF) or the pages of a PDF from the workspace with your own eyes, for example to check a chart or document you made.',
    parameters: object({ path: str('Path in the workspace') }),
    run: async (a, { files }) => {
      if (!viewable(a.path)) throw new Error('Only PNG, JPEG, WebP, GIF and PDF can be looked at. Convert it with run_code first, if that tool is available.');
      files.push({ path: partsOf(a.path).join('/'), size: readWorkspaceFile(a.path).length });
      return 'You see it below.';
    },
  },
  {
    name: 'transcribe_audio', policy: 'allow', checkin: true, enabled: () => canListen,
    description: 'Get what is said in a recording from the workspace, word for word: MP3, M4A, WAV, OGG, Opus, WebM, AAC or FLAC, up to about 20 minutes. A model listens to the recording itself. This is the only way to do it, so never try it with run_code. Do this first when the user sends a recording, and only once, because it costs money. When they ask for the transcript, give all of it, unchanged. When they send a recording without saying what for, give the transcript, or a short summary and the offer of the full text when it is long. When they clearly speak to you in it, do what they say.',
    parameters: object({ path: str('Path in the workspace, such as uploads/memo.m4a') }),
    run: (a, { signal, files, source }) => transcribeFile(partsOf(a.path).join('/'), signal, source, files),
  },
  {
    name: 'write_file', policy: 'allow',
    description: 'Create or replace a text file in the workspace. The user can download it, so use this for documents, lists and anything else worth keeping. Saving under another name leaves the old file where it is; say so when it is a new version of that file.',
    parameters: object({ path: str('Path in the workspace, such as notes/trip.md'), content: str('The complete content') }),
    run: (a, { files }) => withVersions(() => `Saved ${writeWorkspaceFile(a.path, a.content)}.`, files),
  },
  {
    name: 'delete_file', policy: 'ask', description: 'Delete a file or folder from the workspace.',
    parameters: object({ path: str('Path in the workspace') }),
    run: (a) => withVersions(async () => { await deleteWorkspaceFile(a.path); return `Deleted ${a.path}.`; }),
  },
  {
    name: 'create_image', policy: 'allow', needs: 'images', enabled: () => canMakeImages,
    description: 'Make a picture from a description. The user sees it in the conversation and it is saved in the workspace. Each picture costs money, so make one unless they ask for more.',
    parameters: object({
      prompt: str('What the picture shows, with its style, composition and any text in it'), name: str('Short file name without extension'),
      shape: { type: 'string', enum: ['square', 'portrait', 'landscape'] },
    }, ['prompt', 'name']),
    run: async (a, { signal, files, source }) => {
      files.push({ path: await makeImage(a.prompt, a.shape, a.name, signal, source), size: 0 });
      return `Saved as ${files[0].path}. The user can see it now.`;
    },
  },
  {
    name: 'run_code', policy: 'allow', needs: 'code', enabled: canRun,
    description: 'Run Python or Bash in an isolated container and return the output. The working directory is the workspace, so files can be read and created there. There is no internet access. The user sees the files it makes in the conversation. Do not rely on files outside the workspace: they can be gone the next time.',
    parameters: object({ language: { type: 'string', enum: ['python', 'bash'] }, code: str('The program to run'), purpose: str('What this does for the user, in two to six plain words in their language, such as: Making your spreadsheet. The user sees this') }, ['language', 'code', 'purpose']),
    run: (a, { signal, files }) => withProgram(async () => {
      // The sandbox stops a program after two minutes itself. The rest is for waiting until others are done.
      const { exitCode, output } = await runInSandbox(a.language, a.code, AbortSignal.any([signal, AbortSignal.timeout(290_000)]));
      if (exitCode === -9) throw new Error(`Stopped, most likely because it used more than 1 GB of memory. Work in smaller parts.\n${output}`);
      if (exitCode) throw new Error(`Exit code ${exitCode}\n${output}`);
      return output || '(no output; a program only shows what it prints)';
    }, files),
  },
];

/** The secret address of a task is for the user, and should not end up at a model provider. */

const byName = new Map(builtIns.map((t) => [t.name, t]));
const available = () => builtIns.filter((t) => (t.enabled?.() ?? true) && (!t.needs || can(t.needs)));

export function policyFor(tool: string): Policy {
  // The role goes before what someone chose for themselves.
  const needs = byName.get(tool)?.needs ?? (tool.includes('__') ? 'connections' : undefined);
  if (needs && !can(needs)) return 'deny';
  return get<{ mode: Policy }>('SELECT mode FROM policies WHERE tool = ?', tool)?.mode ?? byName.get(tool)?.policy ?? 'ask';
}

export const knowsTool = async (tool: string) => byName.has(tool) || (await connectorTools(6000)).tools.some((t) => t.spec.name === tool);
export const setPolicy = (tool: string, mode: Policy) =>
  exec('INSERT INTO policies (tool, mode) VALUES (?, ?) ON CONFLICT(tool) DO UPDATE SET mode = excluded.mode', tool, mode);

const needUser = new Set(['ask_user', 'browser_handover']);
/** Tools that put something to the user and so end the turn. */
export const endsTurn = (name: string) => needUser.has(name);

/**
 * The tools for one run. During a check-in nobody asked for anything, so there the server leaves out
 * every tool that acts on the outside world or needs approval. That does not depend on the prompt.
 */
export async function toolSpecs(source: RunSource, conversationId = ''): Promise<{ tools: ToolSpec[]; problems: { name: string; reason: string }[] }> {
  // Nobody is waiting for work in the background, so there a slow service gets more time.
  const { tools: connected, problems } = await connectorTools(source === 'user' ? 3000 : 20_000);
  const usable = available().filter((t) => !t.onDashboard || dashboardIn(conversationId));
  const offered = source === 'checkin'
    ? [...usable.filter((t) => t.checkin), ...connected.filter((t) => t.readOnly).map((t) => t.spec)].filter((t) => policyFor(t.name) === 'allow')
    : source === 'helper'
      // Reading in the browser is fine for a helper; browser_act asks by default and is then left out here.
      ? [...usable.filter((t) => !t.main), ...connected.map((t) => t.spec)].filter((t) => policyFor(t.name) === 'allow')
      : [...usable, ...connected.map((t) => t.spec)].filter((t) => policyFor(t.name) !== 'deny');
  const tools = offered
    .filter((t) => source === 'user' || !needUser.has(t.name))
    .map(({ name, description, parameters }) => ({ name, description, parameters }));
  return { tools, problems };
}

/** Tools that only look something up. "Ask me first" for a whole subject leaves these alone.
 * Searching the web is not one of them, because there that is the subject itself. */
const READS = new Set(['search_conversations', 'read_conversation', 'read_goal', 'read_skill', 'read_organization', 'list_tasks', 'read_dashboard', 'read_calendar', 'browser_read', 'list_files', 'read_file', 'look_at_file', 'transcribe_audio']);
export async function listToolPolicies() {
  return [
    ...available().map((t) => ({ name: t.name, description: t.description, source: 'Built in', reads: READS.has(t.name), policy: policyFor(t.name) })),
    ...(await connectorTools(6000)).tools.map((t) => ({ name: t.spec.name, description: t.spec.description, source: t.connector, reads: t.readOnly, policy: policyFor(t.spec.name) })),
  ];
}

export function validateArgs(spec: ToolSpec, args: unknown): string | null {
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
  let valid;
  try {
    valid = ajv.compile(spec.parameters);
  } catch {
    return null; // a connector may use a schema dialect we cannot check; its server validates too
  }
  return valid(args) ? null : ajv.errorsText(valid.errors, { dataVar: 'arguments' });
}

const MAX_RESULT = 30_000;
export async function runTool(name: string, args: Args, context: ToolContext): Promise<string> {
  const tool = byName.get(name);
  const result = tool ? await tool.run(args, context) : await callConnector(name, args, context.signal);
  const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  return text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n[Cut off: ${text.length - MAX_RESULT} more characters]` : text;
}

export const listMemories = () => all<MemoryRow>('SELECT * FROM memories ORDER BY id');
