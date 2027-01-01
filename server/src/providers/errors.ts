/**
 * Sorts what can go wrong with a model provider, because each kind needs something else:
 * "temporary" is tried again, "overflow" needs a shorter conversation, "files" needs one without images
 * or documents, and "permanent" needs the user.
 */
export type Failure = { kind: 'temporary' | 'overflow' | 'files' | 'permanent'; message: string; retryAfter?: number };

export class ProviderError extends Error {
  status?: number;
  constructor(message: string, status?: number) { super(message); this.status = status; }
}

const OVERFLOW = /context.{0,20}(length|window|size|limit)|prompt is too long|too many (input )?tokens|maximum.{0,30}tokens|input.{0,20}too long|exceed.{0,40}context|request_too_large/i;
const OUTPUT_LIMIT = /max_(output_|completion_)?tokens/i;
const FILES = /image|vision|multimodal|modalit|\bpdf\b|document|file (input|data)/i;
const NO_MONEY = /insufficient_quota|insufficient.{0,10}credit|credit balance|billing|exceeded your current quota/i;
const NETWORK = /connection|terminated|socket|network|fetch failed|timed? ?out|ECONN|EPIPE|ENOTFOUND|EAI_AGAIN|closed before|overloaded|rate.?limit|server_error|api_error|internal server|temporar|unavailable|try again|premature|aborted/i;

export function classify(error: unknown, provider: string, hasFiles: boolean): Failure {
  const e = error as { status?: number; type?: string; code?: unknown; message?: string; headers?: Headers; cause?: { message?: string; code?: string } };
  const status = typeof e.status === 'number' ? e.status : undefined;
  const detail = e.message ?? String(error);
  const all = [detail, e.type, e.code, e.cause?.message, e.cause?.code].filter(Boolean).join(' ');
  if (NO_MONEY.test(all) || status === 402) return { kind: 'permanent', message: `Your credit at ${provider} is used up. Add credit there, or choose another model.` };
  if (status === undefined || [400, 413, 422].includes(status)) {
    if (OVERFLOW.test(all) && !OUTPUT_LIMIT.test(all)) return { kind: 'overflow', message: 'This is more than the model can read at once. Send less at a time, or choose a model that can read more.' };
  }
  if (hasFiles && status && [400, 404, 413, 415, 422].includes(status) && (status === 413 || FILES.test(all))) return { kind: 'files', message: `The model could not read an attached file: ${detail}` };
  if (status === 413) return { kind: 'overflow', message: 'This is more than the model can read at once.' };
  if (status === 401 || status === 403) return { kind: 'permanent', message: `${provider} refused the request. Check the API key in the .env file on your server. (${detail})` };
  if (status === 404) return { kind: 'permanent', message: `${provider} does not know this model, or your key may not use it. Choose another model. (${detail})` };
  if (status ? status === 408 || status === 409 || status === 425 || status === 429 || status >= 500 : NETWORK.test(all)) {
    const header = e.headers?.get?.('retry-after');
    const seconds = header ? Number(header) || (Date.parse(header) - Date.now()) / 1000 : 0;
    return {
      kind: 'temporary', ...(seconds > 0 ? { retryAfter: seconds * 1000 } : {}),
      message: status === 429 ? `${provider} is getting too many requests.` : status ? `${provider} has a problem at the moment.` : `The connection to ${provider} was lost.`,
    };
  }
  return { kind: 'permanent', message: detail };
}
