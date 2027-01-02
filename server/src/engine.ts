import { randomUUID } from 'node:crypto';
import { actsAtOnce, checkAct, checkOpen, closePage, type Act } from './browser.ts';
import { can } from './accounts.ts';
import { config } from './config.ts';
import { fit, history, learnFiles, learnOverflow, showsFiles } from './context.ts';
import {
  activeRun, addMessage, all, exec, get, getConversation, getRun, kv, messageRows, now, runTools,
  type ApprovalRow, type ConversationRow, type RunRow, type TaskRow,
} from './db.ts';
import { keepConversation } from './deleted.ts';
import { publish } from './events.ts';
import { learn } from './learn.ts';
import { giveTitle } from './titles.ts';
import { checkinMessage, dashboardMessage, helperMessage, isNothing, spokenMessage, systemPrompt, taskMessage } from './prompt.ts';
import { classify, ProviderError } from './providers/errors.ts';
import { backupModel, defaultModel, mayUse, modelLimits, resolveModel, usable } from './providers/index.ts';
import { distinctCalls } from './providers/shared.ts';
import { gaveAddress } from './recall.ts';
import { languageName, say, translated } from './languages.ts';
import { perSpace } from './space.ts';
import { taskOf } from './tasks.ts';
import { canRead } from './live/reader.ts';
import { soundOf } from './updates.ts';
import { hurry, notify } from './push.ts';
import { endsTurn, policyFor, runTool, toolSpecs, validateArgs, type Job } from './tools.ts';
import type { AssistantMessage, FileRef, Message, RunSource, RunStatus, ToolCall, ToolMessage, Turn, TurnRequest, UserMessage } from './types.ts';
import { day, overBackgroundLimit, monthlyStop, recordUsage } from './usage.ts';
import { explain, shortly } from './wording.ts';

/**
 * A run is everything the assistant does in answer to one message. Each step is stored as it happens,
 * so a run does not depend on a connected client and survives a restart of the server.
 */
type Live = { runId: string; controller: AbortController; text: string; thinking: string; /** Ends the wait for a retry. */ wake?: () => void };
const live = new Map<string, Live>();
const helperDone = new Map<string, () => void>();

export class Conflict extends Error {}
/** Something that is not there any more. */
export class Missing extends Error {}

export const liveState = (conversationId: string) => {
  const l = live.get(conversationId);
  return l ? { text: l.text, thinking: l.thinking } : null;
};

export function createConversation(title: string, model: string, parentId: string | null = null) {
  const id = randomUUID();
  exec('INSERT INTO conversations (id, title, model, created_at, updated_at, parent_id) VALUES (?, ?, ?, ?, ?, ?)', id, title, model, now(), now(), parentId);
  publish({ type: 'conversation', id });
  return getConversation(id)!;
}

function setStatus(run: RunRow, status: RunStatus, error: string | null = null) {
  exec('UPDATE runs SET status = ?, error = ? WHERE id = ?', status, error, run.id);
  publish({ type: 'run', conversationId: run.conversation_id, runId: run.id, status, error, retryAt: status === 'running' ? run.retry_at : null });
  if (status !== 'running' && status !== 'waiting') setImmediate(runPending, run.conversation_id);
  if (run.source !== 'helper') return;
  const parent = getConversation(run.conversation_id)?.parent_id;
  if (parent) publish({ type: 'conversation', id: parent });
  if (status !== 'running') void closePage(run.conversation_id);
}

function append(run: RunRow, message: Message) {
  publish({ type: 'message', conversationId: run.conversation_id, message: addMessage(run.conversation_id, run.id, message) });
}

const fitting = (model: string) => (can('models') && mayUse(model) ? model : defaultModel() || model);
/** Throws the reason when no work can start now. To ask before anything changes. */
export function checkStart(model: string) {
  usable(fitting(model));
  const stop = monthlyStop();
  if (stop) throw new Conflict(stop);
}
export function startRun(conversationId: string, input: { text: string; files?: FileRef[]; source?: RunSource; spoken?: boolean; relayed?: boolean; from?: string }) {
  const conversation = getConversation(conversationId);
  if (!conversation) throw new Error('This conversation does not exist.');
  const source = input.source ?? 'user';
  const message: UserMessage = {
    role: 'user', text: input.text, sentAt: localTime(new Date()),
    ...(input.files?.length ? { files: input.files } : {}), ...(source === 'user' ? {} : { source }), ...(input.spoken ? { spoken: true } : {}), ...(input.relayed ? { relayed: true } : {}), ...(input.from ? { from: input.from } : {}),
  };
  const busy = activeRun(conversationId);
  if (busy?.status === 'running') {
    if (source !== 'user') throw new Conflict('The previous run is still busy.');
    // The assistant reads it before its next step, so the user can adjust the work while it goes on.
    exec('INSERT INTO queued_messages (run_id, body) VALUES (?, ?)', busy.id, JSON.stringify(message));
    publish({ type: 'conversation', id: conversationId });
    if (!isGoing(busy)) revive(busy);
    return busy.id;
  }
  checkStart(conversation.model);
  if (busy) {
    closeOpenCalls(busy, source === 'user' ? 'Not approved. The user sent a new message instead.' : 'Not approved in time.');
    setStatus(busy, 'done');
  }
  return begin(conversationId, [message], source);
}

/** Models that just failed, and until when new work goes to the second model right away. */
const down = new Map<string, number>();
const DOWN = 5 * 60_000;

