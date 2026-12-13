import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { inputPath } from '../attachments.js';
import { userFile } from './code.js';
import { untrusted, type Tool } from './types.js';
import { isText, need } from './util.js';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 100_000; // per sheet; the rest is counted as skipped, never silently dropped
const MAX_SLIDES = 200;
const MAX_CHARS = 12_000;
const MAX_COLS_SHOWN = 40;

type Cell = string | number | boolean | Date | null;
interface Table {
  name: string;
  headers: string[];
  rows: Cell[][];
  skipped: number;
}

// ---- Loading ----------------------------------------------------------------

// RFC 4180-ish: quoted fields may hold the delimiter, quotes ("") and newlines.
export function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') ((field += '"'), i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delim) (row.push(field), (field = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

const NUM = /^[-+]?\$?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?([eE][-+]?\d+)?$|^[-+]?\$?\.\d+$/;
function typed(raw: string): Cell {
  const s = raw.trim();
  if (s === '') return null;
  if (NUM.test(s)) return Number(s.replace(/[$,]/g, ''));
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  return s;
}

function tableFrom(name: string, grid: Cell[][]): Table {
  const width = Math.max(0, ...grid.map((r) => r.length));
  const seen = new Map<string, number>();
  const headers = Array.from({ length: width }, (_, i) => {
    const base = String(grid[0]?.[i] ?? '').trim() || `col${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base}_${n}` : base;
  });
  const body = grid.slice(1);
  const rows = body.slice(0, MAX_ROWS).map((r) => headers.map((_, i) => r[i] ?? null));
  return { name, headers, rows, skipped: Math.max(0, body.length - MAX_ROWS) };
}

function excelValue(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.trim() === '' ? null : v;
  const o = v as any;
  if ('result' in o) return excelValue(o.result);
  if (Array.isArray(o.richText)) return o.richText.map((t: any) => t.text).join('') || null;
  if (typeof o.text === 'string') return o.text || null;
  if (typeof o.error === 'string') return null;
  return null;
}

async function loadXlsx(path: string): Promise<Table[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  return wb.worksheets.map((ws) => {
    const grid: Cell[][] = [];
    let total = 0;
    ws.eachRow({ includeEmpty: false }, (row) => {
      total++;
      if (grid.length > MAX_ROWS) return;
      const cells: Cell[] = [];
      row.eachCell({ includeEmpty: true }, (c, col) => (cells[col - 1] = excelValue(c.value)));
      grid.push(Array.from(cells, (c) => c ?? null));
    });
    const t = tableFrom(ws.name, grid);
    t.skipped = Math.max(0, total - 1 - t.rows.length);
    return t;
  });
}

// ---- Analysis ---------------------------------------------------------------

type ColType = 'number' | 'boolean' | 'date' | 'text' | 'empty';
const isoDate = (v: Cell) =>
  v instanceof Date ||
  (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ]|$)/.test(v) && !isNaN(Date.parse(v)));

function typeOf(values: Cell[]): ColType {
  const kinds = new Set(
    values
      .filter((v) => v !== null)
      .map((v) =>
        typeof v === 'number'
          ? 'number'
          : typeof v === 'boolean'
            ? 'boolean'
            : isoDate(v)
              ? 'date'
              : 'text',
      ),
  );
  return kinds.size === 0 ? 'empty' : kinds.size === 1 ? ([...kinds][0] as ColType) : 'text';
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(+n.toPrecision(10)));
const show = (v: Cell): string =>
  v === null
    ? ''
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : typeof v === 'number'
        ? fmt(v)
        : String(v);
const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function numStats(nums: number[]) {
  const s = [...nums].sort((a, b) => a - b);
  const n = s.length;
  const mean = s.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  const std = n > 1 ? Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  return { count: n, min: s[0], max: s[n - 1], mean, median, std };
}

