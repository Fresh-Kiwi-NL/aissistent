import { createHash } from 'node:crypto';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { can } from './accounts.ts';
import { all, exec, get, type ConnectorRow } from './db.ts';
import { isSignedIn, oauthProvider } from './oauth.ts';
import type { ToolSpec } from './types.ts';
import { outward } from './web.ts';

type Remote = { connectorId: string; connector: string; original: string; readOnly: boolean; spec: ToolSpec };
type Connection = { client: Client; tools: Remote[]; at: number; /** Whether it was opened by someone who may use services in the network of the server. */ local: boolean };
const connections = new Map<string, Promise<Connection>>();
const failures = new Map<string, { message: string; at: number }>();
/** After a failure a connector is left alone for a while, so it does not slow down every message. */
const REST = 2 * 60_000;
const CALL_TIMEOUT = 2 * 60_000;
const needSignIn = new Set<string>();

/** A name for the tools of a connector that no other one has, because permissions go by the names of tools. */
export function freePrefix(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20).replace(/_$/, '') || 'service';
  for (let i = 1; ; i++) {
    const prefix = i > 1 ? `${base}_${i}` : base;
    if (!get('SELECT 1 FROM connectors WHERE prefix = ?', prefix)) return prefix;
  }
}
const forget = (prefix: string) => exec(`DELETE FROM policies WHERE tool LIKE ? ESCAPE '\\'`, `${`${prefix}__`.replace(/_/g, '\\_')}%`);
/** Connectors from before the prefix was kept. The first one with a name keeps its permissions. */
export function nameOldConnectors() { for (const row of all<ConnectorRow>('SELECT * FROM connectors WHERE prefix IS NULL ORDER BY name')) {
  const prefix = freePrefix(row.name);
  if (/^service|_\d+$/.test(prefix)) for (const old of ['', prefix.replace(/_\d+$/, ''), prefix]) forget(old);
  exec(`UPDATE connectors SET prefix = ?, tools = '[]' WHERE id = ?`, prefix, row.id);
} }
/** The connector that a tool belongs to, by the name the user gave it. */
export const serviceName = (tool: string) => get<{ name: string }>('SELECT name FROM connectors WHERE prefix = ?', tool.slice(0, tool.indexOf('__')))?.name;
export const serviceNames = () => Object.fromEntries(all<ConnectorRow>('SELECT * FROM connectors').map((c) => [c.prefix, c.name]));

