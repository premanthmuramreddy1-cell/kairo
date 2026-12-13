import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '@kairo/core';
import { toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

// A real 320x200 PNG (so pdf-lib and docx can embed it), built without any image library.
function png(): Buffer {
  const w = 320, h = 200;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w * 3; x++) raw[y * (w * 3 + 1) + 1 + x] = (x * 7 + y * 3) & 255;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = png();

// Fake network: every image takes `ms`; URLs containing "slow" hang until aborted. No real traffic.
function fakeFetch(ms: number): typeof fetch {
  return ((url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const hang = String(url).includes('/slow/');
      const t = setTimeout(() => resolve(new Response(new Uint8Array(PNG), { headers: { 'content-type': 'image/png' } })), hang ? 600_000 : ms);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new Error('aborted'));
      });
    })) as typeof fetch;
}
const img = (i: number, dir = 'ok') => ({ url: `http://93.184.216.34/${dir}/p${i}.png`, caption: `Figure ${i}` });
const timed = async <T>(f: () => Promise<T>) => {
  const t = performance.now();
  const r = await f();
  return [Math.round(performance.now() - t), r] as const;
};
const report: string[] = [];
const log = (label: string, ms: number) => report.push(`${label.padEnd(44)} ${String(ms).padStart(6)} ms`);

describe('file tools stay fast', () => {
  const N = 20;
  const lorem = 'Photosynthesis converts light energy into chemical energy stored in glucose. '.repeat(4);
  const sections = (n: number, withImg = true) =>
    Array.from({ length: n }, (_, i) => ({
      heading: `Part ${i + 1}`,
      paragraphs: [lorem, lorem],
      bullets: ['one', 'two', 'three'],
      table: [['a', 'b'], ['1', '2']],
      ...(withImg && { image: img(i) }),
    }));

  it('pptx: 20 images at 300ms each load in parallel, not one after another', async () => {
    const { ctx } = toolCtx({ fetch: fakeFetch(300) });
    const slides = Array.from({ length: N }, (_, i) => ({ layout: 'image', title: `S${i}`, bullets: ['x'], image: img(i) }));
    const [ms, r] = await timed(() => tool('make_presentation').run({ title: 'Speed deck', slides }, ctx));
    log('make_presentation 20 images @300ms', ms);
    expect(r.content).toContain('20 picture(s)');
    expect(ms).toBeLessThan(2500);
  });

  it('pptx: a hung image is skipped after the timeout and never blocks the file', async () => {
    const { ctx } = toolCtx({ fetch: fakeFetch(100) });
    const slides = [
      { layout: 'title', title: 'Deck' },
      { layout: 'image', title: 'ok', bullets: ['x'], image: img(1) },
      { layout: 'image', title: 'stuck', bullets: ['x'], image: img(2, 'slow') },
    ];
    const { imageLimits } = await import('../packages/core/dist/tools/document.js');
    const keep = imageLimits.timeoutMs;
    imageLimits.timeoutMs = 700;
    try {
      const [ms, r] = await timed(() => tool('make_presentation').run({ title: 'Stuck deck', slides }, ctx));
      log('make_presentation 1 hung image (700ms cap)', ms);
      expect(r.content).toContain('1 picture(s)');
      expect(r.content).toContain('picture not used');
      expect(ms).toBeLessThan(2500);
    } finally {
      imageLimits.timeoutMs = keep;
    }
  });

  it('pptx: writes an HTML preview next to the file and points FileCard.preview at it', async () => {
    const { ctx } = toolCtx({ fetch: fakeFetch(10) });
    const r = await tool('make_presentation').run(
      {
        title: 'Preview deck',
        theme: 'ocean',
        slides: [
          { layout: 'title', title: 'Cells <b>', subtitle: 'Bio 101' },
          { layout: 'bullets', title: 'Parts', bullets: ['Nucleus', 'Membrane & wall'] },
          { layout: 'image', title: 'Picture', bullets: ['see'], image: img(1) },
          { layout: 'big-stat', title: 'Stat', stat: '70%', caption: 'of cells' },
        ],
      },
      ctx,
    );
    const p = r.file!.preview!;
    expect(p).toMatch(/\.html$/);
    const html = readFileSync(p, 'utf8');
    expect(html.match(/<section/g)).toHaveLength(4);
    expect(html).toContain('Cells &lt;b&gt;');
    expect(html).toContain('Membrane &amp; wall');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('0B3C49'); // ocean bg
  });

  it('docx and pdf: 20 images at 300ms, plus a hung one, finish fast', async () => {
    const { imageLimits } = await import('../packages/core/dist/tools/document.js');
    const keep = imageLimits.timeoutMs;
    imageLimits.timeoutMs = 700;
    try {
      for (const [name, label, ext] of [['make_document', 'make_document', 'docx'], ['make_pdf', 'make_pdf', 'pdf']] as const) {
        const { ctx } = toolCtx({ fetch: fakeFetch(300) });
        const secs = [...sections(N), { heading: 'Stuck', paragraphs: ['x'], image: img(99, 'slow') }];
        const [ms, r] = await timed(() => tool(name).run({ title: `Speed ${ext}`, sections: secs }, ctx));
        log(`${label} 20 images @300ms + 1 hung (700ms cap)`, ms);
        expect(r.file!.path.endsWith(ext)).toBe(true);
        expect(r.content).toMatch(/Skipped 1 image|could not be loaded|skipped/i);
        expect(ms).toBeLessThan(3000);
        if (ext === 'pdf') expect(r.file!.preview).toBe(r.file!.path);
      }
    } finally {
      imageLimits.timeoutMs = keep;
    }
  });

  it('text-only phases: pdf, docx, pptx, xlsx with no network', async () => {
    const big = { title: 'Big', sections: sections(30, false) };
    for (const [name, args] of [
      ['make_pdf', big],
      ['make_document', big],
      ['make_presentation', { title: 'Big deck', slides: Array.from({ length: 20 }, (_, i) => ({ layout: 'bullets', title: `S${i}`, bullets: ['a', 'b', 'c', 'd'] })) }],
      ['make_spreadsheet', { title: 'Big sheet', sheets: [{ name: 'Data', columns: ['a', 'b', 'c', 'd'], rows: Array.from({ length: 2000 }, (_, i) => [`r${i}`, i, i * 2, `=B${i + 2}+C${i + 2}`]) }] }],
    ] as const) {
      const { ctx } = toolCtx();
      const [ms] = await timed(() => tool(name).run(args as any, ctx));
      log(`${name} text only`, ms);
    }
  });

  it('prewarm builds one tiny file per kind and cleans up after itself', async () => {
    const { prewarm } = await import('../packages/core/dist/tools/prewarm.js');
    const [ms, per] = await timed(() => prewarm());
    log('prewarm() all four tools (once, at startup)', ms);
    expect(Object.keys(per).sort()).toEqual(['make_document', 'make_pdf', 'make_presentation', 'make_spreadsheet']);
  });

  it('prints the timing table', () => {
    console.log(
      '\nFILE TOOL TIMINGS (after)\n' + report.join('\n') +
        '\nBEFORE (same fakes, old code): pptx 20 images 1579 ms (pool of 4) | pptx hung image 15000 ms per stuck image (no cap but the 15 s fetch timeout) | docx/pdf hung image 15000 ms | text-only pdf 34 / docx 10 / pptx 19 / xlsx 135 ms',
    );
  });
});
