import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as web from '../packages/core/src/tools/web';
import { toolCtx } from './helpers';

// Names resolve to a public address, so these tests never depend on real DNS.
vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const { fetchPageTool, webSearchTool, researchTool } = web;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const ddg = (n: number, tag: string) =>
  [...Array(n)]
    .map(
      (_, i) =>
        `<a class="result__a" href="https://site${i}.example.org/${tag}">Title ${i}</a><a class="result__snippet">Snippet ${i} about ${tag}</a>`,
    )
    .join('');
const PAGE_URL = 'http://93.184.216.34/article';

beforeEach(() => web.clearWebCache?.());

describe('web cache: fetch_page and web_search', () => {
  it('serves a repeated page from memory, ignoring the #fragment', async () => {
    const fetch = vi.fn(async () => html('<p>Hello cached world</p>'));
    const { ctx } = toolCtx({ fetch });
    const a = await fetchPageTool.run({ url: PAGE_URL }, ctx);
    const b = await fetchPageTool.run({ url: `${PAGE_URL}#section` }, ctx);
    expect(a.content).toContain('Hello cached world');
    expect(b.content).toContain('Hello cached world');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('fetches again after the 15 minute TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const fetch = vi.fn(async () => html('<p>fresh</p>'));
      const { ctx } = toolCtx({ fetch });
      await fetchPageTool.run({ url: PAGE_URL }, ctx);
      vi.setSystemTime(Date.now() + 16 * 60_000);
      await fetchPageTool.run({ url: PAGE_URL }, ctx);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shares one request between concurrent identical fetches', async () => {
    const fetch = vi.fn(async () => (await sleep(50), html('<p>slow page</p>')));
    const { ctx } = toolCtx({ fetch });
    const out = await Promise.all(
      [1, 2, 3, 4].map(() => fetchPageTool.run({ url: PAGE_URL }, ctx)),
    );
    expect(new Set(out.map((o) => o.content)).size).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed fetch', async () => {
    let n = 0;
    const fetch = vi.fn(async () =>
      n++ ? html('<p>ok now</p>') : new Response('no', { status: 503 }),
    );
    const { ctx } = toolCtx({ fetch });
    await expect(fetchPageTool.run({ url: PAGE_URL }, ctx)).rejects.toThrow('503');
    expect((await fetchPageTool.run({ url: PAGE_URL }, ctx)).content).toContain('ok now');
  });

  it('treats searches that differ only in case and spacing as one', async () => {
    const fetch = vi.fn(async () => html(ddg(2, 'x')));
    const { ctx } = toolCtx({ fetch });
    await webSearchTool.run({ query: 'Solar  Panels' }, ctx);
    await webSearchTool.run({ query: ' solar panels ' }, ctx);
    await Promise.all([
      webSearchTool.run({ query: 'SOLAR PANELS' }, ctx),
      webSearchTool.run({ query: 'solar panels' }, ctx),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('evicts the least recently used page when full', async () => {
    const fetch = vi.fn(async () => html('<p>p</p>'));
    const { ctx } = toolCtx({ fetch });
    await fetchPageTool.run({ url: 'http://93.184.216.34/keep' }, ctx);
    for (let i = 0; i < 110; i++) {
      await fetchPageTool.run({ url: `http://93.184.216.34/p${i}` }, ctx);
      await fetchPageTool.run({ url: 'http://93.184.216.34/keep' }, ctx); // stays recent
    }
    const before = fetch.mock.calls.length;
    await fetchPageTool.run({ url: 'http://93.184.216.34/keep' }, ctx);
    expect(fetch.mock.calls.length).toBe(before); // still cached
    await fetchPageTool.run({ url: 'http://93.184.216.34/p0' }, ctx);
    expect(fetch.mock.calls.length).toBe(before + 1); // oldest was evicted
  });
});

describe('research: parallel requests', () => {
  const DELAY = 80;
  const wikiHit = (title: string) => ({
    title,
    fullurl: `https://en.wikipedia.org/wiki/${title}`,
    extract: `${title} is a long enough sentence about the topic of solar energy and panels.\nSolar energy panels convert sunlight into electricity using photovoltaic cells.`,
  });

  it('beats a one-after-another run, and a repeat is instant', async () => {
    const calls: string[] = [];
    const fetch = vi.fn(async (input: any) => {
      const url = String(input);
      calls.push(url);
      await sleep(DELAY);
      if (url.includes('list=search'))
        return json({ query: { search: [{ title: 'Solar power' }, { title: 'Solar cell' }] } });
      if (url.includes('prop=extracts')) {
        const t = decodeURIComponent(url.split('titles=')[1]);
        return json({ query: { pages: { 1: wikiHit(t) } } });
      }
      if (url.includes('commons.wikimedia.org')) return json({ query: { pages: {} } });
      if (url.includes('duckduckgo')) return html(ddg(3, `q${calls.length}`));
      return html(
        '<p>Solar energy panels convert sunlight into electricity for homes and businesses everywhere.</p>',
      );
    });
    const { ctx } = toolCtx({ fetch });
    const args = { topic: 'Solar energy', questions: ['panel cost', 'efficiency'] };

    const t0 = performance.now();
    const first = await researchTool.run(args, ctx);
    const ms = Math.round(performance.now() - t0);
    const requests = fetch.mock.calls.length;
    // One after another this would take requests x DELAY (the old code took about 0.52 of that).
    expect(first.content).toContain('Solar');
    expect(ms).toBeLessThan(requests * DELAY * 0.45);

    const t1 = performance.now();
    await researchTool.run(args, ctx);
    expect(performance.now() - t1).toBeLessThan(DELAY);
    expect(fetch.mock.calls.length).toBe(requests);
  });
});
