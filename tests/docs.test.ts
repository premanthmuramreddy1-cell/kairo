import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { TOOLS } from '@kairo/core';
import { toolCtx } from './helpers';

// Page text is Flate-compressed in the file; inflate every stream and join them.
const pdfText = (path: string) =>
  [...readFileSync(path).toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map((m) => { try { return inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { return ''; } })
    .map((t) => t.replace(/<([0-9a-fA-F]+)>/g, (_, h: string) => Buffer.from(h, 'hex').toString('latin1')))
    .join('\n');
const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
// 1x1 transparent PNG, enough for fetchImage to read the header.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const imageFetch = () =>
  vi.fn(
    async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
  ) as unknown as typeof fetch;
const sections = [
  {
    heading: 'Cells',
    paragraphs: ['Mitochondria make ATP [1].'],
    callout: 'Remember: powerhouse of the cell.',
  },
  {
    heading: 'Figure',
    image: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/test.png',
      caption: 'A cell',
      credit: 'Wikimedia',
    },
  },
  {
    heading: 'Table',
    table: [
      ['Organelle', 'Role'],
      ['Nucleus', 'DNA'],
      ['Ribosome', 'Protein'],
    ],
  },
];

describe('make_document', () => {
  it('builds a themed docx with an image, callout, table and references', async () => {
    const { ctx } = toolCtx({ fetch: imageFetch() });
    const r = await tool('make_document').run(
      {
        title: 'Cell Biology',
        theme: 'forest',
        sections,
        sources: ['Textbook A', 'https://example.org/b'],
      },
      ctx,
    );
    expect(r.content).toMatch(/Saved Cell Biology\.docx \(3 sections, 1 image, 2 sources\)/);
    const xml = await (
      await JSZip.loadAsync(readFileSync(r.file!.path))
    )
      .file('word/document.xml')!
      .async('string');
    expect(xml).toContain('2D6A4F'); // forest accent
    expect(xml).toContain('References');
    expect(xml).toContain('[1]');
    expect(xml).toContain('<pic:pic'); // image embedded
  });

  it('skips a failed image, says so, and still saves the document', async () => {
    const failing = vi.fn(
      async () => new Response('nope', { status: 404 }),
    ) as unknown as typeof fetch;
    const { ctx } = toolCtx({ fetch: failing });
    const r = await tool('make_document').run({ title: 'Broken Image', sections }, ctx);
    expect(r.content).toMatch(/Skipped 1 image that could not be loaded/);
    expect(r.file).toBeDefined();
  });

  it('keeps the old argument shape working and rejects an empty section', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_document').run(
      { title: 'Plain', sections: [{ heading: 'Hi', paragraphs: ['Text'] }] },
      ctx,
    );
    expect(r.content).toContain('Saved Plain.docx');
    await expect(
      tool('make_document').run({ title: 'Empty', sections: [{}] }, ctx),
    ).rejects.toThrow('every section needs');
  });
});

describe('make_pdf', () => {
  it('builds a styled pdf with a table, callout and references across pages', async () => {
    const { ctx } = toolCtx({ fetch: imageFetch() });
    const long = Array.from(
      { length: 80 },
      (_, i) => `Line ${i} of a long paragraph about cells.`,
    ).join(' ');
    const r = await tool('make_pdf').run(
      {
        title: 'Cells Notes',
        theme: 'sunset',
        sections: [...sections, { heading: 'More', paragraphs: [long] }],
        sources: ['Textbook A'],
      },
      ctx,
    );
    const pdf = await PDFDocument.load(readFileSync(r.file!.path));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(r.content).toContain('Checked: the file opens.');
  });

  it('reports a skipped GIF instead of failing', async () => {
    const gif = vi.fn(
      async () =>
        new Response(Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64'), {
          headers: { 'content-type': 'image/gif' },
        }),
    ) as unknown as typeof fetch;
    const { ctx } = toolCtx({ fetch: gif });
    const r = await tool('make_pdf').run(
      {
        title: 'Gif',
        sections: [{ heading: 'G', image: { url: 'https://upload.wikimedia.org/x.gif' } }],
      },
      ctx,
    );
    expect(r.content).toMatch(/Skipped 1 GIF image/);
  });
});

