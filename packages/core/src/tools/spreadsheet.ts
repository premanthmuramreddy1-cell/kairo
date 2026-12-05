import type { Tool } from './types.js';
import { THEME_NAMES, themeFor } from './document.js';
import { isText, need, saveNew } from './util.js';

type Cell = string | number | boolean | null;
interface SheetIn {
  name: string;
  columns: string[];
  rows: Cell[][];
}

// "=SUM(B2:B5)" becomes a live formula; everything else stays a value.
const isFormula = (v: unknown) => typeof v === 'string' && v.startsWith('=');
const toCell = (v: Cell) => (isFormula(v) ? { formula: (v as string).slice(1) } : v);
const isIsoDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

// Picks one number format per column from its values. Mixed or text columns stay General.
function columnFormat(header: string, values: Cell[]): { numFmt?: string; asDate?: boolean } {
  const vals = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (!vals.length) return {};
  if (vals.every(isIsoDate)) return { numFmt: 'd mmm yyyy', asDate: true };
  const numeric = vals.every((v) => typeof v === 'number' || isFormula(v));
  if (!numeric) return {};
  const nums = vals.filter((v): v is number => typeof v === 'number');
  if (/%|percent/i.test(header)) {
    // Fractions (0.25) show as 25%; whole numbers (25) get a literal % sign without scaling.
    return { numFmt: nums.every((n) => Math.abs(n) <= 1) ? '0.0%' : '0.0"%"' };
  }
  return { numFmt: nums.every(Number.isInteger) ? '#,##0' : '#,##0.00' };
}

export const spreadsheetTool: Tool = {
  name: 'make_spreadsheet',
  description:
    'Create a styled .xlsx (trackers, marks, budgets): themed header row, frozen header, auto column widths, number/percent/date formats. Each sheet has column names and rows; a cell starting with "=" is an Excel formula, e.g. "=SUM(B2:B10)". Row 1 is the header, so data starts at row 2.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      theme: {
        type: 'string',
        enum: THEME_NAMES,
        description: 'Colour theme for the header row. Default midnight.',
      },
      sheets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            columns: { type: 'array', items: { type: 'string' } },
            rows: {
              type: 'array',
              items: { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } },
            },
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
    const pal = themeFor(args.theme);
    const argb = (hex: string) => `FF${hex}`;
    const { default: ExcelJS } = await import('exceljs'); // loaded on first spreadsheet only
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Kairo';
    const used = new Set<string>();
    for (const [i, s] of sheets.entries()) {
      need(
        Array.isArray(s?.columns) && s.columns.length && Array.isArray(s.rows),
        `sheet ${i + 1} needs columns and rows`,
      );
      // Excel sheet names: max 31 chars, no []:*?/\ and unique.
      const base =
        (isText(s.name) ? s.name : `Sheet ${i + 1}`)
          .replace(/[[\]:*?/\\]/g, ' ')
          .slice(0, 31)
          .trim() || `Sheet ${i + 1}`;
      let name = base;
      // A new suffix on every clash, trimmed so the name stays within 31 chars.
      for (let k = 2; used.has(name.toLowerCase()); k++)
        name = `${base.slice(0, 30 - String(k).length).trim()} ${k}`;
      used.add(name.toLowerCase());
      const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
      const rows = s.rows.filter(Array.isArray);
      ws.addRow(s.columns.map(String));
      const formats = s.columns.map((h, c) =>
        columnFormat(
          String(h),
          rows.map((r) => r[c]),
        ),
      );
      for (const r of rows) {
        ws.addRow(
          r.map((v, c) =>
            formats[c]?.asDate && isIsoDate(v) ? new Date(`${v}T00:00:00Z`) : toCell(v),
          ),
        );
      }
      formats.forEach((f, c) => {
        if (f.numFmt) ws.getColumn(c + 1).numFmt = f.numFmt;
      });
      const header = ws.getRow(1);
      header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(pal.accent) } };
      header.height = 22;
      rows.forEach((_, i) => {
        const row = ws.getRow(i + 2);
        row.border = { bottom: { style: 'thin', color: { argb: 'FFD0D5DD' } } };
        if (i % 2 === 1)
          row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(pal.tint) } };
      });
      ws.columns.forEach((col, c) => {
        const longest = Math.max(
          ...[s.columns[c], ...rows.map((r) => r[c])].map((v) => String(v ?? '').length),
        );
        col.width = Math.min(Math.max(longest + 2, 10), 60);
      });
    }
    const data = Buffer.from(await wb.xlsx.writeBuffer());
    const check = new ExcelJS.Workbook();
    await check.xlsx.load(data as any);
    need(check.worksheets.length === sheets.length, 'file check failed: sheet count mismatch');
    const saved = saveNew(ctx.outDir, args.title, 'xlsx', data, ctx.versions);
    const rowCount = sheets.reduce((n, s) => n + s.rows.length, 0);
    const summary = `${sheets.length} sheet${sheets.length === 1 ? '' : 's'}, ${rowCount} rows`;
    return {
      content: `Saved ${saved.name} (${summary}). Checked: the file opens.`,
      file: { ...saved, kind: 'xlsx', summary },
    };
  },
};