function begin(conversationId: string, messages: UserMessage[], source: RunSource) {
  const row = getConversation(conversationId)!;
  // The organization can have changed what someone may choose since this conversation began.
  const chosen = fitting(row.model);
  if (chosen !== row.model) exec('UPDATE conversations SET model = ? WHERE id = ?', chosen, conversationId);
  const model = (down.get(chosen) ?? 0) > Date.now() ? backupModel() || usable(chosen) : usable(chosen);
  const run: RunRow = {
    // The instructions and tools are filled in by the loop, because connectors can take a while to answer.
    id: randomUUID(), conversation_id: conversationId, status: 'running', model, chosen, system: '', tools: '',
    source, steps: 0, error: null, created_at: now(), attempts: 0, retry_at: null, told: 0, settled: 0,
  };
  exec('INSERT INTO runs (id, conversation_id, status, model, chosen, system, tools, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    run.id, conversationId, run.status, run.model, run.chosen, run.system, run.tools, run.source, run.created_at);
  // Earlier runs are over, so their instructions and tools are no longer needed.
  exec(`UPDATE runs SET system = '', tools = '' WHERE conversation_id = ? AND id != ? AND tools != ''`, conversationId, run.id);
  for (const message of messages) append(run, message);
  setStatus(run, 'running');
  void loop(run.id);
  return run.id;
}

function localTime(date: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: config.timezone, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'longOffset',
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName.replace('GMT', 'UTC')}`;
}

/** Takes the conversation back to just before a message of the user, so it can be sent again or in other words. */
export function rewind(conversationId: string, messageId: number) {
  const row = get<{ body: string }>('SELECT body FROM messages WHERE id = ? AND conversation_id = ?', messageId, conversationId);
  const message = row && JSON.parse(row.body) as Message;
  if (message?.role !== 'user' || message.source) throw new Conflict('Only your own messages can be sent again.');
  const busy = activeRun(conversationId);
  if (busy?.status === 'running') throw new Conflict('Stop the current work first.');
  if (busy) { closeOpenCalls(busy, 'Not approved.'); setStatus(busy, 'done'); }
  exec('DELETE FROM messages WHERE conversation_id = ? AND id >= ?', conversationId, messageId);
  exec('DELETE FROM runs WHERE conversation_id = ? AND NOT EXISTS (SELECT 1 FROM messages WHERE run_id = runs.id)', conversationId);
  exec('UPDATE conversations SET summary = NULL, summary_upto = 0, clipped_upto = 0 WHERE id = ? AND summary_upto >= ?', conversationId, messageId);
  publish({ type: 'messages.removed', conversationId, from: messageId });
}

export function deleteConversation(id: string) {
  const { parent_id } = getConversation(id)!;
  if (parent_id && activeRun(id)) throw new Conflict('This helper is still working. Stop the main conversation first.');
  exec('DELETE FROM queued_messages WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)', id);
  exec('DELETE FROM pending_runs WHERE task_id IN (SELECT id FROM tasks WHERE conversation_id = ?)', id);
  stopRun(id);
  void closePage(id);
  const run = activeRun(id);
  if (run) closeOpenCalls(run, 'Stopped by the user before this was finished.');
  if (!parent_id) keepConversation(id);
  exec('DELETE FROM conversations WHERE id = ?', id);
  publish({ type: 'conversation.deleted', id });
  publish({ type: 'approvals' });
}

/** Continue a run that ended in an error or at the step limit. */
export function retryRun(runId: string) {
  const run = getRun(runId);
  if (!run) return false;
  if (run.status === 'running' && wake(run.conversation_id)) return true;
  const latest = get<{ id: string }>('SELECT id FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1', run.conversation_id);
  if (run.status !== 'error' || latest?.id !== run.id) throw new Conflict('This can no longer be continued.');
  followModel(run);
  run.model = usable(run.model);
  exec('UPDATE runs SET model = ?, steps = 0, attempts = 0, retry_at = NULL WHERE id = ?', run.model, run.id);
  overLimitAllowed.add(run.id);
  setStatus(run, 'running');
  void loop(run.id);
  return true;
}
/** Runs the user told to go on although background work used its amount for the day. */
const overLimitAllowed = new Set<string>();

export function stopRun(conversationId: string) {
  const running = live.get(conversationId);
  if (running) return running.controller.abort();
  const run = activeRun(conversationId);
  if (run) stopped(run, 'Stopped by the user before this ran.');
}

/** Everything of this account ends, because it is switched off. */
export function stopEverything() {
  exec('DELETE FROM queued_messages');
  exec('DELETE FROM pending_runs');
  for (const { conversation_id } of all<RunRow>(`SELECT * FROM runs WHERE status IN ('running', 'waiting')`)) stopRun(conversation_id);
}

/** Stop ends the work that was going on. What the user sent in the meantime is a new wish, so that is still answered. */
function stopped(run: RunRow, reason: string) {
  const sent = pullQueued(run);
  closeOpenCalls(run, reason);
  const dropped = pendingRuns(run.conversation_id);
  if (dropped.length) exec('DELETE FROM pending_runs WHERE task_id = ?', dropped[0].task_id);
  setStatus(run, 'stopped', dropped.length ? 'What was waiting to run after this is cancelled too.' : null);
  if (sent.length) begin(run.conversation_id, sent, 'user');
}

export function decide(approvalId: string, approve: boolean, always: boolean) {
  const approval = get<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', approvalId);
  // An app that did not get the answer asks again.
  if (approval?.status === (approve ? 'approved' : 'denied')) return;
  if (!approval) throw new Missing('Not found.');
  if (approval.status !== 'pending') throw new Conflict('This was already decided.');
  if (approve && policyFor(approval.tool) === 'deny') throw new Conflict('You set this to “Never” in the meantime.');
  exec('UPDATE approvals SET status = ? WHERE id = ?', approve ? 'approved' : 'denied', approvalId);
  if (approve && always) {
    exec(`INSERT INTO policies (tool, mode) VALUES (?, 'allow') ON CONFLICT(tool) DO UPDATE SET mode = 'allow'`, approval.tool);
  }
  publish({ type: 'approvals' });
  const run = getRun(approval.run_id)!;
  // While the run is still busy with other calls it picks the decision up by itself. It does not wait for the other questions.
  if (run.status === 'waiting') {
    setStatus(run, 'running');
    void loop(run.id);
  }
}

export const pendingApprovals = () => all<ApprovalRow & { title: string }>(
  `SELECT a.*, c.title FROM approvals a JOIN conversations c ON c.id = a.conversation_id WHERE a.status = 'pending' ORDER BY a.created_at`,
).map((a) => {
  const args = JSON.parse(a.args);
  return { id: a.id, conversationId: a.conversation_id, title: a.title, tool: a.tool, canAlways: policyFor(a.tool) === 'ask', ...(explain(a.tool, args) ?? { question: '', details: [] }), args, callKey: a.call_key, createdAt: a.created_at };
});

/** Tool calls of the latest turn that have no result yet. The key is unique even when a model repeats call ids. */
function openCalls(run: RunRow): { key: string; call: ToolCall }[] {
  const rows = all<{ id: number; body: string }>('SELECT id, body FROM messages WHERE run_id = ? ORDER BY id', run.id)
    .map((r) => ({ id: r.id, message: JSON.parse(r.body) as Message }));
  const index = rows.findLastIndex((r) => r.message.role === 'assistant');
  if (index < 0) return [];
  const answered = new Set(rows.slice(index + 1).flatMap((r) => (r.message.role === 'tool' ? [r.message.callId] : [])));
  return (rows[index].message as AssistantMessage).toolCalls
    .filter((call) => !answered.has(call.id))
    .map((call) => ({ key: `${rows[index].id}:${call.id}`, call }));
}

function answer(run: RunRow, call: ToolCall, result: string, isError = false, files: ToolMessage['files'] = [], decision?: ToolMessage['decision']) {
  append(run, { role: 'tool', callId: call.id, name: call.name, result, ...(isError ? { isError } : {}), ...(decision ? { decision } : {}), ...(files.length ? { files: files.slice(0, 20) } : {}) });
}

export const queuedMessages = (runId: string) =>
  all<{ body: string }>('SELECT body FROM queued_messages WHERE run_id = ? ORDER BY id', runId).map((r) => JSON.parse(r.body) as UserMessage);

function pullQueued(run: RunRow) {
  const messages = queuedMessages(run.id);
  exec('DELETE FROM queued_messages WHERE run_id = ?', run.id);
  return messages;
}
/** Moves messages that came in during the run into the conversation. Only call this when no tool call is open. */
function takeQueued(run: RunRow) {
  const messages = pullQueued(run);
  for (const message of messages) append(run, message);
  return messages.length > 0;
}

/** The question the run ended on, when the latest turn put one to the user. */
function askedQuestion(run: RunRow) {
  const last = all<{ body: string }>(`SELECT body FROM messages WHERE run_id = ? ORDER BY id DESC`, run.id)
    .map((r) => JSON.parse(r.body) as Message);
  const turn = last.findIndex((m) => m.role === 'assistant');
  if (turn < 0) return undefined;
  const shown = new Set(last.slice(0, turn).flatMap((m) => (m.role === 'tool' && endsTurn(m.name) && !m.isError ? [m.callId] : [])));
  const call = (last[turn] as AssistantMessage).toolCalls.find((c) => shown.has(c.id));
  return call && String(call.args.question ?? call.args.request);
}

/** Model APIs reject a history with unanswered calls, so a run never ends with one open. */
function closeOpenCalls(run: RunRow, reason: string) {
  for (const { call } of openCalls(run)) answer(run, call, reason, true);
  takeQueued(run);
  if (exec(`UPDATE approvals SET status = 'expired' WHERE run_id = ? AND status = 'pending'`, run.id).changes) publish({ type: 'approvals' });
}

/** What the user was asked, for the log. Read before it is carried out, because afterwards the thing itself can be gone. */
const askedAbout = (a: ApprovalRow) => shortly(a.tool, JSON.parse(a.args), true);

/** Runs what may run and asks for what needs approval. Otherwise the run has to wait for the user, who may have been asked already. */
async function settleCalls(run: RunRow, signal: AbortSignal): Promise<'settled' | 'asked' | 'waiting'> {
  let asked = false;
  const specs = new Map(runTools(run).map((t) => [t.name, t]));
  for (;;) {
    const open = openCalls(run);
    if (!open.length) return 'settled';
    const ready: { call: ToolCall; approved: boolean; question?: string }[] = [];
    let refused = 0, browsing = false;
    for (const { key, call } of open) {
      // One step on a page at a time and in order. The next one has to wait, also for the user: it could change what they are deciding about.
      if (call.name.startsWith('browser_')) { if (browsing) continue; browsing = true; }
      const refuse = (reason: string) => { answer(run, call, reason, true); refused++; };
      const approval = get<ApprovalRow>('SELECT * FROM approvals WHERE run_id = ? AND call_key = ?', run.id, key);
      if (approval?.status === 'pending') continue;
      if (approval?.status === 'approved') { ready.push({ call, approved: true, question: askedAbout(approval) }); continue; }
      if (approval) {
        const question = askedAbout(approval);
        answer(run, call, `The user declined this: ${question}`, true, [], { approved: false, question });
        refused++;
        continue;
      }

      const spec = specs.get(call.name);
      const policy = policyFor(call.name);
      if (!spec) { refuse(`There is no tool called ${call.name}.`); continue; }
      if (call.invalid) { refuse('The arguments were not a valid JSON object.'); continue; }
      const problem = validateArgs(spec, call.args);
      if (problem) { refuse(`Invalid arguments: ${problem}`); continue; }
      if (policy === 'deny') { refuse('The user has turned this tool off.'); continue; }
      let shown = call.args;
      let ask = policy === 'ask';
      if (call.name === 'browser_act') {
        // What needs approval here depends on the page, and the user sees what the server found on it.
        try {
          const found = await orStop(checkAct(run.conversation_id, call.args as unknown as Act, policy === 'allow'), signal);
          ask = !!found;
          if (found) shown = found;
        } catch (e) { signal.throwIfAborted(); refuse((e as Error).message); continue; }
      }
      const address = ['browser_open', 'read_page', 'download_file'].includes(call.name) && String(call.args.url);
      // Opening some addresses already does something, such as confirming an order. An address from the user is what they want.
      if (address && !ask && !gaveAddress(run.conversation_id, address)) ask = call.name === 'browser_open' ? await orStop(checkOpen(run.conversation_id, address), signal) : actsAtOnce(address, false);
      if (!ask) { ready.push({ call, approved: false }); continue; }
      if (run.source === 'checkin' || run.source === 'helper') { refuse('This needs approval, which you cannot ask for here. Report what still has to be done.'); continue; }
      exec('INSERT INTO approvals (id, run_id, conversation_id, call_key, tool, args, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        randomUUID(), run.id, run.conversation_id, key, call.name, JSON.stringify(shown), 'pending', now());
      asked = true;
      publish({ type: 'approvals' });
    }
    if (!ready.length && !refused) return asked ? 'asked' : 'waiting';
    await Promise.all(ready.map(async ({ call, approved, question }) => {
      let outcome: [string, boolean];
      const files: ToolMessage['files'] = [];
      try {
        outcome = [await orStop(runTool(call.name, call.args, {
          conversationId: run.conversation_id, signal, approved, files, source: run.source, delegate: (jobs) => delegate(run, jobs, signal),
        }), signal), false];
      } catch (error) {
        // fetch only says "fetch failed"; the reason is in the cause.
        const { message, cause } = error as Error;
        outcome = [[message || 'The tool failed.', (cause as Error | undefined)?.message].filter(Boolean).join(': '), true];
      }
      if (!signal.aborted) answer(run, call, ...outcome, files, question === undefined ? undefined : { approved: true, question });
    }));
    signal.throwIfAborted();
  }
}

type Handlers = Pick<TurnRequest, 'onText' | 'onThinking'>;

/** One request to the model, given up when nothing has come in for a long time. */
async function request(run: RunRow, signal: AbortSignal, input: Pick<TurnRequest, 'system' | 'tools' | 'messages'> & Handlers) {
  const { provider, model } = resolveModel(run.model);
  const silent = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Some services take a request and then say nothing for a long time. A reminder does not wait for that.
  const late = setTimeout(() => tellPlainly(run, noAnswerYet), config.plainAfterMs);
  const onActivity = () => { clearTimeout(timer); clearTimeout(late); timer = setTimeout(() => silent.abort(), config.silenceMs); };
  timer = setTimeout(() => silent.abort(), config.silenceMs);
  try {
    const turn = await provider.run({ ...input, messages: distinctCalls(input.messages), model, maxOutput: modelLimits(run.model).maxOutput, onActivity, signal: AbortSignal.any([signal, silent.signal]) });
    exec('UPDATE runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cost = cost + ? WHERE id = ?', turn.usage.input, turn.usage.output, turn.usage.cost ?? 0, run.id);
    recordUsage(run, turn.usage);
    return turn;
  } catch (error) {
    if (silent.signal.aborted && !signal.aborted) throw new ProviderError('The connection timed out.');
    throw error;
  } finally {
    clearTimeout(timer);
    clearTimeout(late);
  }
}

/** The next turn of the model. Handles what the user should not be bothered with: outages and conversations that got too long. */
async function nextTurn(run: RunRow, state: Live, handlers: Handlers): Promise<Turn> {
  const { signal } = state.controller;
  for (let shrunk = 0; ;) {
    Object.assign(state, { text: '', thinking: '' });
    let withFiles = false;
    try {
      await fit(run, (r) => request(run, signal, { ...r, tools: [], onText: () => {}, onThinking: () => {} }));
      const messages = history(run);
      withFiles = showsFiles(messages);
      const turn = await request(run, signal, { system: run.system, tools: runTools(run), messages, ...handlers });
      if (run.attempts) setRetry(run, 0, null);
      return turn;
    } catch (error) {
      if (signal.aborted) throw error;
      const { provider } = resolveModel(run.model);
      const failure = classify(error, provider.label, withFiles);
      if (failure.kind === 'overflow' && shrunk++ < 6 && learnOverflow(run)) continue;
      if (failure.kind === 'files' && learnFiles(run, failure.message)) continue;
      if (failure.kind === 'permanent' || run.attempts >= 2) if (useBackup(run)) { shrunk = 0; continue; }
      const delay = Math.max(DELAYS[run.attempts] * config.retryUnitMs, failure.retryAfter ?? 0);
      if (failure.kind !== 'temporary' || !(delay <= 2 * 3_600_000)) throw new Error(failure.message);
      setRetry(run, run.attempts + 1, new Date(Date.now() + delay).toISOString(), failure.message);
      if (run.attempts >= 2) tellPlainly(run, noAnswerYet);
      await waitForRetry(run, state);
    }
  }
}

/** Seconds between tries, together about half an hour. After that the user is told. */
const DELAYS = [2, 5, 15, 30, 60, 120, 240, 300, 300, 300, 300, 300];

function setRetry(run: RunRow, attempts: number, at: string | null, reason: string | null = null) {
  Object.assign(run, { attempts, retry_at: at });
  exec('UPDATE runs SET attempts = ?, retry_at = ? WHERE id = ?', attempts, at, run.id);
  setStatus(run, 'running', reason);
}

async function waitForRetry(run: RunRow, state: Live) {
  const { signal } = state.controller;
  signal.throwIfAborted();
  await new Promise<void>((resolve) => {
    const go = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(go, Math.max(0, Date.parse(run.retry_at!) - Date.now()));
    state.wake = go;
    signal.addEventListener('abort', go, { once: true });
  });
  state.wake = undefined;
  signal.throwIfAborted();
  setRetry(run, run.attempts, null);
  followModel(run);
}

/** The work goes on with the second model of the user when the first one keeps failing. */
function useBackup(run: RunRow) {
  const backup = backupModel();
  if (!backup || backup === run.model) return false;
  down.set(run.model, Date.now() + DOWN);
  Object.assign(run, { model: backup, attempts: 0 });
  exec('UPDATE runs SET model = ?, attempts = 0 WHERE id = ?', backup, run.id);
  return true;
}

/** Goes on with the model that the conversation has now, which the user may have changed because of the problem. */
function followModel(run: RunRow) {
  const { model } = getConversation(run.conversation_id)!;
  if (model === run.chosen) return;
  Object.assign(run, { model, chosen: model });
  exec('UPDATE runs SET model = ?, chosen = ? WHERE id = ?', model, model, run.id);
}

/** Tries again right away when a run is waiting for its provider. */
export function wake(conversationId: string) {
  const waiting = live.get(conversationId)?.wake;
  waiting?.();
  return !!waiting;
}

/** Gives up on waiting, not on the work itself, when the user presses stop. */
function orStop<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** The regional form of the device that asked for this work. Work in the background has none. */
const localeOf = (run: RunRow) => messageRows(run.conversation_id).filter((r) => r.run_id === run.id).map((r) => JSON.parse(r.body) as Message).findLast((m) => m.role === 'user')?.locale;

async function loop(runId: string) {
  const run = getRun(runId)!;
  const state: Live = { runId, controller: new AbortController(), text: '', thinking: '' };
  const { signal } = state.controller;
  live.set(run.conversation_id, state);
  const stream = (kind: 'text' | 'thinking') => (delta: string) => {
    if (signal.aborted) return;
    publish({ type: 'delta', conversationId: run.conversation_id, kind, offset: state[kind].length, text: delta });
    state[kind] += delta;
  };
  try {
    if (run.retry_at) await waitForRetry(run, state);
    if (!run.tools) {
      const { tools, problems } = await orStop(toolSpecs(run.source, run.conversation_id), signal);
      Object.assign(run, { tools: JSON.stringify(tools), system: systemPrompt(tools, problems, modelLimits(run.model).context, localeOf(run)) });
      exec('UPDATE runs SET system = ?, tools = ? WHERE id = ?', run.system, run.tools, run.id);
    }

    for (let silent = 0; ;) {
      const calls = await settleCalls(run, signal);
      if (calls !== 'settled') {
        setStatus(run, 'waiting');
        if (calls === 'waiting') return;
        const asked = pendingApprovals().filter((a) => a.conversationId === run.conversation_id);
        notify(() => ({ kind: 'approval', title: say('Your approval is needed'), body: asked.map((a) => shortly(a.tool, a.args)).join('\n'), conversationId: run.conversation_id, ...(asked.length === 1 ? { approvalId: asked[0].id } : {}) }), personOfRun(run));
        return;
      }
      const changed = takeQueued(run);
      const question = !changed && askedQuestion(run);
      if (question) return finish(run, question);
      const { steps } = getRun(run.id)!;
      // Nobody is there to say "go on" during work in the background.
      const most = config.maxSteps * (run.source === 'user' ? 1 : 2);
      if (steps >= most) throw new Error(`Paused after ${most} steps. Continue if you want the assistant to go on.`);
      if (!overLimitAllowed.has(run.id) && overBackgroundLimit(run.source)) {
        // Something that repeats says this once a day. Anything else, such as a reminder, is always worth telling.
        const told = `${day()} ${run.conversation_id}`;
        const known = (kv.get('limitTold') ?? '').split('\n').filter((l) => l.startsWith(day()));
        const again = known.includes(told) && !get('SELECT 1 FROM tasks WHERE conversation_id = ? AND run_at IS NOT NULL', run.conversation_id);
        if (run.source !== 'helper') kv.set('limitTold', [...new Set([...known, told])].join('\n'));
        return fail(run, 'Paused: work in the background has used its amount for today. Continue anyway, or change the limit under Settings, Usage.', again);
      }
      const stop = monthlyStop();
      if (stop) return fail(run, stop);
      exec('UPDATE runs SET steps = steps + 1 WHERE id = ?', run.id);

      const turn = await nextTurn(run, state, { onText: stream('text'), onThinking: stream('thinking') });
      signal.throwIfAborted();
      Object.assign(state, { text: '', thinking: '' });
      if (turn.text || turn.toolCalls.length) {
        append(run, {
          role: 'assistant', text: turn.text, toolCalls: turn.toolCalls, model: run.model,
          ...(turn.thinking ? { thinking: turn.thinking } : {}), ...(turn.raw ? { raw: turn.raw } : {}),
        });
      }
      if (turn.stop === 'tools') continue;
      if (turn.stop === 'refusal') return fail(run, 'The model declined to answer this. Rephrase it, or choose another model.');
      if (turn.stop === 'length') return fail(run, 'The answer was cut off because it reached the maximum length.');
      if (!turn.text) {
        if (takeQueued(run) || !silent++) continue; // it often works the second time
        // Some models say nothing more when their tools did the job.
        if (get(`SELECT 1 FROM messages WHERE run_id = ? AND json_extract(body, '$.role') = 'tool'`, run.id)) return finish(run, 'The work is finished.');
        return fail(run, 'The model gave an empty answer.');
      }
      if (takeQueued(run)) continue; // the user added something in the meantime
      return finish(run, turn.text);
    }
  } catch (error) {
    if (!getRun(run.id)) return; // the conversation was deleted
    if (state.text) append(run, { role: 'assistant', text: state.text, toolCalls: [], model: run.model });
    if (signal.aborted) {
      stopped(run, 'Stopped by the user. This may have been carried out in part.');
    } else {
      fail(run, (error as Error).message);
    }
  } finally {
    if (live.get(run.conversation_id) === state) live.delete(run.conversation_id);
    helperDone.get(runId)?.();
  }
}

/** Helpers that work at the same moment, for all conversations of one person together. The rest waits for its turn. */
const HELPERS = 4;
const queue = perSpace(() => ({ helping: 0, inLine: [] as (() => void)[] }));
async function turnToHelp(signal: AbortSignal) {
  const own = queue();
  const { inLine } = own;
  if (own.helping >= HELPERS) {
    let go = () => {};
    const turn = new Promise<void>((resolve) => { go = resolve; });
    inLine.push(go);
    try { await orStop(turn, signal); } catch (e) {
      const at = inLine.indexOf(go);
      if (at >= 0) inLine.splice(at, 1); else passOn(); // its turn came at the moment of stopping
      throw e;
    }
  } else own.helping++;
}
function passOn() { const own = queue(), next = own.inLine.shift(); if (next) next(); else own.helping--; }

/** Runs several helpers at the same time. Each has its own conversation, which the user can open. */
async function delegate(run: RunRow, jobs: Job[], signal: AbortSignal) {
  const reports = await Promise.all(jobs.map(async (job) => {
    try { await turnToHelp(signal); } catch { return ''; }
    const { id } = createConversation(job.title.slice(0, 100), run.model, run.conversation_id);
    const stop = () => stopRun(id);
    try {
      const runId = startRun(id, { text: helperMessage(job), source: 'helper' });
      signal.addEventListener('abort', stop);
      if (signal.aborted) stop();
      if (getRun(runId)?.status === 'running') await orStop(new Promise<void>((resolve) => { helperDone.set(runId, resolve); }), signal).finally(() => helperDone.delete(runId));
      const { status, error } = getRun(runId) ?? { status: 'stopped', error: null };
      const last = messageRows(id).map((r) => JSON.parse(r.body) as Message).findLast((m) => m.role === 'assistant');
      const text = last?.role === 'assistant' ? last.text : '';
      return `## ${job.title}\n${status === 'done' ? '' : `This helper did not finish${error ? `: ${error}` : ''}.${text ? ' What it had so far:' : ''}\n`}${text}`;
    } catch (e) {
      return `## ${job.title}\nThis helper did not start: ${(e as Error).message}`;
    } finally {
      signal.removeEventListener('abort', stop);
      passOn();
    }
  }));
  signal.throwIfAborted();
  return reports.join('\n\n');
}

