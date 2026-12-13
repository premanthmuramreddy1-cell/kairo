import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '@kairo/core';
import { toolCtx } from './helpers';

const tool = TOOLS.find((t) => t.name === 'analyze_data')!;
const CSV = [
  'region,product,units,price,date,note',
  'North,Widget,10,2.5,2024-01-05,',
  'South,Widget,20,2.5,2024-02-10,"has, comma"',
  'North,Gadget,5,10,2024-03-01,',
  'East,Gadget,,10,2024-03-15,"say ""hi"""',
  'South,Gizmo,40,4,2024-04-01,',
].join('\n');

// A chat's attached files live in <chat folder>/.inputs/<name>.
function attach(name: string, data: string | Buffer) {
  const { ctx } = toolCtx();
  mkdirSync(join(ctx.outDir, '.inputs'), { recursive: true });
  writeFileSync(join(ctx.outDir, '.inputs', name), data);
  return ctx;
}
const run = async (ctx: any, args: object) => (await tool.run(args, ctx)).content;

describe('analyze_data: CSV', () => {
  it('reports types, row counts, missing values and numeric stats', async () => {
    const out = await run(attach('sales.csv', CSV), { source: 'sales.csv' });
    expect(out).toContain('5 rows, 6 columns');
    expect(out).toContain(
      '- units (number): 4 values, 1 missing; min 5, max 40, mean 18.75, median 15',
    );
    expect(out).toContain('std 15.47'); // sample std of 10,20,5,40
    expect(out).toContain('- date (date)');
    expect(out).toContain(
      '- region (text): 5 values, 0 missing; 3 distinct; top: North (2), South (2), East (1)',
    );
    expect(out).toContain('has, comma'); // quoted comma kept in one field
    expect(out).toContain('say "hi"');
  });

  it('computes filter, group_by and aggregate exactly', async () => {
    const ctx = attach('sales.csv', CSV);
    const out = await run(ctx, {
      source: 'sales.csv',
      filter: [{ column: 'units', op: '>=', value: 10 }],
      group_by: ['region'],
      aggregate: [{ column: 'units', fn: 'sum' }, { fn: 'count' }],
      sort: { column: 'sum(units)', desc: true },
    });
    expect(out).toContain('3 of 5 rows matched');
    expect(out).toMatch(
      /region \| sum\(units\) \| count\(\*\)\nSouth \| 60 \| 2\nNorth \| 10 \| 1/,
    );
  });

  it('aggregates without grouping, sorts and limits', async () => {
    const ctx = attach('sales.csv', CSV);
    expect(
      await run(ctx, { source: 'sales.csv', aggregate: [{ column: 'price', fn: 'mean' }] }),
    ).toContain('mean(price)\n5.8');
    const top = await run(ctx, {
      source: 'sales.csv',
      sort: { column: 'units', desc: true },
      limit: 2,
    });
    expect(top).toMatch(/South \| Gizmo \| 40[\s\S]*South \| Widget \| 20/);
    expect(top).not.toContain('North | Gadget');
  });

  it('reads TSV and rejects unknown columns, bad ops and other file types', async () => {
    const tsv = attach('t.tsv', 'a\tb\n1\tx\n2\ty');
    expect(await run(tsv, { source: 't.tsv' })).toContain('2 rows, 2 columns');
    await expect(run(tsv, { source: 't.tsv', group_by: ['nope'] })).rejects.toThrow(
      'No column named "nope". Columns: a, b',
    );
    await expect(
      run(tsv, { source: 't.tsv', filter: [{ column: 'a', op: 'like', value: 1 }] }),
    ).rejects.toThrow('filter op');
    await expect(run(attach('x.exe', 'zz'), { source: 'x.exe' })).rejects.toThrow(
      '.csv, .tsv, .xlsx and .pptx',
    );
  });

  it('handles an empty file and caps huge output', async () => {
    expect(await run(attach('e.csv', ''), { source: 'e.csv' })).toContain('(empty)');
    const wide = attach(
      'w.csv',
      `${Array.from({ length: 300 }, (_, i) => `c${i}`).join(',')}\n${'1,'.repeat(299)}1`,
    );
    const out = await run(wide, { source: 'w.csv' });
    expect(out.length).toBeLessThan(13_000);
    expect(out).toContain('+260 more');
  });

  it('never leaves the chat attachments or the home folder', async () => {
    const ctx = attach('a.csv', 'a\n1');
    await expect(run(ctx, { source: '../a.csv' })).rejects.toThrow();
    await expect(run(ctx, { source: '/etc/passwd' })).rejects.toThrow('home folder');
    await expect(run(ctx, { source: '' })).rejects.toThrow('attachment name');
  });
});

