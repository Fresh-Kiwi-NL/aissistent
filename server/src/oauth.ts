import { randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { all, exec, get, type ConnectorRow } from './db.ts';

import { outward } from './web.ts';

/** Everything about signing in to one connector. It never leaves the server. */
type Saved = {
  client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; discovery?: OAuthDiscoveryState;
  redirect?: string; state?: string; startedAt?: number;
};
const load = (id: string): Saved => JSON.parse(get<ConnectorRow>('SELECT * FROM connectors WHERE id = ?', id)?.oauth ?? '{}');
const change = (id: string, values: Partial<Saved>) =>
  exec('UPDATE connectors SET oauth = ? WHERE id = ?', JSON.stringify({ ...load(id), ...values }), id);

export const isSignedIn = (row: ConnectorRow) => !!(JSON.parse(row.oauth) as Saved).tokens;

export function oauthProvider(id: string, onRedirect: (url: URL) => void = () => {}): OAuthClientProvider {
  return {
    get redirectUrl() { return load(id).redirect ?? 'http://localhost/'; },
    get clientMetadata() {
      return {
        client_name: 'Aissistent', redirect_uris: [load(id).redirect ?? 'http://localhost/'],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
      };
    },
    state: () => load(id).state ?? '',
    clientInformation: () => load(id).client,
    saveClientInformation: (client) => { change(id, { client }); },
    tokens: () => load(id).tokens,
    saveTokens: (tokens) => { change(id, { tokens }); },
    redirectToAuthorization: onRedirect,
    saveCodeVerifier: (verifier) => { change(id, { verifier }); },
    codeVerifier: () => load(id).verifier ?? '',
    saveDiscoveryState: (discovery) => { change(id, { discovery }); },
    discoveryState: () => load(id).discovery,
    invalidateCredentials(scope) {
      const all = scope === 'all';
      change(id, {
        ...(all || scope === 'client' ? { client: undefined } : {}), ...(all || scope === 'tokens' ? { tokens: undefined } : {}),
        ...(all || scope === 'verifier' ? { verifier: undefined } : {}), ...(all || scope === 'discovery' ? { discovery: undefined } : {}),
      });
    },
  };
}

/** Starts signing in and returns the address where the user gives permission. */
export async function startSignIn(row: ConnectorRow, origin: string) {
  const redirect = `${origin}/api/v1/connectors/callback`;
  const saved = load(row.id);
  // A client that registered itself is tied to the address it registered with.
  const registeredElsewhere = saved.redirect && saved.redirect !== redirect && saved.client && 'redirect_uris' in saved.client;
  change(row.id, {
    redirect, state: randomBytes(24).toString('hex'), startedAt: Date.now(), tokens: undefined, discovery: undefined,
    ...(registeredElsewhere ? { client: undefined } : {}),
  });
  let address: URL | undefined;
  await auth(oauthProvider(row.id, (url) => { address = url; }), { serverUrl: row.url, fetchFn: outward() });
  if (!address) throw new Error('The service did not give an address to sign in.');
  if (!/^https?:$/.test(address.protocol)) throw new Error('The service gave an address that cannot be opened.');
  // Google only gives a lasting sign-in to those who ask for it this way; otherwise it ends after an hour.
  if (address.hostname === 'accounts.google.com') { address.searchParams.set('access_type', 'offline'); address.searchParams.set('prompt', 'consent'); }
  return address.href;
}

/** Completes signing in with what the service added to the callback address. Returns the connector. */
export async function finishSignIn(query: Record<string, string | undefined>) {
  const row = all<ConnectorRow>('SELECT * FROM connectors').find((r) => {
    const { state, startedAt = 0 } = JSON.parse(r.oauth) as Saved;
    return state && state === query.state && Date.now() - startedAt < 15 * 60_000;
  });
  if (!row) throw new Error('This sign-in is not known or took too long. Start again from Settings.');
  const issuer = load(row.id).discovery?.authorizationServerMetadata?.issuer;
  change(row.id, { state: undefined }); // works once
  if (query.iss && issuer && query.iss !== issuer) throw new Error('The answer came from another service than expected.');
  const refusal = query.error_description || query.error;
  if (!query.code) throw new Error(refusal ? `The service did not give permission: ${refusal}` : 'The service did not give permission.');
  await auth(oauthProvider(row.id), { serverUrl: row.url, authorizationCode: query.code, fetchFn: outward() });
  change(row.id, { verifier: undefined });
  return row;
}