/** Who should hear about this work: the person that the task is for. */
const personOfRun = (run: RunRow) => (run.source === 'task' && taskOf(run.conversation_id)?.person) || '';
const noAnswerYet = () => say('I could not work this out further yet, because my AI model does not answer. I keep trying.');

function finish(run: RunRow, text: string) {
  setStatus(run, 'done');
  if (run.source === 'user') { void learn(run.conversation_id); void giveTitle(run.conversation_id); }
  if (run.source === 'helper') return;
  if (run.source === 'checkin') kv.set('lastCheckin', run.created_at);
  if (run.source !== 'user' && isNothing(text)) {
    // A reminder always arrives, whatever the model makes of it.
    if (run.source === 'task' && !taskOf(run.conversation_id)?.quiet && tellPlainly(run)) return;
    return stayDown(run);
  }
  markUnread(run.conversation_id);
  const task = run.source === 'task' ? taskOf(run.conversation_id) : undefined;
  if (task?.spoken) {
    // The sound is made before the user hears of it, so it starts at once. The notification does not depend on it.
    notify(() => ({ kind: 'answer', title: task.title, body: say('Your update is ready to listen to.'), conversationId: run.conversation_id, listenId: task.id, listen: say('Listen') }), task.person, canRead ? HOLD : 0);
    void soundOf(task, true).catch(() => {}).finally(() => hurry(run.conversation_id));
    return;
  }
  notify(() => ({ kind: 'answer', title: task?.title || getConversation(run.conversation_id)!.title, body: text, conversationId: run.conversation_id, ...dashboardOf(run) }), personOfRun(run));
}
/** A notification waits this long at most for the sound of a spoken update. */
const HOLD = 90_000;
/** Where a notification about this work leads, when it is about a dashboard. */
const dashboardOf = (run: RunRow) => { const task = run.source === 'task' ? taskOf(run.conversation_id) : undefined; return task && task.board !== null ? { dashboardId: task.id } : {}; };