function describeColumn(name: string, values: Cell[]): string {
  const filled = values.filter((v) => v !== null);
  const type = typeOf(values);
  const head = `- ${clip(name)} (${type}): ${filled.length} values, ${values.length - filled.length} missing`;
  if (type === 'number') {
    const s = numStats(filled as number[]);
    return `${head}; min ${fmt(s.min)}, max ${fmt(s.max)}, mean ${fmt(s.mean)}, median ${fmt(s.median)}, std ${fmt(s.std)}`;
  }
  if (type === 'date') {
    const t = filled.map((v) => show(v)).sort();
    return `${head}; ${t[0]} to ${t[t.length - 1]}`;
  }
  if (type === 'empty') return head;
  const counts = new Map<string, number>();
  for (const v of filled) counts.set(show(v), (counts.get(show(v)) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return `${head}; ${counts.size} distinct; top: ${top.map(([k, c]) => `${clip(k, 24)} (${c})`).join(', ')}`;
}

// ---- Operations (computed here, never by the model) -------------------------

const FILTER_OPS = ['=', '!=', '>', '>=', '<', '<=', 'contains', 'is_empty', 'not_empty'] as const;
const AGG_FNS = ['sum', 'mean', 'count', 'min', 'max'] as const;
type Filter = { column: string; op: (typeof FILTER_OPS)[number]; value?: string | number };
type Agg = { column?: string; fn: (typeof AGG_FNS)[number] };

const asNum = (v: Cell) =>
  typeof v === 'number'
    ? v
    : typeof v === 'string' && NUM.test(v.trim())
      ? Number(v.replace(/[$,]/g, ''))
      : NaN;
function cmp(a: Cell, b: Cell) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1; // empties last
  const x = asNum(a);
  const y = asNum(b);
  if (!isNaN(x) && !isNaN(y)) return x - y;
  return show(a).localeCompare(show(b));
}

function matches(v: Cell, f: Filter): boolean {
  if (f.op === 'is_empty') return v === null;
  if (f.op === 'not_empty') return v !== null;
  if (v === null) return f.op === '!=';
  if (f.op === 'contains') return show(v).toLowerCase().includes(String(f.value).toLowerCase());
  const want = typeof f.value === 'number' ? f.value : typed(String(f.value));
  const d = cmp(v, want as Cell);
  const eq =
    typeof v === 'string' || typeof want === 'string'
      ? show(v).toLowerCase() === show(want as Cell).toLowerCase()
      : d === 0;
  switch (f.op) {
    case '=':
      return eq;
    case '!=':
      return !eq;
    case '>':
      return d > 0;
    case '>=':
      return d >= 0;
    case '<':
      return d < 0;
    default:
      return d <= 0;
  }
}

function aggregate(rows: Cell[][], col: number, fn: Agg['fn']): Cell {
  const vals = rows.map((r) => r[col]);
  if (fn === 'count') return col < 0 ? rows.length : vals.filter((v) => v !== null).length;
  const filled = vals.filter((v) => v !== null);
  if (!filled.length) return null;
  if (fn === 'min' || fn === 'max')
    return filled.reduce((a, b) => (cmp(b, a) < 0 === (fn === 'min') ? b : a));
  const nums = filled.map(asNum).filter((n) => !isNaN(n));
  if (!nums.length) return null;
  const sum = nums.reduce((a, b) => a + b, 0);
  return fn === 'sum' ? sum : sum / nums.length;
}

interface Ops {
  group_by?: string[];
  aggregate?: Agg[];
  filter?: Filter[];
  sort?: { column: string; desc?: boolean };
  limit?: number;
}

function runOps(t: Table, ops: Ops): { headers: string[]; rows: Cell[][]; matched: number } {
  const col = (name: unknown) => {
    const i = t.headers.findIndex((h) => h === name);
    need(i >= 0, `No column named "${String(name)}". Columns: ${t.headers.join(', ')}.`);
    return i;
  };
  let rows = t.rows;
  for (const f of ops.filter ?? []) {
    need(f && FILTER_OPS.includes(f.op), `filter op must be one of ${FILTER_OPS.join(', ')}.`);
    need(
      ['is_empty', 'not_empty'].includes(f.op) || f.value !== undefined,
      'A filter needs a value.',
    );
    const i = col(f.column);
    rows = rows.filter((r) => matches(r[i], f));
  }
  const matched = rows.length;
  let headers = t.headers;
  const groups = (ops.group_by ?? []).map(col);
  const aggs =
    ops.aggregate?.length || groups.length
      ? ops.aggregate?.length
        ? ops.aggregate
        : [{ fn: 'count' as const }]
      : [];
  if (aggs.length) {
    for (const a of aggs)
      need(a && AGG_FNS.includes(a.fn), `aggregate fn must be one of ${AGG_FNS.join(', ')}.`);
    const aggCols = aggs.map((a) => (a.column === undefined ? -1 : col(a.column)));
    aggs.forEach((a, k) => need(a.fn === 'count' || aggCols[k] >= 0, `${a.fn} needs a column.`));
    const buckets = new Map<string, Cell[][]>();
    for (const r of rows) {
      const key = JSON.stringify(groups.map((g) => show(r[g])));
      (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(r);
    }
    if (!groups.length && !buckets.size) buckets.set('[]', []);
    headers = [
      ...groups.map((g) => t.headers[g]),
      ...aggs.map((a, k) => `${a.fn}(${aggCols[k] < 0 ? '*' : t.headers[aggCols[k]]})`),
    ];
    rows = [...buckets.values()].map((rs) => [
      ...groups.map((g) => rs[0]?.[g] ?? null),
      ...aggs.map((a, k) => aggregate(rs, aggCols[k], a.fn)),
    ]);
  }
  if (ops.sort) {
    const i = headers.findIndex((h) => h === ops.sort!.column);
    need(i >= 0, `Cannot sort by "${ops.sort.column}". Columns: ${headers.join(', ')}.`);
    const dir = ops.sort.desc ? -1 : 1;
    rows = [...rows].sort((a, b) =>
      a[i] === null || b[i] === null ? cmp(a[i], b[i]) : dir * cmp(a[i], b[i]),
    );
  }
  return { headers, rows, matched };
}

const rowText = (cells: Cell[]) =>
  cells.map((c) => clip(show(c), 60).replace(/\s+/g, ' ')).join(' | ');

function describeTable(t: Table, ops: Ops, sheets: number): string {
  const out: string[] = [
    `## ${sheets > 1 ? `Sheet "${t.name}"` : 'Table'}: ${t.rows.length} rows, ${t.headers.length} columns${t.skipped ? ` (${t.skipped} more rows not loaded)` : ''}`,
  ];
  if (!t.headers.length) return `${out[0]}\n(empty)`;
  out.push(
    `Columns: ${t.headers
      .slice(0, MAX_COLS_SHOWN)
      .map((h) => clip(h))
      .join(
        ' | ',
      )}${t.headers.length > MAX_COLS_SHOWN ? ` … +${t.headers.length - MAX_COLS_SHOWN} more` : ''}`,
  );
  const asked = ops.filter?.length || ops.group_by?.length || ops.aggregate?.length || ops.sort;
  if (!asked) {
    t.headers.slice(0, MAX_COLS_SHOWN).forEach((h, i) =>
      out.push(
        describeColumn(
          h,
          t.rows.map((r) => r[i]),
        ),
      ),
    );
    out.push('First rows:', ...t.rows.slice(0, 5).map(rowText));
  }
  if (asked || ops.limit) {
    const r = runOps(t, ops);
    const limit = Math.min(200, Math.max(1, Math.floor(Number(ops.limit)) || 20));
    out.push(
      `Result (${r.matched} of ${t.rows.length} rows matched${ops.filter?.length ? ' the filter' : ''}; ${r.rows.length} result rows, showing ${Math.min(limit, r.rows.length)}):`,
      r.headers.join(' | '),
      ...r.rows.slice(0, limit).map(rowText),
    );
  }
  return out.join('\n');
}

// ---- PPTX -------------------------------------------------------------------

const unxml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
const paragraphs = (xml: string) =>
  [...xml.matchAll(/<a:p[ >][\s\S]*?<\/a:p>/g)]
    .map((p) =>
      unxml([...p[0].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join('')).trim(),
    )
    .filter(Boolean);
const shapes = (xml: string) =>
  [...xml.matchAll(/<p:sp(?:\s[^>]*)?>[\s\S]*?<\/p:sp>/g)].map((m) => m[0]);

async function loadPptx(path: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(path));
  const slides = Object.keys(zip.files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/g)!.pop()) - Number(b.match(/\d+/g)!.pop()));
  const out = [
    `## Presentation: ${slides.length} slides${slides.length > MAX_SLIDES ? ` (first ${MAX_SLIDES} shown)` : ''}`,
  ];
  for (const [i, file] of slides.slice(0, MAX_SLIDES).entries()) {
    const xml = await zip.file(file)!.async('string');
    const sp = shapes(xml);
    const isTitle = (s: string) => /<p:ph[^>]*type="(title|ctrTitle)"/.test(s);
    const title = sp.filter(isTitle).flatMap(paragraphs).join(' ');
    const body = sp.filter((s) => !isTitle(s)).flatMap(paragraphs);
    out.push(`### Slide ${i + 1}: ${title || '(no title)'}`, ...body.map((b) => `- ${b}`));
    for (const tbl of xml.matchAll(/<a:tbl>[\s\S]*?<\/a:tbl>/g))
      out.push(
        'Table:',
        ...[...tbl[0].matchAll(/<a:tr[ >][\s\S]*?<\/a:tr>/g)].map((tr) =>
          [...tr[0].matchAll(/<a:tc[ >][\s\S]*?<\/a:tc>/g)]
            .map((tc) => paragraphs(tc[0]).join(' '))
            .join(' | '),
        ),
      );
    const rels = await zip
      .file(file.replace('slides/', 'slides/_rels/') + '.rels')
      ?.async('string');
    const notesPath = rels?.match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/)?.[1];
    const notesXml = notesPath
      ? await zip.file(`ppt/notesSlides/${notesPath}`)?.async('string')
      : undefined;
    const notes = notesXml
      ? shapes(notesXml)
          .filter((s) => /<p:ph[^>]*type="body"/.test(s))
          .flatMap(paragraphs)
          .join(' ')
      : '';
    if (notes) out.push(`Notes: ${notes}`);
  }
  return out.join('\n');
}

