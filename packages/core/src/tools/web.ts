import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { Agent } from 'undici';
import { untrusted, type Tool, type ToolContext } from './types.js';
import { fileText, kindOfType, MAX_ATTACH_BYTES } from '../attachments.js';
import { isText, need, textList } from './util.js';

const TIMEOUT_MS = 15_000;
const PAGE_CHARS = 8_000;
// Research does not wait on a slow site: past this, that page's search summary is used instead.
const RESEARCH_PAGE_MS = 5_000;
const MAX_HOPS = 3;

// IPv4 ranges a web page must never reach: loopback, private, link-local, CGNAT, multicast, reserved.
function isPrivateV4(ip: string) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

// Takes a bare IP literal (brackets already removed). Unknown forms count as private.
function isPrivateIp(ip: string) {
  const v = ip.toLowerCase();
  if (isIP(v) === 4) return isPrivateV4(v);
  if (isIP(v) !== 6) return true;
  const mapped = v.match(/^::ffff:(.+)$/);
  if (mapped) {
    const rest = mapped[1];
    if (isIP(rest) === 4) return isPrivateV4(rest);
    const [hi, lo] = rest.split(':').map((g) => parseInt(g, 16));
    return isPrivateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  // Unspecified, loopback, deprecated IPv4-compatible (::a.b.c.d), unique-local, link-local, multicast.
  return v.startsWith('::') || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
}

const hostOf = (u: URL) =>
  u.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();

// Blocks localhost and private networks so a web page can't steer Kairo at the user's own machine.
// Checks the text of the address only; assertPublicUrl also resolves DNS for names.
export function isPublicHttpUrl(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = hostOf(u);
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '0.0.0.0')
    return false;
  if (isIP(h)) return !isPrivateIp(h);
  return true;
}

// Full check before any request: the address text, then every address the name resolves to.
// The DNS answer could change between this check and the connect (rebinding), so the connection itself
// also goes through publicDispatcher, which checks the address it is about to connect to.
export async function assertPublicUrl(raw: string) {
  need(isPublicHttpUrl(raw), 'address must be a public http or https link');
  const host = hostOf(new URL(raw));
  if (isIP(host)) return;
  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new Error(`could not find the address of ${host}`);
  }
  need(
    addrs.length && addrs.every((a) => !isPrivateIp(a.address)),
    'that address points to a private network, not a public site',
  );
}

// Connections for public fetches: the address is checked again at connect time, so a name that
// resolved to a public address for assertPublicUrl cannot then connect to a private one.
export function checkedLookup(resolve: typeof dnsLookup = dnsLookup) {
  return (host: string, options: any, done: (...a: any[]) => void) =>
    resolve(host, { ...options, all: true }, (err, found) => {
      if (err) return done(err);
      const list = found as unknown as LookupAddress[];
      if (!list.length || list.some((a) => isPrivateIp(a.address)))
        return done(new Error(`${host} points to a private network, not a public site`));
      return options?.all ? done(null, list) : done(null, list[0].address, list[0].family);
    });
}
export const publicDispatcher = (resolve?: typeof dnsLookup) =>
  new Agent({ connect: { lookup: checkedLookup(resolve) as any } });
let sharedDispatcher: Agent | undefined;