describe('make_spreadsheet', () => {
  it('themes the header, freezes it and formats numbers, percents and dates', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_spreadsheet').run(
      {
        title: 'Budget',
        theme: 'ocean',
        sheets: [
          {
            name: 'Costs',
            columns: ['Item', 'Amount', 'Share %', 'Due', 'Count'],
            rows: [
              ['Books', 120.5, 0.25, '2026-12-20', 3],
              ['Rent', 800, 0.6, '2027-01-01', 1],
              ['Total', '=SUM(B2:B3)', null, null, '=SUM(E2:E3)'],
            ],
          },
        ],
      },
      ctx,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.file!.path);
    const ws = wb.getWorksheet('Costs')!;
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.getRow(1).fill).toMatchObject({ fgColor: { argb: 'FF0B6E8A' } }); // ocean accent
    expect(ws.getColumn(2).numFmt).toBe('#,##0.00');
    expect(ws.getColumn(3).numFmt).toBe('0.0%');
    expect(ws.getColumn(4).numFmt).toBe('d mmm yyyy');
    expect(ws.getColumn(5).numFmt).toBe('#,##0');
    expect(ws.getCell('D2').value).toBeInstanceOf(Date);
    expect(ws.getCell('B4').value).toEqual({ formula: 'SUM(B2:B3)' });
  });
});

