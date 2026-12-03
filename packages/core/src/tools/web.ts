import { isIP } from 'node:net';
import { untrusted, type Tool } from './types.js';
import { isText, need } from './util.js';

const TIMEOUT_MS = 15_000;
const PAGE_CHARS = 8_000;

// Blocks localhost and private networks so a web page can't steer Kairo at the user's own machine.
// shortcut: checks the hostname only, not DNS rebinding; resolve + recheck before any hosted mode.
export function isPublicHttpUrl(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '0.0.0.0') return false;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number);
    return !(a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127));
  }
  if (isIP(h) === 6) return !(h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:'));
  return true;
}

export function htmlToText(html: string) {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

const UA = { 'user-agent': 'Mozilla/5.0 (Kairo desktop assistant)' };

// shortcut: DuckDuckGo HTML only; add Tavily once the keystore holds a Tavily key.
export const webSearchTool: Tool = {
  name: 'web_search',
  description: 'Search the web for current information. Returns titles, links and snippets.',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  label: (a) => `Searching “${String(a.query).slice(0, 60)}”`,
  async run(args, ctx) {
    need(isText(args.query), 'query is required');
    const res = await ctx.fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(args.query)}`, {
      headers: UA,
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(ctx.signal ? [ctx.signal] : [])]),
    });
    need(res.ok, `search failed (${res.status})`);
    const html = await res.text();
    const results: string[] = [];
    const re = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    for (let m; (m = re.exec(html)) && results.length < 6; ) {
      const href = m[1].includes('uddg=') ? decodeURIComponent(m[1].split('uddg=')[1].split('&')[0]) : m[1];
      results.push(`${results.length + 1}. ${htmlToText(m[2])}\n   ${href}\n   ${htmlToText(m[3])}`);
    }
    need(results.length, 'no results found; try different words');
    return { content: untrusted('web search', results.join('\n')) };
  },
};

export const fetchPageTool: Tool = {
  name: 'fetch_page',
  description: 'Read the text of a public web page. Use after web_search to check details and dates.',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  label: (a) => `Reading ${String(a.url).replace(/^https?:\/\//, '').slice(0, 60)}`,
  async run(args, ctx) {
    need(isText(args.url) && isPublicHttpUrl(args.url), 'url must be a public http(s) address');
    const res = await ctx.fetch(args.url, {
      headers: UA,
      redirect: 'manual', // a redirect could point at a private address; make the model fetch it explicitly
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(ctx.signal ? [ctx.signal] : [])]),
    });
    if (res.status >= 300 && res.status < 400) {
      return { content: `The page redirects to ${res.headers.get('location') ?? 'another address'}. Fetch that URL if it looks right.` };
    }
    need(res.ok, `page answered ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    need(/text|html|json|xml/.test(type), `cannot read ${type || 'this file type'} yet`);
    const text = htmlToText(await res.text()).slice(0, PAGE_CHARS);
    return { content: untrusted(args.url, text || '(page had no readable text)') };
  },
};
