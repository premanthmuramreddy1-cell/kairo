import { describe, expect, it, vi } from 'vitest';
import { fetchImage, researchTool } from '@kairo/core';
import { toolCtx } from './helpers';

// Names resolve to a public address, so these tests never depend on real DNS.
vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

// Routes a mocked fetch by URL; anything unmatched fails loudly.
const router = (routes: (url: string) => Response | undefined) =>
  vi.fn(async (input: any) => {
    const url = String(input);
    const r = routes(url);
    if (r) return r;
    throw new Error(`unexpected request ${url}`);
  });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const LEAD =
  'Photosynthesis is the process by which green plants turn light energy into chemical energy.';
const LEAF_LICENSE = {
  LicenseShortName: { value: 'CC BY-SA 4.0' },
  Artist: { value: '<a href="x">Jane Doe</a>' },
  ImageDescription: { value: 'A green leaf' },
};
const wikiRoutes = (topic: string, page: string) => (url: string) => {
  if (url.includes('en.wikipedia.org/w/api.php?action=query&list=search'))
    return json({ query: { search: [{ title: topic }] } });
  if (url.includes('en.wikipedia.org/w/api.php') && url.includes('prop=extracts'))
    return json({
      query: {
        pages: {
          '1': {
            title: topic,
            fullurl: `https://en.wikipedia.org/wiki/${topic}`,
            extract: `${LEAD}\n\nLight-dependent reactions capture light energy in the thylakoid membranes of the chloroplast.\n\n${page}`,
            pageimage: 'Leaf.jpg',
            images: [{ title: 'File:Leaf.jpg' }, { title: 'File:Flag of Peru.svg' }],
          },
        },
      },
    });
  if (url.includes('commons.wikimedia.org'))
    return json({
      query: {
        pages: {
          '2': {
            title: 'File:Leaf.jpg',
            imageinfo: [
              {
                thumburl: 'https://upload.wikimedia.org/w/Leaf.jpg',
                descriptionurl: 'https://commons.wikimedia.org/wiki/File:Leaf.jpg',
                extmetadata: LEAF_LICENSE,
              },
            ],
          },
        },
      },
    });
  return undefined;
};
const ddgEmpty = (url: string) =>
  url.includes('duckduckgo') ? new Response('<html></html>', { status: 200 }) : undefined;