const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 6);
/** Models allow few signs in a name. When two tools would then be called the same, both get a mark of their own. */
export function toolNames(prefix: string, originals: string[]) {
  const plain = originals.map((o) => `${prefix}__${o.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64));
  return plain.map((name, i) => (plain.indexOf(name) === plain.lastIndexOf(name) ? name : `${name.slice(0, 57)}_${short(originals[i])}`));
}

async function open(row: ConnectorRow): Promise<Connection> {
  const local = can('local');
  const client = new Client({ name: 'aissistent', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(row.url), { fetch: outward(local), ...(row.token
    ? { requestInit: { headers: { Authorization: `Bearer ${row.token}` } } }
    : isSignedIn(row) ? { authProvider: oauthProvider(row.id) } : {}) }), { timeout: 15_000 });
  const found: Awaited<ReturnType<Client['listTools']>>['tools'] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { timeout: 15_000 });
    found.push(...page.tools.filter((t) => !found.some((f) => f.name === t.name)));
    cursor = page.nextCursor;
  } while (cursor);
  const names = toolNames(row.prefix, found.map((t) => t.name));
  const tools = found.map((t, i): Remote => ({
    connectorId: row.id, connector: row.name, original: t.name, readOnly: t.annotations?.readOnlyHint === true,
    spec: { name: names[i], description: `[${row.name}] ${t.description ?? t.name}`, parameters: t.inputSchema as Record<string, unknown> },
  }));
  exec('UPDATE connectors SET tools = ? WHERE id = ?', JSON.stringify(tools), row.id);
  return { client, tools, at: Date.now(), local };
}

/** With "later", calls that are still going on can finish first. */
export function disconnect(id: string, later = false) {
  const old = connections.get(id);
  const close = () => void old?.then((c) => c.client.close()).catch(() => {});
  if (later) setTimeout(close, CALL_TIMEOUT).unref(); else close();
  connections.delete(id);
  failures.delete(id);
}

function explain(error: Error & { cause?: { code?: string }; code?: unknown }) {
  if (/is not a public address/.test(`${error.message} ${(error.cause as Error | undefined)?.message}`)) return 'This address is not public. Only people with the permission for it can use services in the network of the server.';
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONN/.test(`${error.message} ${error.cause?.code}`)) return 'I cannot reach this address. Check it for typing mistakes.';
  if (error.code === 404 || error.code === 405 || /Unexpected (content type|token)/i.test(error.message)) return 'There is no such service at this address.';
  return error.message;
}
async function connection(row: ConnectorRow) {
  const current = connections.get(row.id);
  const known = await current;
  // A role can change in the meantime.
  if (known && known.local === can('local') && Date.now() - known.at < 10 * 60_000) return known;
  if (current) disconnect(row.id, true);
  const opening = open(row);
  connections.set(row.id, opening);
  try {
    const opened = await opening;
    failures.delete(row.id);
    needSignIn.delete(row.id);
    return opened;
  } catch (error) {
    connections.delete(row.id);
    const denied = error instanceof UnauthorizedError || (error as { code?: unknown }).code === 401;
    if (denied) needSignIn.add(row.id); else needSignIn.delete(row.id);
    failures.set(row.id, { message: denied ? 'You need to sign in.' : explain(error as Error & { cause?: { code?: string } }), at: Date.now() });
    throw error;
  }
}

/**
 * Every connector with its tools. One that is slow or fails has the tools it had before: it keeps connecting
 * in the background, and a call waits for that.
 */
async function look(patienceMs: number, tryAll = false) {
  const rows = all<ConnectorRow>('SELECT * FROM connectors WHERE enabled = 1 ORDER BY name');
  return Promise.all(rows.map(async (row) => {
    const before = JSON.parse(row.tools) as Remote[];
    const failed = () => ({ row, tools: before, problem: failures.get(row.id)?.message ?? 'It does not answer.' });
    if (!tryAll && Date.now() - (failures.get(row.id)?.at ?? 0) < REST) return failed();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ row: ConnectorRow; tools: Remote[]; problem: string | null }>((resolve) => {
      timer = setTimeout(() => resolve({ row, tools: before, problem: before.length && !tryAll ? null : 'No answer yet.' }), patienceMs);
    });
    return Promise.race([connection(row).then((c) => ({ row, tools: c.tools, problem: null }), failed), late]).finally(() => clearTimeout(timer));
  }));
}
export async function connectorTools(patienceMs = 3000): Promise<{ tools: Remote[]; problems: { name: string; reason: string }[] }> {
  if (!can('connections')) return { tools: [], problems: [] };
  const found = await look(patienceMs);
  return { tools: found.flatMap((f) => f.tools), problems: found.flatMap((f) => (f.problem ? [{ name: f.row.name, reason: f.problem }] : [])) };
}

export async function callConnector(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const tool = (await connectorTools(15_000)).tools.find((t) => t.spec.name === name);
  if (!tool) throw new Error('This tool is not available right now.');
  const { client } = await connection(get<ConnectorRow>('SELECT * FROM connectors WHERE id = ?', tool.connectorId)!)
    .catch((e) => { throw new Error(`${tool.connector} cannot be reached now: ${failures.get(tool.connectorId)?.message ?? (e as Error).message}`); });
  let result;
  try {
    result = await client.callTool({ name: tool.original, arguments: args }, undefined, { signal, timeout: CALL_TIMEOUT });
  } catch (error) {
    disconnect(tool.connectorId, true); // reconnect next time, in case the session had expired
    throw error;
  }
  const content = (result.content ?? []) as { type: string; text?: string }[];
  const text = content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n')
    || (result.structuredContent ? JSON.stringify(result.structuredContent) : '');
  if (result.isError) throw new Error(text || 'The tool reported an error.');
  return text;
}

export async function listConnectors() {
  const found = new Map((await look(6000, true)).map((f) => [f.row.id, f]));
  return all<ConnectorRow>('SELECT * FROM connectors ORDER BY name').map((row) => ({
    id: row.id, name: row.name, url: row.url, enabled: !!row.enabled, hasToken: !!row.token,
    signIn: isSignedIn(row) && !needSignIn.has(row.id) ? 'done' : needSignIn.has(row.id) && !row.token ? 'needed' : null,
    error: found.get(row.id)?.problem ?? null,
    tools: found.get(row.id)?.tools.map((t) => t.spec.name) ?? [],
  }));
}

export function removeConnector(id: string) {
  const row = get<ConnectorRow>('SELECT * FROM connectors WHERE id = ?', id);
  if (!row) return false;
  disconnect(id);
  // Otherwise a new connector with the same name would get the permissions of this one.
  forget(row.prefix);
  exec('DELETE FROM connectors WHERE id = ?', id);
  return true;
}
