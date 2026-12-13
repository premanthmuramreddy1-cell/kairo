import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { TOOLS, checkSlides } from '@kairo/core';
import { toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const slideCount = async (path: string) => {
  const zip = await JSZip.loadAsync(readFileSync(path));
  return Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).length;
};

describe('make_presentation layouts', () => {
  it('merges top-level sources into the deck\'s own sources slide instead of adding a duplicate', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_presentation').run(
      {
        title: 'Refs once',
        sources: ['A — https://example.org/a', 'B — https://example.org/b'],
        slides: [
          { layout: 'title', title: 'Refs once' },
          { layout: 'sources', title: 'References', sources: ['A — https://example.org/a'] },
        ],
      },
      ctx,
    );
    expect(await slideCount(r.file!.path)).toBe(2);
    const zip = await JSZip.loadAsync(readFileSync(r.file!.path));
    const xml = await zip.file('ppt/slides/slide2.xml')!.async('string');
    expect(xml).toContain('example.org/b');
    expect(xml.match(/example\.org\/a/g)).toHaveLength(1);
  });

  it('builds a deck that uses every layout and a paginated sources list', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_presentation').run(
      {
        title: 'All Layouts',
        theme: 'ocean',
        sources: ['Top source — https://example.org/a'],
        slides: [
          { layout: 'title', title: 'All Layouts', subtitle: 'Sub' },
          { layout: 'section', title: 'Part one' },
          { layout: 'quote', title: 'Q', quote: 'Keep it simple.', attribution: 'Someone' },
          {
            layout: 'timeline',
            title: 'Timeline',
            events: [
              { label: '1', text: 'a' },
              { label: '2', text: 'b' },
            ],
          },
          {
            layout: 'chart',
            title: 'Chart',
            chart: { type: 'pie', labels: ['A', 'B'], series: [{ name: 'S', values: [1, 2] }] },
          },
          {
            layout: 'sources',
            title: 'Sources',
            sources: Array.from({ length: 9 }, (_, i) => `Item ${i} — https://example.org/${i}`),
          },
        ],
      },
      ctx,
    );
    // 5 slides + 2 sources pages (9 items split 8+1) + 1 top-level Sources slide
    expect(await slideCount(r.file!.path)).toBe(7); // the top source joins the deck's own sources slides (9+1 items = 2 slides), no extra slide
    expect(r.file!.summary).toBe('7 slides, ocean theme');
  });

  it('falls back to bullets when a picture cannot be fetched and says so', async () => {
    const fetch = vi.fn(async () => new Response('missing', { status: 404 }));
    const { ctx } = toolCtx({ fetch: fetch as unknown as typeof globalThis.fetch });
    const r = await tool('make_presentation').run(
      {
        title: 'Picture fallback',
        slides: [
          {
            layout: 'image',
            title: 'Pic',
            image: { url: 'https://example.org/x.jpg' },
            bullets: ['One point'],
          },
        ],
      },
      ctx,
    );
    expect(r.content).toContain('picture not used');
    expect(r.content).toContain('bullets shown instead');
    expect(await slideCount(r.file!.path)).toBe(1);
  });

  it('shows the caption when a picture fails and there are no bullets, and says so', async () => {
    const fetch = vi.fn(async () => new Response('missing', { status: 404 }));
    const { ctx } = toolCtx({ fetch: fetch as unknown as typeof globalThis.fetch });
    const r = await tool('make_presentation').run(
      {
        title: 'Caption fallback',
        slides: [
          {
            layout: 'image',
            title: 'Pic',
            image: { url: 'https://example.org/x.jpg', caption: 'A river at dawn' },
          },
        ],
      },
      ctx,
    );
    expect(r.content).toContain('picture not used');
    expect(r.content).toContain('the caption shown instead');
    expect(r.content).not.toContain('bullets shown');
  });
});

describe('picture fallback text', () => {
  const failing = () =>
    toolCtx({
      fetch: vi.fn(
        async () => new Response('missing', { status: 404 }),
      ) as unknown as typeof globalThis.fetch,
    });
  it('uses the first sentence of the speaker notes when there is no bullet or caption', async () => {
    const { ctx } = failing();
    const r = await tool('make_presentation').run(
      {
        title: 'Notes fallback',
        slides: [
          {
            layout: 'image',
            title: 'Pic',
            image: { url: 'https://example.org/x.jpg' },
            notes: 'First point. Second point.',
          },
        ],
      },
      ctx,
    );
    expect(r.content).toContain('the speaker note shown instead');
  });
  it('shows a plain line instead of an empty slide when there is no text at all', async () => {
    const { ctx } = failing();
    const r = await tool('make_presentation').run(
      {
        title: 'Bare fallback',
        slides: [{ layout: 'image', title: 'Pic', image: { url: 'https://example.org/x.jpg' } }],
      },
      ctx,
    );
    expect(r.content).toContain('a text note shown instead');
    expect(await slideCount(r.file!.path)).toBe(1);
  });
});