/** A run with nothing to say should not move the conversation to the top of the list. */
function stayDown(run: RunRow) {
  exec(`UPDATE conversations SET updated_at = coalesce(
    (SELECT max(created_at) FROM messages WHERE conversation_id = conversations.id AND run_id != ?), updated_at) WHERE id = ?`, run.id, run.conversation_id);
  publish({ type: 'conversation', id: run.conversation_id });
}

/**
 * What was planned for one moment, such as a reminder of medicine, has to arrive also when the model cannot be used. Then the user
 * gets it in the words in which it was planned. Returns false when that is not possible or was done already.
 */
function tellPlainly(run: RunRow, why = () => '') {
  const task = run.source === 'task' && !run.told ? taskOf(run.conversation_id) : undefined;
  if (!task?.run_at) return false;
  run.told = 1;
  run.system += '\n\n# This task\nYou could not be reached at its time, so the app already showed the user the plain text of this task. If there is nothing to look up or do beyond that, such as with a simple reminder, answer only NOTHING_TO_REPORT.';
  exec('UPDATE runs SET told = 1, system = ? WHERE id = ?', run.system, run.id);
  markUnread(run.conversation_id);
  notify(() => ({ kind: 'answer', title: task.title, body: `${task.instructions}\n\n${why()}`.trim(), conversationId: run.conversation_id }), task.person);
  return true;
}