describe('research tool', () => {
  it('gathers Wikipedia facts, sources and a licensed image in one call', async () => {
    const fetch = router(
      (url) =>
        wikiRoutes(
          'Photosynthesis',
          'The Calvin cycle fixes carbon dioxide into sugar in the stroma. Its enzymes depend on light.',
        )(url) ?? ddgEmpty(url),
    );
    const { ctx } = toolCtx({ fetch });
    const out = (
      await researchTool.run(
        { topic: 'Photosynthesis', questions: ['what is the Calvin cycle'], images: 1 },
        ctx,
      )
    ).content;
    expect(out).toContain('- [1] ' + LEAD);
    expect(out).toContain('The Calvin cycle fixes carbon dioxide into sugar');
    expect(out).toContain('[1] Photosynthesis — https://en.wikipedia.org/wiki/Photosynthesis');
    expect(out).toContain(
      'https://upload.wikimedia.org/w/Leaf.jpg | A green leaf | Jane Doe, CC BY-SA 4.0 | https://commons.wikimedia.org/wiki/File:Leaf.jpg',
    );
    expect(out).not.toContain('Flag of Peru');
    expect(out).toContain('Web search returned no results');
    // Every Wikimedia request identifies Kairo.
    const wikiCalls = fetch.mock.calls.filter(
      ([u]) => String(u).includes('wikimedia.org') || String(u).includes('wikipedia.org'),
    );
    expect(wikiCalls.length).toBeGreaterThan(0);
    for (const [, init] of wikiCalls)
      expect((init as RequestInit).headers).toEqual({
        'user-agent': 'Kairo/1.0 (student study assistant)',
      });
  });

  it('falls back to web pages when Wikipedia is down', async () => {
    const html = `<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&rut=x">Example A</a>
      <a class="result__snippet" href="#">Snippet one</a>`;
    const fetch = router((url) => {
      if (url.includes('wikipedia.org') || url.includes('wikimedia.org'))
        return new Response('down', { status: 500 });
      if (url.includes('duckduckgo')) return new Response(html, { status: 200 });
      if (url === 'https://example.org/a')
        return new Response(
          '<html><body><p>Mitosis divides one nucleus into two identical nuclei during cell growth.</p></body></html>',
          {
            headers: { 'content-type': 'text/html' },
          },
        );
      return undefined;
    });
    const { ctx } = toolCtx({ fetch });
    const out = (await researchTool.run({ topic: 'Mitosis' }, ctx)).content;
    expect(out).toContain('Wikipedia unavailable');
    expect(out).toContain('two identical nuclei');
    expect(out).toContain('https://example.org/a');
    expect(out).not.toContain('Images:\nhttps');
  });

  it('refuses to research when nothing at all can be reached', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('offline');
    });
    const { ctx } = toolCtx({ fetch });
    await expect(researchTool.run({ topic: 'Osmosis' }, ctx)).rejects.toThrow(
      'Could not find information on “Osmosis”',
    );
  });

  it('does not cache a degraded result, so the next ask retries the web', async () => {
    const fetch = router(
      (url) =>
        wikiRoutes('Photosynthesis', 'Plants need light for this process.')(url) ?? ddgEmpty(url),
    );
    const { ctx } = toolCtx({ fetch });
    const duck = () => fetch.mock.calls.filter(([u]) => String(u).includes('duckduckgo')).length;
    const args = { topic: 'Photosynthesis', questions: ['degraded retry check'], images: 1 };
    const first = (await researchTool.run(args, ctx)).content;
    expect(first).toContain('Web search returned no results');
    const before = duck();
    await researchTool.run(args, ctx);
    expect(duck()).toBeGreaterThan(before);
  });

  it('keeps the lead image and drops article images that do not match the topic', async () => {
    const article = (url: string) =>
      url.includes('prop=extracts')
        ? json({
            query: {
              pages: {
                '1': {
                  title: 'Photosynthesis',
                  fullurl: 'https://en.wikipedia.org/wiki/Photosynthesis',
                  extract: `${LEAD}\n\nPlants need light for this process.`,
                  pageimage: 'Leaf.jpg',
                  images: [
                    { title: 'File:Cat sleeping.jpg' },
                    { title: 'File:Leaf.jpg' },
                    { title: 'File:Chloroplast diagram.jpg' },
                  ],
                },
              },
            },
          })
        : url.includes('list=search')
          ? json({ query: { search: [{ title: 'Photosynthesis' }] } })
          : undefined;
    const page = (title: string, desc: string) => ({
      title,
      imageinfo: [
        {
          thumburl: `https://upload.wikimedia.org/${title.replace(/\W/g, '_')}.jpg`,
          descriptionurl: `https://commons.wikimedia.org/wiki/${title}`,
          extmetadata: { LicenseShortName: { value: 'CC0' }, ImageDescription: { value: desc } },
        },
      ],
    });
    const commons = (url: string) =>
      url.includes('commons.wikimedia.org')
        ? json({
            query: {
              pages: {
                '1': page('File:Cat sleeping.jpg', 'A cat asleep on a sofa'),
                '2': page('File:Leaf.jpg', 'A green leaf'),
                '3': page(
                  'File:Chloroplast diagram.jpg',
                  'Chloroplast inside a plant cell during photosynthesis',
                ),
              },
            },
          })
        : undefined;
    const fetch = router((url) => article(url) ?? commons(url) ?? ddgEmpty(url));
    const { ctx } = toolCtx({ fetch });
    const out = (await researchTool.run({ topic: 'Photosynthesis', images: 3 }, ctx)).content;
    expect(out).toContain('Leaf_jpg.jpg');
    expect(out).toContain('Chloroplast_diagram_jpg.jpg');
    expect(out).not.toContain('Cat_sleeping');
  });
});

// Minimal byte builders so the header parser is tested against real layouts.
const u32 = (n: number) =>
  Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const png = (w: number, h: number) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    u32(13),
    Buffer.from('IHDR'),
    u32(w),
    u32(h),
    Buffer.from([8, 6, 0, 0, 0]),
    Buffer.alloc(4),
  ]);
const gif = (w: number, h: number) =>
  Buffer.concat([
    Buffer.from('GIF89a'),
    Buffer.from([w & 255, w >> 8, h & 255, h >> 8]),
    Buffer.alloc(8),
  ]);
const jpeg = (w: number, h: number) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]), // APP0 segment
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3]),
    Buffer.alloc(20),
  ]);
const imageResponse = (body: Buffer, type: string) =>
  new Response(body, { headers: { 'content-type': type } });