// ---- Tool -------------------------------------------------------------------

// An attachment name from this chat, or the user's own file by absolute / ~ path (same rules as read_code).
function resolveSource(source: string, outDir: string) {
  return /^[/~]/.test(source) || /^[a-zA-Z]:[\\/]/.test(source)
    ? userFile(source)
    : inputPath(outDir, source);
}

export const analyzeDataTool: Tool = {
  name: 'analyze_data',
  description:
    "Analyze a CSV, TSV, XLSX or PPTX: an attachment name from this chat, or the user's own file (absolute or ~ path). Reports sheets, columns with types, row counts, missing values, numeric stats (min/max/mean/median/std) and top categories; for PPTX, each slide's title, text, tables and notes. Optional operations are computed exactly in code: filter, group_by, aggregate, sort, limit. Always use this instead of estimating numbers yourself.",
  parameters: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'Attachment file name, or absolute / ~ path' },
      sheet: { type: 'string', description: 'XLSX sheet name (default: all sheets)' },
      filter: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            column: { type: 'string' },
            op: { type: 'string', enum: [...FILTER_OPS] },
            value: { type: ['string', 'number'] },
          },
          required: ['column', 'op'],
        },
      },
      group_by: { type: 'array', items: { type: 'string' } },
      aggregate: {
        type: 'array',
        items: {
          type: 'object',
          properties: { column: { type: 'string' }, fn: { type: 'string', enum: [...AGG_FNS] } },
          required: ['fn'],
        },
      },
      sort: {
        type: 'object',
        properties: { column: { type: 'string' }, desc: { type: 'boolean' } },
        required: ['column'],
      },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
    required: ['source'],
  },
  label: (a) =>
    `Analyzing ${String(a?.source ?? 'a file')
      .split(/[\\/]/)
      .pop()}`,
  async run(a, ctx) {
    need(isText(a.source), 'Give the attachment name or a file path.');
    for (const k of ['filter', 'group_by', 'aggregate'] as const)
      need(a[k] === undefined || Array.isArray(a[k]), `${k} must be a list.`);
    need(a.sort === undefined || (a.sort && isText(a.sort.column)), 'sort needs a column.');
    const path = resolveSource(a.source.trim(), ctx.outDir);
    need(existsSync(path) && statSync(path).isFile(), `There is no file at ${a.source}.`);
    need(statSync(path).size <= MAX_BYTES, 'That file is too big to analyze (over 20 MB).');
    const ext = extname(path).toLowerCase();
    let body: string;
    if (ext === '.pptx') body = await loadPptx(path);
    else {
      need(
        ['.csv', '.tsv', '.xlsx'].includes(ext),
        'analyze_data reads .csv, .tsv, .xlsx and .pptx files.',
      );
      let tables: Table[];
      if (ext === '.xlsx') tables = await loadXlsx(path);
      else {
        const grid = parseDelimited(readFileSync(path, 'utf8'), ext === '.tsv' ? '\t' : ',');
        tables = [
          tableFrom(
            'Sheet1',
            grid.map((r) => r.map(typed)),
          ),
        ];
      }
      if (isText(a.sheet)) tables = tables.filter((t) => t.name === a.sheet);
      need(tables.length, `No sheet named "${a.sheet}".`);
      body = tables.map((t) => describeTable(t, a, tables.length)).join('\n\n');
    }
    const text =
      body.length > MAX_CHARS
        ? `${body.slice(0, MAX_CHARS)}\n[output cut at ${MAX_CHARS} characters; narrow it with sheet, filter or limit]`
        : body;
    return { content: untrusted(a.source, text) };
  },
};
