import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { TOOLS, checkSlides } from '@kairo/core';
import { toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

const sixSlides = [
  { layout: 'title', title: 'Photosynthesis', subtitle: 'How plants eat light' },
  {
    layout: 'bullets',
    title: 'What it is',
    bullets: ['Light → chemical energy', 'Happens in chloroplasts'],
    notes: 'Intro',
  },
  {
    layout: 'two-column',
    title: 'Two stages',
    leftHeading: 'Light reactions',
    left: ['Thylakoids', 'Make ATP'],
    rightHeading: 'Calvin cycle',
    right: ['Stroma', 'Fixes CO₂'],
  },
  {
    layout: 'big-stat',
    title: 'Oxygen from oceans',
    stat: '50%',
    caption: 'Phytoplankton make about half of Earth’s oxygen',
  },
  { layout: 'section', title: 'Why it matters' },
  { layout: 'bullets', title: 'Recap', bullets: ['6CO₂ + 6H₂O → C₆H₁₂O₆ + 6O₂'] },
];

describe('make_presentation', () => {
  it('writes a 6-slide deck, re-opens it and returns a file card', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_presentation').run(
      { title: 'Photosynthesis', slides: sixSlides },
      ctx,
    );
    expect(r.file).toMatchObject({
      kind: 'pptx',
      name: 'Photosynthesis.pptx',
      summary: '6 slides, dark theme',
    });
    const zip = await JSZip.loadAsync(readFileSync(r.file!.path));
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides).toHaveLength(6);
    expect(await zip.file('ppt/slides/slide4.xml')!.async('string')).toContain('50%');
  });

  it('never overwrites: a second deck with the same title gets a new name', async () => {
    const { ctx } = toolCtx();
    await tool('make_presentation').run({ title: 'Deck', slides: sixSlides.slice(0, 1) }, ctx);
    const r = await tool('make_presentation').run(
      { title: 'Deck', slides: sixSlides.slice(0, 1) },
      ctx,
    );
    expect(r.file!.name).toBe('Deck (2).pptx');
  });

  it('rejects overflowing slides with every problem listed at once', async () => {
    const { problems } = checkSlides([
      { layout: 'bullets', title: 'Too much', bullets: Array(8).fill('point') },
      { layout: 'big-stat', title: 'x'.repeat(100) },
      { layout: 'nope', title: 'Bad' },
    ]);
    expect(problems).toEqual([
      'slide 1: bullets has 8 items, keep it to 6',
      'slide 2: title over 90 characters',
      'slide 2: big-stat needs a stat like "70%"',
      'slide 3: layout must be one of title, section, bullets, two-column, big-stat, image, quote, timeline, chart, sources, kpi, cards',
    ]);
    const { ctx } = toolCtx();
    await expect(tool('make_presentation').run({ title: 'x', slides: [] }, ctx)).rejects.toThrow(
      'use 1-20 slides',
    );
  });
});

describe('make_document / make_pdf / make_spreadsheet', () => {
  const sections = [
    {
      heading: 'Normal forms',
      paragraphs: ['1NF removes repeating groups — “atomic” values.'],
      bullets: ['2NF', '3NF'],
    },
    {
      heading: 'Table',
      table: [
        ['Form', 'Rule'],
        ['1NF', 'Atomic'],
        ['BCNF', 'Every determinant is a key'],
      ],
    },
  ];

  it('writes a .docx containing the content', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_document').run({ title: 'DBMS Notes', sections }, ctx);
    const xml = await (
      await JSZip.loadAsync(readFileSync(r.file!.path))
    )
      .file('word/document.xml')!
      .async('string');
    expect(xml).toContain('Every determinant is a key');
    expect(r.file!.summary).toBe('2 sections');
  });

  it('writes a PDF that re-opens, wrapping long text across pages', async () => {
    const { ctx } = toolCtx();
    const long = [
      {
        heading: 'Long',
        paragraphs: Array(60).fill(
          'A sentence about relational databases that wraps across lines. ',
        ),
      },
    ];
    const r = await tool('make_pdf').run(
      { title: 'Recap – “smart” quotes ✓', sections: long },
      ctx,
    );
    const pdf = await PDFDocument.load(readFileSync(r.file!.path));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(r.file!.summary).toMatch(/pages$/);
  });

  it('writes an .xlsx with live formulas and a styled header', async () => {
    const { ctx } = toolCtx();
    const r = await tool('make_spreadsheet').run(
      {
        title: 'Budget',
        sheets: [
          {
            name: 'May/June',
            columns: ['Item', 'Cost'],
            rows: [
              ['Rent', 500],
              ['Food', 200],
              ['Total', '=SUM(B2:B3)'],
            ],
          },
        ],
      },
      ctx,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.file!.path);
    const ws = wb.worksheets[0];
    expect(ws.name).toBe('May June'); // "/" is not allowed in sheet names
    expect((ws.getCell('B4').value as any).formula).toBe('SUM(B2:B3)');
    expect(ws.getRow(1).font?.bold).toBe(true);
  });

  it('gives clashing sheet names a fresh number instead of looping forever', async () => {
    const { ctx } = toolCtx();
    const long = 'A'.repeat(28);
    const sheet = (name: string) => ({ name, columns: ['x'], rows: [[1]] });
    // The old loop kept producing the taken "AAA… 3" for the third sheet and froze.
    const r = await tool('make_spreadsheet').run(
      { title: 'Clash', sheets: [sheet(long), sheet(`${long} 3`), sheet(long), sheet(long)] },
      ctx,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.file!.path);
    const names = wb.worksheets.map((w) => w.name);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(4);
    expect(names.every((n) => n.length <= 31)).toBe(true);
  });

  it('rejects empty sections and missing sheets', async () => {
    const { ctx } = toolCtx();
    await expect(tool('make_document').run({ title: 'x', sections: [] }, ctx)).rejects.toThrow(
      'non-empty',
    );
    await expect(tool('make_spreadsheet').run({ title: 'x', sheets: [] }, ctx)).rejects.toThrow(
      '1-20',
    );
  });
});