describe('fetchImage', () => {
  it('reads width and height from PNG, JPEG and GIF headers', async () => {
    const cases: [Buffer, string, string, number, number][] = [
      [png(37, 19), 'image/png', 'png', 37, 19],
      [jpeg(640, 480), 'image/jpeg', 'jpg', 640, 480],
      [gif(64, 48), 'image/gif', 'gif', 64, 48],
    ];
    for (const [body, type, ext, width, height] of cases) {
      const fetch = vi.fn(async () => imageResponse(body, type));
      const img = await fetchImage({ fetch }, 'https://upload.wikimedia.org/a.img');
      expect(img).toMatchObject({ mime: type, ext, width, height });
      expect(img.data.equals(body)).toBe(true);
    }
  });

  it('refuses private, loopback and redirected-to-private addresses', async () => {
    await expect(fetchImage({ fetch }, 'http://127.0.0.1/a.png')).rejects.toThrow('public');
    const fetchRedirect = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:4317/keys' } }),
    );
    await expect(
      fetchImage({ fetch: fetchRedirect }, 'https://upload.wikimedia.org/a.png'),
    ).rejects.toThrow('public');
    expect(fetchRedirect).toHaveBeenCalledTimes(1);
  });

  it('follows a public redirect but stops after 3 hops', async () => {
    const hop = vi.fn(
      async () =>
        new Response(null, {
          status: 301,
          headers: { location: 'https://upload.wikimedia.org/next.png' },
        }),
    );
    await expect(
      fetchImage({ fetch: hop }, 'https://upload.wikimedia.org/start.png'),
    ).rejects.toThrow('redirected too many times');
    expect(hop).toHaveBeenCalledTimes(4);
  });

  it('rejects SVG and WebP with a plain message', async () => {
    await expect(
      fetchImage(
        { fetch: vi.fn(async () => imageResponse(Buffer.from('<svg/>'), 'image/svg+xml')) },
        'https://e.org/a.svg',
      ),
    ).rejects.toThrow('PNG, JPEG or GIF');
    await expect(
      fetchImage(
        { fetch: vi.fn(async () => imageResponse(Buffer.from('RIFF'), 'image/webp')) },
        'https://e.org/a.webp',
      ),
    ).rejects.toThrow('PNG, JPEG or GIF');
  });

  it('rejects images over 5 MB, by declared size and by streamed size', async () => {
    const declared = vi.fn(
      async () =>
        new Response(Buffer.alloc(10), {
          headers: { 'content-type': 'image/png', 'content-length': String(6 * 1024 * 1024) },
        }),
    );
    await expect(fetchImage({ fetch: declared }, 'https://e.org/big.png')).rejects.toThrow(
      'larger than 5 MB',
    );
    const streamed = vi.fn(async () =>
      imageResponse(Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png'),
    );
    await expect(fetchImage({ fetch: streamed }, 'https://e.org/big.png')).rejects.toThrow(
      'larger than 5 MB',
    );
  });

  it('rejects a file whose bytes do not match its declared type', async () => {
    await expect(
      fetchImage(
        { fetch: vi.fn(async () => imageResponse(gif(4, 4), 'image/png')) },
        'https://e.org/x.png',
      ),
    ).rejects.toThrow('not a valid PNG');
  });
});

