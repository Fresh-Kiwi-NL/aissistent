import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aissistent-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'a.db'), WORKSPACE_DIR: dir });
const { exec, get } = await import('../src/db.ts');
const { finishSignIn, startSignIn } = await import('../src/oauth.ts');
const { disconnect, listConnectors } = await import('../src/connectors.ts');

test('signing in to a connector, and renewing the access', async () => {
  let origin = '';
  let challenge = '';
  let valid = '';
  let issued = 0;
  const service = createServer(async (req, res) => {
    const url = new URL(req.url!, origin);
    let raw = '';
    if (url.pathname !== '/mcp') for await (const chunk of req) raw += chunk;
    const json = (body: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (url.pathname.startsWith('/.well-known/')) {
      return json({
        issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`,
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.pathname === '/register') return json({ ...JSON.parse(raw), client_id: 'client-1' }, 201);
    if (url.pathname === '/token') {
      const form = new URLSearchParams(raw);
      const proven = form.get('grant_type') === 'refresh_token' ? form.get('refresh_token') === 'renew'
        : form.get('code') === 'the-code' && createHash('sha256').update(form.get('code_verifier')!).digest('base64url') === challenge;
      if (!proven) return json({ error: 'invalid_grant' }, 400);
      valid = `access-${++issued}`;
      return json({ access_token: valid, token_type: 'Bearer', refresh_token: 'renew', expires_in: 3600 });
    }
    if (!valid || req.headers.authorization !== `Bearer ${valid}`) {
      res.setHeader('www-authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
      return json({ error: 'unauthorized' }, 401);
    }
    const mcp = new McpServer({ name: 'x', version: '1' });
    mcp.registerTool('look', { annotations: { readOnlyHint: true } }, async () => ({ content: [] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => service.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(service.address() as { port: number }).port}`;

  exec(`INSERT INTO connectors (id, prefix, name, url, token) VALUES ('c', 'mail', 'Mail', ?, '')`, `${origin}/mcp`);
  const row = () => get<any>(`SELECT * FROM connectors WHERE id = 'c'`);
  assert.equal((await listConnectors())[0].signIn, 'needed');

  const address = new URL(await startSignIn(row(), 'https://home.example'));
  assert.equal(address.searchParams.get('redirect_uri'), 'https://home.example/api/v1/connectors/callback');
  challenge = address.searchParams.get('code_challenge')!;
  const state = address.searchParams.get('state')!;
  assert.ok(state.length > 30);

  await assert.rejects(finishSignIn({ code: 'the-code', state: 'guess' }), /not known/);
  await assert.rejects(finishSignIn({ code: 'the-code' }), /not known/);
  await finishSignIn({ code: 'the-code', state, iss: origin });
  disconnect('c');
  let [connector] = await listConnectors();
  assert.deepEqual([connector.signIn, connector.tools], ['done', ['mail__look']]);
  assert.ok(!JSON.stringify(connector).includes('access-1'));
  await assert.rejects(finishSignIn({ code: 'the-code', state }), /not known/, 'works once');

  valid = 'expired-on-the-server';
  disconnect('c');
  [connector] = await listConnectors();
  assert.equal(connector.signIn, 'done');
  assert.equal(valid, 'access-2');

  const second = new URL(await startSignIn(row(), 'https://home.example'));
  await assert.rejects(finishSignIn({ code: 'x', state: second.searchParams.get('state')!, iss: 'https://other.example' }), /another service/);
  service.closeAllConnections();
  service.close();
});