/** With "quiet", the user already knows about this from another run. */
function fail(run: RunRow, message: string, quiet = false) {
  if (!openCalls(run).length) takeQueued(run);
  setStatus(run, 'error', message);
  if (run.source === 'helper') return;
  if (quiet) return stayDown(run);
  if (tellPlainly(run, () => translated(message))) return;
  markUnread(run.conversation_id);
  notify(() => ({ kind: 'answer', title: say('Could not finish: {title}', { title: (run.source === 'task' && taskOf(run.conversation_id)?.title) || getConversation(run.conversation_id)!.title }), body: translated(message), conversationId: run.conversation_id, ...dashboardOf(run) }), personOfRun(run));
}

/** The user is done with what a task said, or hears it again later. */
export function settle(conversationId: string) {
  exec('UPDATE runs SET settled = 1 WHERE id = (SELECT id FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1)', conversationId);
  exec('UPDATE conversations SET unread = 0 WHERE id = ?', conversationId);
  publish({ type: 'conversation', id: conversationId });
}

function markUnread(id: string) {
  exec('UPDATE conversations SET unread = 1 WHERE id = ?', id);
  publish({ type: 'conversation', id });
}

/** Work in the background uses the default model of now, unless the user chose another one for that conversation. */
function followDefault(conversationId: string) {
  if (defaultModel()) exec('UPDATE conversations SET model = ? WHERE id = ? AND own_model = 0', defaultModel(), conversationId);
}