describe('research relevance, encoding and page fallbacks', () => {
  const ddgResults = (rows: [string, string][]) =>
    new Response(
      rows
        .map(
          ([href, snippet]) =>
            `<a class="result__a" href="${href}">Result</a><a class="result__snippet">${snippet}</a>`,
        )
        .join(''),
      { status: 200 },
    );
  const emptyWiki = (url: string) =>
    url.includes('en.wikipedia.org') ? json({ query: { search: [] } }) : undefined;
  const commonsPage = (id: string, title: string, description: string) => ({
    [id]: {
      title,
      imageinfo: [
        {
          thumburl: `https://upload.wikimedia.org/w/${id}.jpg`,
          descriptionurl: `https://commons.wikimedia.org/wiki/${title}`,
          extmetadata: { ...LEAF_LICENSE, ImageDescription: { value: description } },
        },
      ],
    },
  });

  it('keeps only images that name the whole topic phrase', async () => {
    const fetch = router((url) => {
      if (url.includes('en.wikipedia.org/w/api.php?action=query&list=search'))
        return json({ query: { search: [{ title: 'Water cycle' }] } });
      if (url.includes('en.wikipedia.org/w/api.php') && url.includes('prop=extracts'))
        return json({
          query: {
            pages: {
              '1': {
                title: 'Water cycle',
                extract: `${LEAD}\n\nWater evaporates from oceans and condenses into clouds as part of the water cycle.`,
                images: [
                  { title: 'File:Rock cycle diagram.jpg' },
                  { title: 'File:Drinking water tap.jpg' },
                  { title: 'File:Water cycle diagram.jpg' },
                ],
              },
            },
          },
        });
      if (url.includes('commons.wikimedia.org'))
        return json({
          query: {
            pages: {
              ...commonsPage('2', 'File:Rock cycle diagram.jpg', 'Rock cycle of igneous rocks'),
              ...commonsPage('3', 'File:Drinking water tap.jpg', 'A tap with drinking water'),
              ...commonsPage('4', 'File:Water cycle diagram.jpg', 'Diagram of the water cycle'),
            },
          },
        });
      return ddgEmpty(url);
    });
    const { ctx } = toolCtx({ fetch });
    const out = (await researchTool.run({ topic: 'The Water Cycle', images: 3 }, ctx)).content;
    expect(out).toContain('https://upload.wikimedia.org/w/4.jpg');
    expect(out).not.toContain('Rock cycle of igneous');
    expect(out).not.toContain('A tap with drinking water');
  });

  it('researches a non-ASCII and short-word topic instead of discarding every page', async () => {
    const page = (text: string) => new Response(`<html><body><p>${text}</p></body></html>`, {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const dna = 'DNA is a molecule that carries the genetic instructions used in living organisms.';
    const cjk =
      '光合成は、植物が光のエネルギーを使って二酸化炭素と水から糖を作る過程であり、地球上の生命を支えている重要な仕組みです。';
    const scenario = (host: string, body: () => Response) =>
      toolCtx({
        fetch: router((url) => {
          if (url.includes('duckduckgo')) return ddgResults([[`https://${host}/page`, 'Overview']]);
          if (url.includes(`${host}/page`)) return body();
          return emptyWiki(url);
        }),
      }).ctx;
    const dnaOut = (await researchTool.run({ topic: 'DNA' }, scenario('example.org', () => page(dna)))).content;
    expect(dnaOut).toContain(dna);
    const cjkOut = (await researchTool.run({ topic: '光合成' }, scenario('example.net', () => page(cjk)))).content;
    expect(cjkOut).toContain(cjk.slice(0, 20));
  });

  it('matches a short topic as a whole word, so "again" does not count as "AI"', async () => {
    const fetch = router((url) => {
      if (url.includes('duckduckgo')) return ddgResults([['https://example.org/down', 'We met again and said hello to the maintainers.']]);
      if (url.includes('example.org/down')) return new Response('nope', { status: 500 });
      return emptyWiki(url);
    });
    const out = await researchTool.run({ topic: 'AI' }, toolCtx({ fetch }).ctx).then((r) => r.content, (e: Error) => e.message);
    expect(out).not.toContain('We met again');
  });

  it('says so when a page failed and its search summary stands in, and does not cache that result', async () => {
    let pageHits = 0;
    const fetch = router((url) => {
      if (url.includes('duckduckgo')) {
        return ddgResults([['https://example.org/down', 'Photosynthesis turns light into sugar.']]);
      }
      if (url.includes('example.org/down')) {
        pageHits++; // the web search itself is cached now, so the failed page is what proves nothing was cached
        return new Response('nope', { status: 500 });
      }
      return emptyWiki(url);
    });
    const { ctx } = toolCtx({ fetch });
    const first = (await researchTool.run({ topic: 'Photosynthesis' }, ctx)).content;
    expect(first).toContain('Some pages could not be read, so their search summary was used.');
    await researchTool.run({ topic: 'Photosynthesis' }, ctx);
    expect(pageHits).toBe(2);
  });
});

describe('research with a slow site', () => {
  it('stops waiting for a page after 5 seconds and uses its search summary', async () => {
    const results =
      '<a class="result__a" href="https://slow.example.com/p">Photosynthesis basics</a>' +
      '<a class="result__snippet">Photosynthesis turns light into sugar in green plants.</a>';
    const base = router(wikiRoutes('Photosynthesis', 'More text.'));
    const fetch = vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes('slow.example.com')) return new Promise<Response>(() => {});
      if (url.includes('duckduckgo')) return new Response(results, { headers: { 'content-type': 'text/html' } });
      if (url.includes('bing.com') || url.includes('search')) {
        if (!url.includes('wikipedia')) return new Response('', { headers: { 'content-type': 'text/html' } });
      }
      return base(input, init);
    });
    vi.useFakeTimers();
    try {
      const done = researchTool.run({ topic: 'Photosynthesis', images: 0 }, toolCtx({ fetch: fetch as any }).ctx);
      await vi.advanceTimersByTimeAsync(5_100);
      const { content } = await done;
      expect(content).toContain('https://slow.example.com/p');
      expect(content).toContain('search summary');
    } finally {
      vi.useRealTimers();
    }
  });
});
