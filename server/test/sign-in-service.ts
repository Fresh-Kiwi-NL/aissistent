import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';

/** A sign-in service that lets everyone in as "who". */
export async function service() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const state = { origin: '', who: {} as Record<string, unknown>, asked: new URLSearchParams(), close: () => {} };
  const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, state.origin);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const json = (body: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({ issuer: state.origin, authorization_endpoint: `${state.origin}/authorize`, token_endpoint: `${state.origin}/token`, jwks_uri: `${state.origin}/keys`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
    }
    // Whoever comes to sign in is sent straight back.
    if (url.pathname === '/authorize') {
      state.asked = url.searchParams;
      return res.writeHead(302, { location: `${state.asked.get('redirect_uri')}?code=abc&state=${state.asked.get('state')}` }).end();
    }
    if (url.pathname === '/keys') return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: '1', alg: 'RS256', use: 'sig' }] });
    if (url.pathname === '/token') {
      const form = new URLSearchParams(raw);
      if (createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== state.asked.get('code_challenge')) return json({ error: 'invalid_grant' }, 400);
      const at = Math.floor(Date.now() / 1000);
      const content = `${b64({ alg: 'RS256', kid: '1' })}.${b64({ iss: state.origin, aud: state.asked.get('client_id'), iat: at, exp: at + 60, nonce: state.asked.get('nonce'), ...state.who })}`;
      return json({ access_token: 'x', token_type: 'Bearer', id_token: `${content}.${createSign('RSA-SHA256').update(content).sign(privateKey).toString('base64url')}` });
    }
    json({}, 404);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  state.close = () => server.close();
  return state;
}