// 60x40 JPEG (886 bytes). Small enough that Node hands out a slice of its shared pool, the case that broke pdf-lib.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QCARXhpZgAATU0AKgAAAAgABAEaAAUAAAABAAAAPgEbAAUAAAABAAAARgEoAAMAAAABAAIAAIdpAAQAAAABAAAATgAAAAAAAABIAAAAAQAAAEgAAAABAAOgAQADAAAAAQABAACgAgAEAAAAAQAAADygAwAEAAAAAQAAACgAAAAA/+0AOFBob3Rvc2hvcCAzLjAAOEJJTQQEAAAAAAAAOEJJTQQlAAAAAAAQ1B2M2Y8AsgTpgAmY7PhCfv/AABEIACgAPAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2wBDAAICAgICAgMCAgMFAwMDBQYFBQUFBggGBgYGBggKCAgICAgICgoKCgoKCgoMDAwMDAwODg4ODg8PDw8PDw8PDw//2wBDAQICAgQEBAcEBAcQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/3QAEAAT/2gAMAwEAAhEDEQA/APqyiiiv4/P3gKKKKACiiigAooooA//Q+rKKKK/j8/eAooooAKKKKACiiigD/9H6sooor+Pz94CiiigAooooAKKKKAP/2Q==', 'base64');
const jpegFetch = () => vi.fn(async () => new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as unknown as typeof fetch;

describe('document images and text', () => {
  it('embeds a small JPEG in a pdf and a docx without crashing', async () => {
    const img = [{ heading: 'Photo', image: { url: 'https://upload.wikimedia.org/wikipedia/commons/x.jpg', caption: 'Tiny' } }];
    const { ctx } = toolCtx({ fetch: jpegFetch() });
    const pdf = await tool('make_pdf').run({ title: 'Jpeg Pdf', sections: img }, ctx);
    expect(pdf.content).not.toContain('Skipped');
    expect(readFileSync(pdf.file!.path).toString('latin1')).toContain('/DCTDecode');
    const docx = await tool('make_document').run({ title: 'Jpeg Docx', sections: img }, ctx);
    expect(docx.content).toContain('1 image');
    expect(docx.content).not.toContain('Skipped');
  });

  it('skips an image the pdf cannot embed and still saves the file', async () => {
    const badPng = Buffer.concat([PNG.subarray(0, 33), Buffer.from('garbage-not-really-png-data')]);
    const fetchBad = vi.fn(async () => new Response(badPng, { status: 200, headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch;
    const { ctx } = toolCtx({ fetch: fetchBad });
    const r = await tool('make_pdf').run({ title: 'Bad Embed', sections: [{ heading: 'X', paragraphs: ['Body text.'] }, { heading: 'Y', image: { url: 'https://upload.wikimedia.org/bad.png' } }] }, ctx);
    expect(r.content).toMatch(/Skipped 1 image that could not be loaded/);
    expect(r.file).toBeDefined();
  });

  it('replaces symbols the pdf font can show with plain text', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_pdf').run({ title: 'Symbols', sections: [{ heading: 'S', paragraphs: ['A → B ≤ C, α and H₂O, x² and “quoted” – ok'] }] }, ctx);
    const raw = pdfText(r.file!.path);
    expect(raw).toContain('A -> B <= C, alpha and H2O, x\xB2 and "quoted" - ok');
    expect(r.content).not.toContain('characters the PDF');
  });

  it('tells the user when a script the pdf cannot show was lost', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_pdf').run({ title: 'Chinese', sections: [{ heading: 'C', paragraphs: ['这是中文的段落，还有更多字符在这里。'] }] }, ctx);
    expect(r.content).toContain('make_document');
  });
});

describe('make_pdf and make_document layout guards', () => {
  // pdf-lib draws a filled rectangle as a path "0 0 m / 0 H l / W H l / W 0 l"; H is the height.
  const bandHeights = (text: string) => [...text.matchAll(/0 0 m\n0 ([\d.]+) l\n595\.28 \1 l/g)].map((m) => +m[1]);

  it('truncates a long running title on later pages with an ellipsis', async () => {
    const { ctx } = toolCtx({ fetch: imageFetch() });
    const title = 'Running header '.repeat(12).trim(); // 179 chars, wider than a line
    const body = Array.from({ length: 400 }, (_, i) => `Filler line ${i}.`).join(' ');
    const r = await tool('make_pdf').run({ title, sections: [{ heading: 'Long', paragraphs: [body] }] }, ctx);
    const pdf = await PDFDocument.load(readFileSync(r.file!.path));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    const text = pdfText(r.file!.path);
    expect(text).toContain('\u0085'); // the ellipsis byte in WinAnsi
    expect(text).not.toContain(title);
  });

  it('skips a table with no array rows and keeps the sections after it', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_pdf').run(
      {
        title: 'Junk table',
        sections: [
          { heading: 'Broken', table: ['abc'] as unknown as string[][] },
          { heading: 'After', paragraphs: ['MARKER-AFTER-TABLE'] },
        ],
      },
      ctx,
    );
    expect(pdfText(r.file!.path)).toContain('MARKER-AFTER-TABLE');
    expect(pdfText(r.file!.path)).not.toContain('Infinity');
    expect(r.content).toMatch(/Skipped 1 table with no valid rows/);
  });

  it('keeps the cover band within 45% of the page for a 1000-character title', async () => {
    const { ctx } = toolCtx();
    const title = 'Cover words '.repeat(84).trim(); // about 1000 chars
    const subtitle = 'Sub words '.repeat(120).trim();
    const r = await tool('make_pdf').run({ title, subtitle, sections: [{ heading: 'H', paragraphs: ['x'] }] }, ctx);
    const band = Math.max(...bandHeights(pdfText(r.file!.path)));
    expect(band).toBeGreaterThan(0);
    expect(band).toBeLessThanOrEqual(0.45 * 841.89);
  });

  it('docx drops a table with no array rows instead of writing an empty w:tbl', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_document').run(
      { title: 'Docx junk table', sections: [{ heading: 'Broken', table: ['abc'] as unknown as string[][] }, { heading: 'After', paragraphs: ['after'] }] },
      ctx,
    );
    const xml = await JSZip.loadAsync(readFileSync(r.file!.path)).then((z) => z.file('word/document.xml')!.async('string'));
    expect(xml).not.toMatch(/<w:tbl[\s>]/);
    expect(xml).toContain('after');
    expect(r.content).toMatch(/Skipped 1 table with no valid rows/);
  });

  it('pdf running title survives a title with line breaks', async () => {
    const { ctx } = toolCtx();
    const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} with enough words to fill the page.`);
    const r = await tool('make_pdf').run({ title: 'Line one\nLine two', sections: [{ heading: 'Body', paragraphs: long }] }, ctx);
    expect(r.content).toMatch(/^Saved /);
  });
});