/** A conversation that only has the work of a task, not one where the user asked for it. */
const isOwn = (id: string) => get<{ source: string | null }>(`SELECT json_extract(body, '$.source') AS source FROM messages WHERE conversation_id = ? AND json_extract(body, '$.role') = 'user' ORDER BY id LIMIT 1`, id)?.source !== null;
function taskConversation(task: TaskRow) {
  const existing = get<ConversationRow>('SELECT c.* FROM conversations c JOIN tasks t ON t.conversation_id = c.id WHERE t.id = ?', task.id);
  // Something that was asked for in another conversation is said there, unless that is busy or still shows another reminder.
  if (existing && (!task.run_at || isOwn(existing.id) || !(activeRun(existing.id) || reminderOf(existing)))) return existing;
  const made = createConversation(task.title, defaultModel());
  exec('UPDATE tasks SET conversation_id = ? WHERE id = ?', made.id, task.id);
  publish({ type: 'tasks' });
  return made;
}

/** Returns true when it has to wait for the previous run of the same task. */
export async function runTask(task: TaskRow, note = ''): Promise<boolean> {
  const conversation = taskConversation(task);
  const own = isOwn(conversation.id);
  if (own) followDefault(conversation.id);
  const busy = activeRun(conversation.id);
  if (busy) {
    // Starting now would throw away what the user still has to decide, or mix up two jobs. It runs right after.
    exec('INSERT INTO pending_runs (task_id, note) VALUES (?, ?)', task.id, note);
    exec('DELETE FROM pending_runs WHERE task_id = ? AND id NOT IN (SELECT id FROM pending_runs WHERE task_id = ? ORDER BY id DESC LIMIT 20)', task.id, task.id);
    publish({ type: 'conversation', id: conversation.id });
    if (busy.status === 'waiting') notify(() => ({ kind: 'approval', title: say('Still waiting for you: {title}', { title: task.title }), body: say('This task has to run again, but the previous time still needs your approval.'), conversationId: conversation.id }), task.person);
    return true;
  }
  try {
    startRun(conversation.id, { text: task.board !== null ? dashboardMessage(task.title, task.instructions, note, !!task.quiet) : task.spoken ? spokenMessage(task.title, task.instructions, languageName(task.spoken)!, note, !!task.quiet) : taskMessage(task.title, task.instructions, note, !own, !task.run_at || !!task.quiet), source: 'task' });
  } catch (error) {
    console.error(`Task "${task.title}" did not start:`, (error as Error).message);
    tellAbout(task, () => ({ title: say('Task did not start: {title}', { title: task.title }), body: [task.run_at && task.instructions, translated((error as Error).message)].filter(Boolean).join('\n\n') }));
  }
  return false;
}
/** Something the app itself has to say about a task. Also kept in its conversation, for who has no notifications. */
export function tellAbout(task: TaskRow, words: () => { title: string; body: string }) {
  const id = taskConversation(task).id;
  const { title, body } = words();
  publish({ type: 'message', conversationId: id, message: addMessage(id, null, { role: 'assistant', text: `${title}\n\n${body}`, toolCalls: [], model: 'app' }) });
  markUnread(id);
  notify(() => ({ kind: 'notice', ...words(), conversationId: id }), task.person);
}