// GET that follows up to 3 redirects by hand; every hop is checked, so a redirect cannot reach a private address.
export async function fetchPublic(
  ctx: { fetch: typeof fetch; signal?: AbortSignal },
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  let current = url;
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(current);
    const res = await ctx.fetch(current, {
      headers,
      redirect: 'manual',
      // undici option (Node's fetch is undici): connect only to the public address that was checked
      dispatcher: (sharedDispatcher ??= publicDispatcher()),
      signal: AbortSignal.any([
        AbortSignal.timeout(TIMEOUT_MS),
        ...(ctx.signal ? [ctx.signal] : []),
      ]),
    } as RequestInit);
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      need(hop < MAX_HOPS, 'the link redirected too many times');
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
// Reads at most 2 MB of a response; past the cap the stream is cancelled and the text is marked truncated.
export async function readBytesCapped(res: Response, max = MAX_BODY_BYTES): Promise<{ data: Buffer; truncated: boolean }> {
  if (!res.body) return { data: Buffer.alloc(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > max) {
      chunks.push(value.subarray(0, max - total));
      await reader.cancel();
      return { data: Buffer.concat(chunks), truncated: true };
    }
    total += value.byteLength;
    chunks.push(value);
  }
  return { data: Buffer.concat(chunks), truncated: false };
}

export async function readBodyCapped(res: Response): Promise<{ text: string; truncated: boolean }> {
  const { data, truncated } = await readBytesCapped(res);
  return { text: new TextDecoder().decode(data), truncated };
}

const DOC_CHARS = 30_000;
// A linked PDF or Office file: read with the same readers as attachments. Null when it is a web page.
// Images are not read: only pictures the user attached go to a vision model.
async function readLinkedFile(res: Response, url: string): Promise<string | null> {
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  // Office types contain "xml" (openxmlformats), so they are let through here.
  if (/text\/|json/.test(type) || (type.includes('xml') && !type.includes('openxmlformats'))) return null;
  const kind = kindOfType(type, url);
  if (!['pdf', 'docx', 'xlsx', 'pptx'].includes(kind)) return null;
  const { data, truncated } = await readBytesCapped(res, MAX_ATTACH_BYTES);
  need(!truncated, 'that file is over 20 MB');
  const text = await fileText(data, kind, new URL(url).pathname);
  need(text, kind === 'pdf' ? 'that PDF has no text (it may be scanned pages)' : `could not read that ${kind} file`);
  return text!.length > DOC_CHARS ? `${text!.slice(0, DOC_CHARS)}\n[cut short after ${DOC_CHARS} characters]` : text;
}

// Drops script/style/... blocks in one pass; an unclosed block drops the rest (a regex here is quadratic on unclosed tags).
function stripBlocks(html: string) {
  const lower = html.toLowerCase();
  const open = /<(script|style|noscript|svg|head)\b/g;
  let out = '';
  let from = 0;
  for (let m; (m = open.exec(lower)); ) {
    out += html.slice(from, m.index) + ' ';
    const close = lower.indexOf(`</${m[1]}`, open.lastIndex);
    if (close < 0) return out;
    const end = lower.indexOf('>', close);
    from = end < 0 ? html.length : end + 1;
    open.lastIndex = from;
  }
  return out + html.slice(from);
}

export function htmlToText(html: string) {
  return stripBlocks(html)
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

const UA = { 'user-agent': 'Mozilla/5.0 (Kairo desktop assistant)' };
const WIKI_UA = { 'user-agent': 'Kairo/1.0 (student study assistant)' }; // Wikimedia asks for an identifying UA
// Search engines answer script-like clients with empty pages, so they get a normal desktop browser identity.
const SEARCH_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  accept: 'text/html',
};
const FORM_HEADERS = { ...SEARCH_HEADERS, 'content-type': 'application/x-www-form-urlencoded' };
const sig = (ctx: ToolContext) =>
  AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(ctx.signal ? [ctx.signal] : [])]);