describe('picture fallback limits (r3)', () => {
  it('caps a long speaker-note fallback to 220 characters at a word boundary with an ellipsis', async () => {
    const { ctx } = toolCtx({ fetch: vi.fn(async () => new Response('missing', { status: 404 })) as unknown as typeof globalThis.fetch });
    const note = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ') + ' tail';
    const r = await tool('make_presentation').run(
      { title: 'Long note', slides: [{ layout: 'image', title: 'P', image: { url: 'https://e.org/x.jpg' }, notes: note }] },
      ctx,
    );
    expect(r.content).toContain('the speaker note shown instead');
    const zip = await JSZip.loadAsync(readFileSync(r.file!.path));
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    const text = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).find((t) => t.includes('word0'))!;
    expect(text.length).toBeLessThanOrEqual(220);
    expect(text).toMatch(/word\d+…$/);
  });

  it('never runs more than 10 picture fetches at once and keeps results in order', async () => {
    let inFlight = 0;
    let peak = 0;
    const fetch = vi.fn(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return new Response('missing', { status: 404 });
    });
    const { ctx } = toolCtx({ fetch: fetch as unknown as typeof globalThis.fetch });
    const slides = Array.from({ length: 12 }, (_, i) => ({
      layout: 'image' as const,
      title: `P${i}`,
      image: { url: `https://example.org/${i}.jpg` },
      bullets: [`fallback ${i}`],
    }));
    const r = await tool('make_presentation').run({ title: 'Pool', slides }, ctx);
    expect(fetch).toHaveBeenCalledTimes(12);
    expect(peak).toBeLessThanOrEqual(10);
    expect(peak).toBeGreaterThan(1);
    expect(await slideCount(r.file!.path)).toBe(12);
  });
});

describe('checkSlides length and deck caps', () => {
  it('rejects a quote over 220 characters, a caption over 140, and a timeline event over 90', () => {
    const { problems } = checkSlides([
      { layout: 'quote', title: 'Q', quote: 'x'.repeat(221) },
      { layout: 'bullets', title: 'B', bullets: ['a'], caption: 'y'.repeat(141) },
      { layout: 'timeline', title: 'T', events: [{ label: '1', text: 'z'.repeat(91) }] },
    ]);
    expect(problems).toEqual([
      'slide 1: quote over 220 characters, shorten it',
      'slide 2: caption over 140 characters, shorten it',
      'slide 3: timeline event text over 90 characters, shorten it',
    ]);
  });

  it('accepts a 70-character title, a 220-character quote and a 90-character event', () => {
    const { problems } = checkSlides([
      { layout: 'quote', title: 't'.repeat(70), quote: 'q'.repeat(220) },
      { layout: 'timeline', title: 'T', events: [{ label: '1', text: 'e'.repeat(90) }] },
    ]);
    expect(problems).toEqual([]);
  });

  it('caps sources at 24 items and 3 sources slides', () => {
    const items = (n: number) =>
      Array.from({ length: n }, (_, i) => `Item ${i} — https://example.org/${i}`);
    const many = checkSlides([{ layout: 'sources', title: 'S', sources: items(25) }]).problems;
    expect(many).toContain('sources: 25 items in total, the limit is 24');
    const pages = checkSlides(
      [{ layout: 'sources', title: 'S', sources: items(20) }],
      items(9),
    ).problems;
    expect(pages.some((p) => p.includes('sources: they would take 5 slides, the limit is 3'))).toBe(
      true,
    );
  });

  it('accepts a 20-slide deck whose sources take 3 pages (23 slides, under the 24 cap)', () => {
    const items = Array.from({ length: 24 }, (_, i) => `Item ${i}`);
    const slides = [
      ...Array.from({ length: 19 }, (_, i) => ({
        layout: 'bullets' as const,
        title: `B${i}`,
        bullets: ['a'],
      })),
      { layout: 'sources' as const, title: 'S', sources: items },
    ];
    expect(checkSlides(slides).problems).toEqual([]);
  });
});

describe('checkSlides for new layouts', () => {
  it('reports precise, fixable problems for chart, timeline, quote, image and sources', () => {
    const { problems } = checkSlides([
      {
        layout: 'chart',
        title: 'C',
        chart: { type: 'bar', labels: ['a', 'b'], series: [{ name: 's', values: [1] }] },
      },
      { layout: 'timeline', title: 'T', events: Array(7).fill({ label: 'x', text: 'y' }) },
      { layout: 'quote', title: 'Q' },
      { layout: 'image', title: 'I', image: { url: 'ftp://nope' } },
      { layout: 'sources', title: 'S', sources: [] },
    ]);
    expect(problems).toEqual([
      'slide 1: series "s" needs one number per label (2)',
      'slide 2: timeline needs 1-6 events',
      'slide 3: quote layout needs a quote',
      'slide 4: image layout needs image.url (a public http(s) link to a png/jpg/gif)',
      'slide 5: sources layout needs sources',
    ]);
  });

  it('accepts a valid pie chart and a timeline of six events', () => {
    const { problems } = checkSlides([
      {
        layout: 'chart',
        title: 'Pie',
        chart: { type: 'pie', labels: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] },
      },
      { layout: 'timeline', title: 'T', events: Array(6).fill({ label: 'x', text: 'y' }) },
    ]);
    expect(problems).toEqual([]);
  });
});
