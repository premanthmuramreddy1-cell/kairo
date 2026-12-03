import ExcelJS from 'exceljs';
import type { Tool } from './types.js';
import { isText, need, saveNew } from './util.js';

type Cell = string | number | boolean | null;
interface SheetIn {
  name: string;
  columns: string[];
  rows: Cell[][];
}

// "=SUM(B2:B5)" becomes a live formula; everything else stays a value.
const toCell = (v: Cell) => (typeof v === 'string' && v.startsWith('=') ? { formula: v.slice(1) } : v);

export const spreadsheetTool: Tool = {
  name: 'make_spreadsheet',
  description:
    'Create an .xlsx (trackers, marks, budgets). Each sheet has column names and rows; a cell starting with "=" is an Excel formula, e.g. "=SUM(B2:B10)". Row 1 is the header, so data starts at row 2.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      sheets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            columns: { type: 'array', items: { type: 'string' } },
            rows: { type: 'array', items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } } },
          },
          required: ['name', 'columns', 'rows'],
        },
      },
    },
    required: ['title', 'sheets'],
  },
  label: (a) => `Building spreadsheet “${a.title}”`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const sheets = (Array.isArray(args.sheets) ? args.sheets : []) as SheetIn[];
    need(sheets.length && sheets.length <= 20, 'sheets must have 1-20 entries');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Kairo';
    const used = new Set<string>();
    for (const [i, s] of sheets.entries()) {
      need(Array.isArray(s?.columns) && s.columns.length && Array.isArray(s.rows), `sheet ${i + 1} needs columns and rows`);
      // Excel sheet names: max 31 chars, no []:*?/\ and unique.
      const base = (isText(s.name) ? s.name : `Sheet ${i + 1}`).replace(/[[\]:*?/\\]/g, ' ').slice(0, 31).trim() || `Sheet ${i + 1}`;
      let name = base;
      // A new suffix on every clash, trimmed so the name stays within 31 chars.
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base.slice(0, 30 - String(k).length).trim()} ${k}`;
      used.add(name.toLowerCase());
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.addRow(s.columns.map(String));
      for (const row of s.rows) if (Array.isArray(row)) ws.addRow(row.map(toCell));
      const header = ws.getRow(1);
      header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7C6CFF' } };
      ws.columns.forEach((col, c) => {
        const longest = Math.max(...[s.columns[c], ...s.rows.map((r) => (Array.isArray(r) ? r[c] : ''))].map((v) => String(v ?? '').length));
        col.width = Math.min(Math.max(longest + 2, 10), 60);
      });
    }
    const data = Buffer.from(await wb.xlsx.writeBuffer());
    const check = new ExcelJS.Workbook();
    await check.xlsx.load(data as any);
    need(check.worksheets.length === sheets.length, 'file check failed: sheet count mismatch');
    const saved = saveNew(ctx.outDir, args.title, 'xlsx', data);
    const rows = sheets.reduce((n, s) => n + s.rows.length, 0);
    const summary = `${sheets.length} sheet${sheets.length === 1 ? '' : 's'}, ${rows} rows`;
    return { content: `Saved ${saved.name} (${summary}). Checked: the file opens.`, file: { ...saved, kind: 'xlsx', summary } };
  },
};
