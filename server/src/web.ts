import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Parser } from 'htmlparser2';
import { Agent, buildConnector, fetch } from 'undici';
import { can } from './accounts.ts';
import { config } from './config.ts';
import { isPdf, pdfText } from './documents.ts';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
// Only global unicast (2000::/3) is reachable, minus the ranges that embed an IPv4 address or are reserved.
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(net, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

/** The address is checked at connect time, so a hostname cannot resolve differently after the check. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    const ok = addresses.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return callback(new Error(`${hostname} is not a public address.`), '', 0);
    if (options.all) (callback as unknown as (e: null, a: typeof ok) => void)(null, ok);
    else callback(null, ok[0].address, ok[0].family);
  });
};
const connectTo = buildConnector({ lookup: publicLookup });
const onlyPublic: buildConnector.connector = (options, done) => {
  // An address in numbers is not looked up, so it is checked here. This also counts for where a site sends us on to.
  const host = options.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) return done(new Error(`${host} is not a public address.`), null);
  connectTo(options, done);
};
/** For web pages. */
const publicOnly = new Agent({ connect: onlyPublic, headersTimeout: 15_000, bodyTimeout: 15_000 });
/** Services can need minutes for their work. Whoever asks them decides how long to wait. */
const publicServices = new Agent({ connect: onlyPublic });

/** For addresses that someone filled in, such as a service. Only with the permission for it these can be inside the network of the server. */
export const outward = (local = can('local')): typeof globalThis.fetch => (local ? globalThis.fetch : ((input: string | URL, init?: RequestInit) => fetch(input, { ...init, dispatcher: publicServices } as Parameters<typeof fetch>[1]).catch((e: Error) => { throw e.cause instanceof Error && /not a public address/.test(e.cause.message) ? e.cause : e; })) as unknown as typeof globalThis.fetch);

const MAX_BYTES = 3 * 1024 * 1024;
const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'head']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'br', 'li', 'tr', 'table', 'ul', 'ol', 'pre', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'footer', 'main', 'nav', 'aside', 'dt', 'dd']);

/** Deeper than any real page. Reading takes much longer with each level, and the server does nothing else in the meantime. */
const MAX_DEPTH = 500;
const TOO_DEEP = new Error('This page is nested too deeply.');
export function htmlToText(html: string, baseUrl: string) {
  let depth = 0;
  let out = '';
  let title = '';
  let inTitle = false;
  let skip = 0;
  let href: string | undefined;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (++depth > MAX_DEPTH) throw TOO_DEEP;
      if (name === 'title') inTitle = true;
      if (SKIP.has(name)) skip++;
      if (skip) return;
      if (BLOCK.has(name)) out += '\n';
      if (/^h[1-6]$/.test(name)) out += `${'#'.repeat(Number(name[1]))} `;
      if (name === 'li') out += '- ';
      if (name === 'td' || name === 'th') out += ' | ';
      if (name === 'a' && attrs.href && URL.canParse(attrs.href, baseUrl)) {
        const url = new URL(attrs.href, baseUrl);
        href = url.protocol.startsWith('http') ? url.href : undefined;
      }
    },
    ontext(text) {
      if (inTitle) title += text;
      if (!skip) out += text.replace(/\s+/g, ' ');
    },
    onclosetag(name) {
      depth--;
      if (name === 'title') inTitle = false;
      if (SKIP.has(name)) skip = Math.max(0, skip - 1);
      if (skip) return;
      if (name === 'a' && href) { out += ` (${href})`; href = undefined; }
      if (BLOCK.has(name)) out += '\n';
    },
  });
  const until = Date.now() + 5000;
  try {
    for (let at = 0; at < html.length && Date.now() < until; at += 50_000) parser.write(html.slice(at, at + 50_000));
    parser.end();
  } catch (e) { if (e !== TOO_DEEP) throw e; } // what was read up to there still counts
  const body = out.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return title.trim() ? `Title: ${title.trim()}\n\n${body}` : body;
}

/** Gets a public address. Stops at the given size; "whole" says whether that was everything. */
async function download(address: string, signal: AbortSignal, max: (type: string) => number) {
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https addresses can be opened.');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicAddress(host)) throw new Error(`${host} is not a public address.`);
    const response = await fetch(url, {
      dispatcher: publicOnly, redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; Aissistent/0.1)', accept: 'text/html,text/*,application/json,*/*;q=0.5' },
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    const type = response.headers.get('content-type') ?? '';
    const limit = max(type);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk as Uint8Array);
      size += (chunk as Uint8Array).length;
      if (size > limit) break;
    }
    return { url, type, status: response.status, content: Buffer.concat(chunks), whole: size <= limit };
  }
  throw new Error('This address redirects too many times.');
}

const READABLE = /text\/|json|xml|javascript/;
export async function fetchPage(address: string, signal: AbortSignal) {
  const { url, type, status, content, whole } = await download(address, signal, (t) => {
    if (/pdf|octet-stream/.test(t)) return config.maxUploadBytes;
    if (t && !READABLE.test(t)) throw new Error(`This address returned ${t}, which cannot be read as text. Use download_file to work with it.`);
    return MAX_BYTES;
  });
  const top = `URL: ${url.href}\nStatus: ${status}\n\n`;
  if (isPdf(content)) {
    if (!whole) throw new Error('This PDF is too large to read.');
    return top + await pdfText(content, signal);
  }
  if (content.subarray(0, 8000).includes(0)) throw new Error('This address returned a file that cannot be read as text. Use download_file to work with it.');
  const raw = new TextDecoder(/charset=["']?([\w-]+)/i.exec(type)?.[1].toLowerCase() === 'iso-8859-1' ? 'windows-1252' : 'utf-8').decode(content);
  return top + (/html/.test(type) || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw, url.href) : raw) + (whole ? '' : '\n[The page is longer than this, but the rest was not loaded]');
}

/** Gets a file from a public address, with a name for it. */
export async function fetchFile(address: string, signal: AbortSignal) {
  const { url, type, status, content, whole } = await download(address, signal, () => config.maxUploadBytes);
  if (status >= 400) throw new Error(`The site answered with status ${status}.`);
  if (!whole) throw new Error(`That file is larger than ${config.maxUploadBytes / 1024 / 1024} MB.`);
  const last = url.pathname.split('/').at(-1) || url.hostname;
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* keep it as it is */ }
  if (isPdf(content) && !/\.pdf$/i.test(name)) name += '.pdf';
  return { name, type, content };
}

type SearchResult = { title: string; url: string; content?: string; publishedDate?: string };

export async function searchWeb(query: string, signal: AbortSignal) {
  const url = new URL('/search', config.searxngUrl);
  url.search = new URLSearchParams({ q: query, format: 'json' }).toString();
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  if (!response.ok) throw new Error(`The search service answered with status ${response.status}.`);
  const { results = [], unresponsive_engines = [] } = await response.json() as { results?: SearchResult[]; unresponsive_engines?: string[][] };
  if (!results.length) {
    const down = unresponsive_engines.map((e) => e.join(': ')).join(', ');
    if (down) throw new Error(`The search did not work, because these search engines did not answer: ${down}. If you answer without it, say first that you could not look this up.`);
    return 'No results.';
  }
  return results.slice(0, 10).map((r) =>
    `${r.title}\n${r.url}${r.publishedDate ? `\nPublished: ${r.publishedDate}` : ''}\n${r.content ?? ''}`).join('\n\n');
}