// Small in-memory TTL + LRU cache with in-flight sharing: identical concurrent requests run once, and
// failures are never cached. The first caller's abort signal governs a shared request.
const CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 100;
const cache = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();
export const clearWebCache = () => (cache.clear(), inflight.clear(), researchCache.clear());
// Entries belong to the fetch function that made them, so a different network layer never sees them.
const fetchIds = new WeakMap<object, number>();
let fetchCount = 0;
const scope = (ctx: ToolContext, key: string) => {
  if (!fetchIds.has(ctx.fetch)) fetchIds.set(ctx.fetch, ++fetchCount);
  return `${fetchIds.get(ctx.fetch)}|${key}`;
};
async function cached<T>(
  key: string,
  load: () => Promise<T>,
  keep: (v: T) => boolean = () => true,
): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    cache.delete(key); // re-insert: Map order is the LRU order
    cache.set(key, hit);
    return hit.value as T;
  }
  cache.delete(key);
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = load()
    .then((value) => {
      if (keep(value)) {
        cache.set(key, { at: Date.now(), value });
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      }
      return value;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
const normQuery = (q: string) => q.trim().toLowerCase().replace(/\s+/g, ' ');
const normUrl = (u: string) => {
  const x = new URL(u);
  x.hash = '';
  return x.toString();
};

type Hit = { title: string; href: string; snippet: string };

// Search links are wrapped: DuckDuckGo uses uddg=<url>, Bing uses /ck/a?...&u=a1<base64url>.
function realUrl(href: string): string {
  const raw = href.replace(/&amp;/g, '&');
  const dd = raw.match(/[?&]uddg=([^&]+)/);
  if (dd) {
    try {
      return decodeURIComponent(dd[1]);
    } catch {
      return raw;
    }
  }
  const bing = raw.match(/bing\.com\/ck\/[^?]*\?.*?[?&]u=a1([^&]+)/);
  if (bing) {
    const decoded = Buffer.from(bing[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
      'utf8',
    );
    if (/^https?:\/\//.test(decoded)) return decoded;
  }
  return raw;
}

function ddgHtml(html: string): Hit[] {
  const out: Hit[] = [];
  const re =
    /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  for (let m; (m = re.exec(html));)
    out.push({ title: htmlToText(m[2]), href: realUrl(m[1]), snippet: htmlToText(m[3]) });
  return out;
}

function ddgLite(html: string): Hit[] {
  const out: Hit[] = [];
  const re =
    /<a\s[^>]*href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>[\s\S]*?class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g;
  for (let m; (m = re.exec(html));)
    out.push({ title: htmlToText(m[2]), href: realUrl(m[1]), snippet: htmlToText(m[3]) });
  return out;
}

function bingHtml(html: string): Hit[] {
  const out: Hit[] = [];
  for (const block of html.split(/<li[^>]*class="[^"]*\bb_algo\b/).slice(1)) {
    const a = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const p = block.match(/class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: htmlToText(a[2]), href: realUrl(a[1]), snippet: htmlToText(p?.[1] ?? '') });
  }
  return out;
}

const ENGINES: {
  name: string;
  request: (q: string) => [string, RequestInit];
  parse: (html: string) => Hit[];
}[] = [
  {
    name: 'DuckDuckGo',
    request: (q) => [
      'https://html.duckduckgo.com/html/',
      { method: 'POST', headers: FORM_HEADERS, body: new URLSearchParams({ q }).toString() },
    ],
    parse: ddgHtml,
  },
  {
    name: 'DuckDuckGo Lite',
    request: (q) => [
      'https://lite.duckduckgo.com/lite/',
      { method: 'POST', headers: FORM_HEADERS, body: new URLSearchParams({ q }).toString() },
    ],
    parse: ddgLite,
  },
  {
    name: 'Bing',
    request: (q) => [
      `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`,
      { headers: SEARCH_HEADERS },
    ],
    parse: bingHtml,
  },
];

// Tries each engine in turn. A 2xx page with zero parsed results counts as a failure and moves on.
// Throws only when every engine failed outright; all-empty means "no results".
const webSearch = (ctx: ToolContext, query: string, max = 6) =>
  cached(
    scope(ctx, `search:${max}:${normQuery(query)}`),
    () => searchEngines(ctx, query, max),
    (h) => h.length > 0,
  );
async function searchEngines(ctx: ToolContext, query: string, max: number): Promise<Hit[]> {
  let threw = 0;
  for (const engine of ENGINES) {
    try {
      const [url, init] = engine.request(query);
      const res = await ctx.fetch(url, { ...init, signal: sig(ctx) });
      if (!res.ok) throw new Error(`answered ${res.status}`);
      const hits = engine.parse(await res.text());
      if (hits.length) return hits.slice(0, max);
    } catch {
      threw++;
    }
  }
  if (threw === ENGINES.length)
    throw new Error(
      'web search is unavailable right now (every search engine failed); retry later',
    );
  return [];
}

// shortcut: no search API key yet; add Tavily once the keystore holds a Tavily key.
export const webSearchTool: Tool = {
  name: 'web_search',
  description: 'Search the web for current information. Returns titles, links and snippets.',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  label: (a) => `Searching “${String(a.query).slice(0, 60)}”`,
  async run(args, ctx) {
    need(isText(args.query), 'query is required');
    const results = await webSearch(ctx, args.query);
    need(results.length, 'no results found; try different words');
    return {
      content: untrusted(
        'web search',
        results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.href}\n   ${r.snippet}`).join('\n'),
      ),
    };
  },
};

const WIKI_API = 'https://en.wikipedia.org/w/api.php';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const BAD_IMAGE =
  /icon|logo|flag|map|symbol|commons-|wiki|edit|padlock|question|stub|disambig|signpost|wikidata|\.svg/i;
const PORTRAIT = /portrait|headshot|\bdr\.|\bmrs?\.|\bms\.|professor|laureate/i;
const STOP = new Set([
  'what',
  'which',
  'with',
  'from',
  'that',
  'this',
  'are',
  'how',
  'does',
  'between',
  'their',
  'about',
  'into',
  'over',
  'when',
  'where',
  'there',
  'than',
  'they',
  'have',
  'were',
  'been',
  'also',
]);
const CACHE_MS = 30 * 60_000;
const researchCache = new Map<string, { at: number; content: string }>();

const getJson = (ctx: ToolContext, url: string) =>
  cached(scope(ctx, `json:${url}`), () => fetchJson(ctx, url));
const fetchJson = async (ctx: ToolContext, url: string) => {
  let res = await ctx.fetch(url, { headers: WIKI_UA, signal: sig(ctx) });
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 1500)); // one polite retry after Wikimedia's rate limit
    res = await ctx.fetch(url, { headers: WIKI_UA, signal: sig(ctx) });
  }
  need(res.ok, `server answered ${res.status}`);
  return res.json() as Promise<any>;
};
const plain = (s: string | undefined) =>
  htmlToText(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
// ASCII words of 4+ letters; text with none (e.g. "DNA", "AI", "光合成") falls back to every letter run.
const terms = (text: string) => {
  const lower = text.toLowerCase();
  const ascii = lower.match(/[a-z]{4,}/g) ?? [];
  const words = ascii.length ? ascii : (lower.match(/\p{L}+/gu) ?? []);
  return [...new Set(words)].filter((w) => !STOP.has(w));
};
// Short Latin terms ("ai", "dna") must match whole words, or "again" and "said" would count. Scripts without spaces (CJK) match as substrings.
const mentions = (text: string, w: string) =>
  w.length >= 4 || !/^[a-z0-9]+$/.test(w) ? text.toLowerCase().includes(w) : norm(text).includes(` ${w} `);
// Lowercased words only, so a phrase can be matched as whole words.
const norm = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
// Best-matching paragraphs for the question terms, kept in page order.
function excerpts(text: string, words: string[], max: number, each = 600) {
  const paras = text
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 40);
  return paras
    .map((p, i) => ({ p, i, s: words.filter((w) => mentions(p, w)).length }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.p.slice(0, each));
}

async function wikipedia(ctx: ToolContext, topic: string) {
  const search = await getJson(
    ctx,
    `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(topic)}&srlimit=2&format=json`,
  );
  // The exact topic first: search ranks "Artificial photosynthesis" above "Photosynthesis" otherwise.
  const titles = [
    ...new Set([topic, ...(search.query?.search ?? []).map((s: any) => String(s.title))]),
  ].slice(0, 3);
  // Full-text extracts only allow one title per request, so each article is its own call.
  // At most 3 requests in parallel; a 429 gets one polite retry in getJson.
  const found: any[] = await Promise.all(
    titles.map(async (t) => {
      const data = await getJson(
        ctx,
        `${WIKI_API}?action=query&prop=extracts|pageimages|images|info&explaintext=1&redirects=1&piprop=name&imlimit=30&inprop=url&format=json&titles=${encodeURIComponent(t)}`,
      );
      return Object.values(data.query?.pages ?? {}).find(
        (x: any) => x.extract && x.missing === undefined,
      );
    }),
  );
  return found
    .flatMap((p) => {
      if (!p) return [];
      return [
        {
          title: p.title as string,
          url: (p.fullurl ??
            `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`) as string,
          date: '',
          text: String(p.extract),
          lead:
            String(p.extract)
              .split('\n')
              .find((l: string) => l.trim().length > 40)
              ?.trim() ?? '',
          pageImage: p.pageimage ? `File:${String(p.pageimage).replace(/_/g, ' ')}` : '',
          images: (p.images ?? [])
            .map((i: any) => String(i.title))
            .filter((n: string) => /\.(jpe?g|png|gif)$/i.test(n) && !BAD_IMAGE.test(n)),
        },
      ];
    })
    .slice(0, 2);
}

type ImageRow = { url: string; caption: string; credit: string; page: string };
// Words about the kind of shot, not its subject: matching on them put a kitchen fridge on a "dilution refrigerator interior" slide.
const FILLER = new Set(['the', 'and', 'for', 'with', 'from', 'photo', 'image', 'picture', 'showing', 'view', 'interior', 'exterior', 'inside', 'diagram', 'illustration', 'closeup', 'background', 'concept']);
// One licensed photo of a subject, from Commons' own search, so a file gets pictures without a research
// round. It must be about what was asked, and `taken` keeps one file from using a picture twice. Undefined when nothing suitable turns up quickly: the file is made without it.
async function searchImage(
  ctx: Pick<ToolContext, 'fetch' | 'signal'>,
  query: string,
  taken: Set<string>,
  photoOnly: boolean,
): Promise<{ url: string; credit: string } | undefined> {
  try {
    const signal = AbortSignal.any([AbortSignal.timeout(4_000), ...(ctx.signal ? [ctx.signal] : [])]);
    const res = await ctx.fetch(
      `${COMMONS_API}?action=query&generator=search&gsrnamespace=6&gsrlimit=20&gsrsearch=${encodeURIComponent(`${query} filetype:bitmap`)}&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1280&format=json`,
      { headers: WIKI_UA, signal },
    );
    if (!res.ok) return undefined;
    const data = (await res.json()) as any;
    const pages: any[] = Object.values(data.query?.pages ?? {});
    const words = (query.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !FILLER.has(w)).map((w) => w.replace(/s$/, ''));
    const about = (page: any) => {
      const meta = page.imageinfo?.[0]?.extmetadata ?? {};
      const text = `${page.title} ${plain(meta.ObjectName?.value)} ${plain(meta.ImageDescription?.value)} ${plain(meta.Categories?.value)}`.toLowerCase();
      return words.filter((w) => text.includes(w)).length;
    };
    const photo = (page: any) => Number(/\.jpe?g$/i.test(page.title ?? ''));
    // The closest match first; one that shares too little with the subject is not used at all.
    for (const page of pages.sort((a, b) => photo(b) - photo(a) || about(b) - about(a) || a.index - b.index)) {
      // no AI-made pictures, and nothing gory on a slide
      if (/dall-?e|midjourney|stable.?diffusion|ai[- ]generated|autopsy|cadaver|dissection|surgery|wound|corpse/i.test(`${page.title} ${plain(page.imageinfo?.[0]?.extmetadata?.Categories?.value)}`)) continue;
      if (photoOnly && !photo(page)) continue; // a cover is a photograph, never a diagram
      if (about(page) < Math.min(2, words.length)) continue; // one shared word is how wrong pictures get in
      const info = page.imageinfo?.[0];
      const url: string = info?.thumburl ?? '';
      const license = plain(info?.extmetadata?.LicenseShortName?.value);
      if (!/\.(jpe?g|png)$/i.test(url.split('?')[0]) || !license || BAD_IMAGE.test(page.title) || taken.has(url)) continue;
      taken.add(url);
      const artist = plain(info.extmetadata.Artist?.value).slice(0, 60) || 'unknown author';
      return { url, credit: `${artist}, ${license}` };
    }
  } catch {
    // a picture is never worth failing the file for
  }
  return undefined;
}

export async function findImage(
  ctx: Pick<ToolContext, 'fetch' | 'signal'>,
  query: string,
  taken: Set<string> = new Set(),
  photoOnly = false,
): Promise<{ url: string; credit: string } | undefined> {
  const found = await searchImage(ctx, query, taken, photoOnly);
  // A very specific phrase often matches nothing: its first or last two words still name the thing.
  const words = query.trim().split(/\s+/).filter((w) => !FILLER.has(w.toLowerCase()));
  if (found || words.length <= 2) return found;
  return (await searchImage(ctx, words.slice(-2).join(' '), taken, photoOnly)) ?? searchImage(ctx, words.slice(0, 2).join(' '), taken, photoOnly);
}

// Only Commons files with a license survive. The article's lead image always stays; any other file must contain
// a topic phrase (e.g. "water cycle"), or `need` topic words, and must not be a portrait.
async function commonsImages(
  ctx: ToolContext,
  titles: string[],
  leadTitles: Set<string>,
  words: string[],
  phrases: string[],
  minWords: number,
  want: number,
): Promise<ImageRow[]> {
  if (!titles.length || want <= 0) return [];
  const batch = titles.slice(0, 12);
  const data = await getJson(
    ctx,
    `${COMMONS_API}?action=query&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1280&format=json&titles=${encodeURIComponent(batch.join('|'))}`,
  );
  const pages: any[] = Object.values(data.query?.pages ?? {});
  const rows: (ImageRow & { lead: boolean; score: number })[] = [];
  for (const title of batch) {
    const ii = pages.find((p) => p.title === title)?.imageinfo?.[0];
    const url: string = ii?.thumburl ?? '';
    const meta = ii?.extmetadata ?? {};
    const license = plain(meta.LicenseShortName?.value);
    if (!/\.(jpe?g|png|gif)$/i.test(url.split('?')[0]) || !license) continue;
    const description = plain(meta.ImageDescription?.value);
    const lead = leadTitles.has(title);
    const about = `${title.replace(/^File:/, '')} ${description}`;
    const aboutWords = terms(about);
    const score = words.filter((w) => aboutWords.includes(w)).length;
    const named = phrases.some((p) => norm(about).includes(norm(p)));
    if (!lead && ((!named && score < minWords) || PORTRAIT.test(about))) continue;
    const caption =
      description.slice(0, 120) ||
      title
        .replace(/^File:/, '')
        .replace(/\.[a-z]+$/i, '')
        .replace(/_/g, ' ');
    const artist = plain(meta.Artist?.value).slice(0, 60) || 'unknown author';
    rows.push({
      url,
      caption,
      credit: `${artist}, ${license}`,
      page: ii.descriptionurl ?? '',
      lead,
      score,
    });
  }
  rows.sort((a, b) => Number(b.lead) - Number(a.lead) || b.score - a.score);
  return rows
    .slice(0, want)
    .map(({ url, caption, credit, page }) => ({ url, caption, credit, page }));
}

// One call gathers Wikipedia, Commons images and web pages; each part degrades on its own.
export const researchTool: Tool = {
  name: 'research',
  description:
    'Research a topic in ONE call: Wikipedia articles, licensed Wikimedia images and top web pages, with numbered sources. Use before writing slides, documents or answers on a topic. Pass the sub-questions you need answered.',
  parameters: {
    type: 'object',
    properties: {
      topic: { type: 'string' },
      questions: { type: 'array', items: { type: 'string' }, maxItems: 5 },
      images: { type: 'integer', minimum: 0, maximum: 6 },
    },
    required: ['topic'],
  },
  label: (a) => `Researching “${String(a.topic).slice(0, 60)}”`,
  async run(args, ctx) {
    need(isText(args.topic), 'topic is required');
    const topic = args.topic.trim();
    const questions = textList(args.questions).slice(0, 5);
    const want = Math.min(6, Math.max(0, Math.floor(Number(args.images ?? 3)) || 0));
    const key = JSON.stringify([topic.toLowerCase(), questions, want]);
    const hit = researchCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return { content: hit.content };

    const notes: string[] = [];
    const facts: string[] = [];
    const seenFacts = new Set<string>();
    let size = 0;
    let cite = 0; // number of the source the next fact belongs to
    const addFact = (text: string) => {
      if (seenFacts.has(text)) return true; // two questions can hit the same passage
      const line = `- [${cite}] ${text}`;
      if (size + line.length > 6000) return false;
      seenFacts.add(text);
      facts.push(line);
      size += line.length;
      return true;
    };
    const sources: { title: string; url: string; date: string }[] = [];
    const addSource = (s: { title: string; url: string; date: string }) => {
      const at = sources.findIndex((x) => x.url === s.url);
      if (at < 0) sources.push(s);
      cite = (at >= 0 ? at : sources.length - 1) + 1;
    };
    const words = terms(topic + ' ' + questions.join(' '));

    const [wiki, webRes] = await Promise.all([
      wikipedia(ctx, topic).then(
        (articles) => ({ articles }),
        (e: Error) => ({ error: e.message }),
      ),
      Promise.allSettled(
        ['', ...questions].map((q) => webSearch(ctx, q ? `${topic} ${q}` : topic, 3)),
      ),
    ]);

    // Wikipedia: lead paragraph, then the paragraphs that match each question.
    const articles = 'articles' in wiki ? wiki.articles : [];
    if ('error' in wiki) notes.push(`Wikipedia unavailable (${wiki.error}); web results only.`);
    else if (!articles.length) notes.push('No Wikipedia article matched the topic.');
    for (const a of articles) {
      addSource({ title: a.title, url: a.url, date: '' });
      addFact(a.lead || a.text.slice(0, 500));
      for (const e of excerpts(a.text.replace(a.lead, ''), words, 3)) addFact(e);
    }

    // Images: the article lead images first, then article images; only licensed Commons files that match the topic survive.
    const leadTitles = new Set(articles.map((a) => a.pageImage).filter(Boolean));
    const imageTitles = [...new Set([...leadTitles, ...articles.flatMap((a) => a.images)])];
    const topicWords = terms([topic, ...articles.map((a) => a.title)].join(' '));
    // A multi-word topic needs two of its words (or the whole phrase) so "Rock cycle" never passes for "Water cycle".
    const minWords = terms(topic).length >= 2 ? 2 : 1;
    // Started now so the Commons lookup overlaps the page downloads below.
    const imagesDone = commonsImages(
      ctx,
      imageTitles,
      leadTitles,
      topicWords,
      [topic, ...articles.map((a) => a.title)],
      minWords,
      want,
    ).catch((e: Error) => {
      notes.push(`Images unavailable (${e.message}).`);
      return [] as ImageRow[];
    });

    // Web: top results for the topic and each question, first 3 unique pages, skipping Wikipedia when it is already used.
    const lists = webRes.map((r) => (r.status === 'fulfilled' ? r.value : []));
    if (webRes.some((r) => r.status === 'rejected')) notes.push('Some web searches failed.');
    if (!lists.some((l) => l.length))
      notes.push('Web search returned no results (it may be rate-limited; retry later).');
    const seen = new Set<string>();
    const picks: Hit[] = [];
    for (let rank = 0; rank < 3 && picks.length < 3; rank++)
      for (const list of lists)
        if (
          list[rank] &&
          !seen.has(list[rank].href) &&
          isPublicHttpUrl(list[rank].href) &&
          !(articles.length && /wikipedia\.org/.test(list[rank].href)) &&
          picks.length < 3
        ) {
          seen.add(list[rank].href);
          picks.push(list[rank]);
        }
    const pages = await Promise.all(
      picks.map(async (p) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const late = new Promise<string>((done) => (timer = setTimeout(done, RESEARCH_PAGE_MS, '')));
          return (await Promise.race([readPage(ctx, p.href), late])).slice(0, PAGE_CHARS);
        } catch {
          return '';
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    let snippetUsed = false;
    picks.forEach((p, i) => {
      const body = pages[i];
      // A snippet is used only when it names the topic, so an unrelated page never becomes a source.
      const bits = body
        ? excerpts(body, words, 2, 500)
        : [p.snippet].filter((s) => s && words.some((w) => mentions(s, w)));
      if (!bits.length) return;
      if (!body) snippetUsed = true;
      addSource({ title: p.title, url: p.href, date: '' });
      for (const b of bits) addFact(b);
    });
    // A degraded result is not cached (see the cache check below), so the next ask retries the pages.
    if (snippetUsed) notes.push('Some pages could not be read, so their search summary was used.');

    const images = await imagesDone;

    if (!facts.length && !images.length) {
      throw new Error(
        `Could not find information on “${topic}”. ${notes.join(' ')} Check the connection or try different words.`.trim(),
      );
    }

    const block = [
      `Research on “${topic}”${notes.length ? `\nNotes: ${notes.join(' ')}` : ''}`,
      `Facts:\n${facts.join('\n') || '- (none)'}`,
      `Sources:\n${sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}${s.date ? ` — ${s.date}` : ''}`).join('\n') || '(none)'}`,
      `Images:\n${images.map((i) => `${i.url} | ${i.caption} | ${i.credit} | ${i.page}`).join('\n') || '(none)'}`,
    ].join('\n\n');
    const content = untrusted('Wikipedia and web research', block);
    // Only complete results are cached; a degraded run is retried on the next ask.
    if (!notes.length) {
      researchCache.set(key, { at: Date.now(), content });
      if (researchCache.size > 50) researchCache.delete(researchCache.keys().next().value!);
    }
    return { content };
  },
};

// Readable text of a public page, shared through the cache; throws a message the model can act on.
const readPage = (ctx: ToolContext, url: string) =>
  cached(scope(ctx, `page:${normUrl(url)}`), async () => {
    const res = await fetchPublic(ctx, url, UA);
    need(res.ok, `page answered ${res.status}`);
    const doc = await readLinkedFile(res, url); // a linked PDF, Word, Excel, PowerPoint or image file
    if (doc !== null) return doc;
    const type = res.headers.get('content-type') ?? '';
    need(/text|html|json|xml/.test(type), `cannot read ${type || 'this file type'} yet`);
    const { text, truncated } = await readBodyCapped(res);
    return htmlToText(text).slice(0, PAGE_CHARS) + (truncated ? '\n[page cut at 2 MB]' : '');
  });

export const fetchPageTool: Tool = {
  name: 'fetch_page',
  description:
    'Read the text of a public web page, or a linked PDF, Word, Excel, PowerPoint or image file. Use after web_search to check details and dates.',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  label: (a) =>
    `Reading ${String(a.url)
      .replace(/^https?:\/\//, '')
      .slice(0, 60)}`,
  async run(args, ctx) {
    need(isText(args.url) && isPublicHttpUrl(args.url), 'url must be a public http(s) address');
    const text = await readPage(ctx, args.url);
    return { content: untrusted(args.url, text || '(page had no readable text)') };
  },
};