describe('analyze_data: XLSX', () => {
  it('describes every sheet and honours the sheet argument', async () => {
    const wb = new ExcelJS.Workbook();
    const a = wb.addWorksheet('Sales');
    a.addRows([
      ['item', 'qty', 'when'],
      ['pen', 3, new Date('2024-05-01')],
      ['ink', 7, new Date('2024-06-01')],
      ['pad', null, new Date('2024-07-01')],
    ]);
    a.getCell('B4').value = { formula: 'B2+B3', result: 10 };
    wb.addWorksheet('Other').addRows([['x'], ['1']]);
    const ctx = attach('book.xlsx', Buffer.from(await wb.xlsx.writeBuffer()));
    const all = await run(ctx, { source: 'book.xlsx' });
    expect(all).toContain('Sheet "Sales": 3 rows, 3 columns');
    expect(all).toContain('Sheet "Other"');
    expect(all).toContain(
      '- qty (number): 3 values, 0 missing; min 3, max 10, mean 6.666666667, median 7',
    );
    expect(all).toContain('- when (date)');
    const one = await run(ctx, {
      source: 'book.xlsx',
      sheet: 'Sales',
      filter: [{ column: 'item', op: 'contains', value: 'p' }],
    });
    expect(one).not.toContain('Other');
    expect(one).toContain('2 of 3 rows matched');
    await expect(run(ctx, { source: 'book.xlsx', sheet: 'Nope' })).rejects.toThrow(
      'No sheet named',
    );
  });
});

describe('analyze_data: PPTX', () => {
  it('lists slide titles, text, tables and notes', async () => {
    const zip = new JSZip();
    const sp = (type: string | undefined, ...ps: string[]) =>
      `<p:sp><p:nvSpPr><p:nvPr>${type ? `<p:ph type="${type}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody>${ps.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
    const slide = (inner: string) =>
      `<?xml version="1.0"?><p:sld><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`;
    const tbl = `<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Q</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Rev</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Q1</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>$5</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame>`;
    zip.file('ppt/slides/slide2.xml', slide(sp('title', 'Results &amp; Plans') + tbl));
    zip.file(
      'ppt/slides/slide1.xml',
      slide(sp('ctrTitle', 'Welcome') + sp(undefined, 'First point', 'Second point')),
    );
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      '<Relationships><Relationship Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    );
    zip.file('ppt/notesSlides/notesSlide1.xml', slide(sp('body', 'Say hello') + sp('sldNum', '1')));
    const ctx = attach('deck.pptx', await zip.generateAsync({ type: 'nodebuffer' }));
    const out = await run(ctx, { source: 'deck.pptx' });
    expect(out).toContain('2 slides');
    expect(out.indexOf('Slide 1: Welcome')).toBeLessThan(out.indexOf('Slide 2: Results & Plans'));
    expect(out).toContain('- First point\n- Second point');
    expect(out).toContain('Notes: Say hello');
    expect(out).not.toContain('Notes: Say hello 1');
    expect(out).toContain('Table:\nQ | Rev\nQ1 | $5');
  });
});