/** A result of a task that the user has not seen yet. Reminders are shown on every screen until then. */
export function reminderOf(conversation: ConversationRow) {
  if (!conversation.unread) return null;
  const run = get<RunRow>('SELECT * FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1', conversation.id);
  if (run?.source !== 'task' || run.settled || !(run.status === 'done' || run.told)) return null;
  const rows = messageRows(conversation.id);
  const last = rows.slice(rows.findIndex((r) => r.run_id === run.id)).map((r) => JSON.parse(r.body) as Message).findLast((m) => m.role === 'assistant');
  const task = taskOf(conversation.id);
  if (task && task.board !== null) return null; // it has a page of its own
  const text = last?.role === 'assistant' && last.text && !isNothing(last.text) ? last.text : run.told ? task?.instructions : '';
  return text ? { taskId: task?.id ?? null, title: task?.title ?? conversation.title, text: text.slice(0, 400), person: task?.person ?? '', spoken: !!task?.spoken } : null;
}

export const pendingRuns = (conversationId: string) =>
  all<{ task_id: string; note: string }>('SELECT p.* FROM pending_runs p JOIN tasks t ON t.id = p.task_id WHERE t.conversation_id = ? ORDER BY p.id', conversationId);

/** Starts a task again when that was asked while it was busy. Everything that came in is handled in one run. */
function runPending(conversationId: string) {
  const pending = pendingRuns(conversationId);
  if (!pending.length || activeRun(conversationId)) return;
  exec('DELETE FROM pending_runs WHERE task_id = ?', pending[0].task_id);
  const notes = pending.map((p) => p.note).filter(Boolean);
  void runTask(get<TaskRow>('SELECT * FROM tasks WHERE id = ?', pending[0].task_id)!,
    [`You were still busy with the previous run when this was asked${pending.length > 1 ? ` ${pending.length} times` : ''}.`, ...notes].join('\n\n'));
}

