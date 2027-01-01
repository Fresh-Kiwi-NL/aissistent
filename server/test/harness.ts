/** Starts the real server with an empty database against the stand-in model. */
import { checkAnswer } from './described.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startMock } from './mock-model.ts';

export const PASSWORD = 'correct horse battery';
const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});

export async function harness(extra: (mockUrl: string) => Record<string, string> = () => ({}), prepare = (_dir: string) => {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aissistent-'));
  const workspace = path.join(dir, 'workspace');
  prepare(dir);
  const mock = await startMock();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/api/v1`;
  let server: ChildProcess;
  let described: Promise<any> | undefined;

  const h = {
    dir, workspace, mock, base, port, token: '', env: {
      PATH: process.env.PATH!, PORT: String(port), TZ: 'Europe/Amsterdam', ASSISTANT_PASSWORD: PASSWORD, DB_PATH: path.join(dir, 'a.db'), WORKSPACE_DIR: workspace,
      ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: mock.url, OPENAI_API_KEY: 'k', OPENAI_BASE_URL: mock.url,
      CUSTOM_BASE_URL: mock.url, DEFAULT_MODEL: 'custom:mock', CONTEXT_TOKENS: '3000', RETRY_UNIT_MS: '40', TRUST_PROXY: 'yes', NOTIFY_DELAY_MS: '300', AUTO_MEMORY: 'off', AUTO_TITLES: 'off', ...extra(mock.url),
    } as Record<string, string>,
    async start(): Promise<void> {
      server = spawn(process.execPath, ['src/index.ts'], { stdio: ['ignore', 'pipe', 'inherit'], env: h.env });
      await new Promise<void>((resolve, reject) => {
        server.stdout!.on('data', (d) => String(d).includes('listening') && resolve());
        server.once('exit', () => reject(new Error('The server did not start.')));
      });
    },
    stop: (): Promise<void> => new Promise<void>((resolve) => { server.once('exit', () => resolve()); server.kill('SIGKILL'); }),
    async close(): Promise<void> { await h.stop(); mock.close(); },
    async call(method: string, url: string, body?: unknown, auth?: string): Promise<{ status: number; body: any }> {
      const res = await fetch(base + url, {
        method, headers: { authorization: `Bearer ${auth ?? h.token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const answer = await res.json() as any;
      if (res.ok) {
        described ??= (await fetch(`${base}/openapi.json`)).json();
        checkAnswer(await described, method, url, answer);
      }
      return { status: res.status, body: answer };
    },
    async until(id: string, ...statuses: string[]): Promise<any> {
      for (let i = 0; i < 300; i++) {
        const { body } = await h.call('GET', `/conversations/${id}`);
        if (statuses.includes(body.run?.status)) return body;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(`Run did not reach ${statuses}: ${JSON.stringify((await h.call('GET', `/conversations/${id}`)).body.run)}`);
    },
    say: async (text: string, model = 'custom:mock'): Promise<string> => (await h.call('POST', '/conversations', { text, model })).body.id as string,
    signIn: async (device = 'test'): Promise<string> => (await h.call('POST', '/login', { password: PASSWORD, device })).body.token as string,
    async upload(name: string, content: Buffer | string, type: string): Promise<any> {
      const form = new FormData();
      form.set('file', new File([content as string], name, { type }));
      return (await fetch(`${base}/files`, { method: 'POST', headers: { authorization: `Bearer ${h.token}` }, body: form })).json() as Promise<any>;
    },
  };
  await h.start();
  h.token = await h.signIn();
  return h;
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