/** The assistant looks around by itself. Started by the schedule in checkins.ts. */
export async function runCheckin(input: { conversationId: string | null; preferences: string; since: string }) {
  let conversation = input.conversationId ? getConversation(input.conversationId) : undefined;
  if (conversation && activeRun(conversation.id)) return conversation.id;
  const recent = all<{ id: string; title: string }>(
    'SELECT id, title FROM conversations WHERE updated_at > ? AND id != ? AND parent_id IS NULL ORDER BY updated_at DESC LIMIT 15', input.since, conversation?.id ?? '');
  conversation ??= createConversation(say('Check-ins'), defaultModel());
  followDefault(conversation.id);
  startRun(conversation.id, { text: checkinMessage(input.preferences, recent), source: 'checkin' });
  return conversation.id;
}

/** Picks up runs that were interrupted by a restart, and what was waiting for them. */
export function recoverRuns() {
  // The conversation that started a helper is told about the restart and decides what is still needed.
  exec(`UPDATE runs SET status = 'stopped' WHERE source = 'helper' AND status = 'running'`);
  reviveRuns();
  for (const { id } of all<{ id: string }>('SELECT DISTINCT t.conversation_id AS id FROM pending_runs p JOIN tasks t ON t.id = p.task_id WHERE t.conversation_id IS NOT NULL')) runPending(id);
}

const isGoing = (run: RunRow) => live.get(run.conversation_id)?.runId === run.id;
/** A run can lose its loop when even its failure could not be written down, for example on a full disk. */
export function reviveRuns() {
  for (const run of all<RunRow>(`SELECT * FROM runs WHERE status = 'running'`)) if (!isGoing(run)) revive(run);
}
function revive(run: RunRow) {
  if (run.source === 'helper') return setStatus(run, 'stopped');
  const undecided = new Set(all<ApprovalRow>(`SELECT * FROM approvals WHERE run_id = ? AND status = 'pending'`, run.id).map((a) => a.call_key));
  for (const { key, call } of openCalls(run)) {
    if (!undecided.has(key)) answer(run, call, 'The work was interrupted while this was running. It may or may not have been carried out; check before doing it again.', true);
  }
  void loop(run.id);
}
