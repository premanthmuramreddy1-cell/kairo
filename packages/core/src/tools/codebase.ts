import { readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { inWorkspace, userFile } from './code.js';
import { untrusted, type Tool, type ToolContext } from './types.js';
import { isText, need } from './util.js';

const SKIP = new Set(['node_modules', 'dist', '__pycache__']); // plus anything starting with "."
const MAX_FILE_BYTES = 200 * 1024;
const MAX_SCANNED = 5_000;
const MAX_LINE = 400; // longer lines are cut before matching and showing
const MAX_CHARS = 12_000;

// Same rules as read_code: the chat workspace by relative path, or the user's own folder (absolute or ~, home only, no hidden).
function rootDir(ctx: ToolContext, path: unknown) {
  const p = isText(path) ? path.trim() : '.';
  const full =
    p === '.' || p === './'
      ? ctx.outDir
      : /^[/~]/.test(p) || isAbsolute(p)
        ? userFile(p)
        : inWorkspace(ctx, p);
  need(statSync(full, { throwIfNoEntry: false })?.isDirectory(), `There is no folder at ${p}.`);
  return full;
}

const skipped = (name: string) => name.startsWith('.') || SKIP.has(name);
const entries = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((d) => !skipped(d.name) && !d.isSymbolicLink()) // a link may lead outside the allowed folder
    .sort(
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    );

const size = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;
const cap = (s: string) =>
  s.length > MAX_CHARS
    ? `${s.slice(0, MAX_CHARS)}\n[output cut at ${MAX_CHARS} characters; use a smaller folder or depth]`
    : s;
const count = (v: unknown, dflt: number, max: number) =>
  Math.min(max, Math.max(1, Math.floor(Number(v)) || dflt));

export const listFilesTool: Tool = {
  name: 'list_files',
  description:
    'Show the tree of a folder with file sizes: a workspace folder like "Todo app", or the user\'s own folder by absolute or ~ path (home folder only, no hidden). Skips node_modules, dist and hidden files. Read-only.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Folder (default: the whole workspace)' },
      depth: {
        type: 'integer',
        minimum: 1,
        maximum: 8,
        description: 'How many levels down (default 3)',
      },
    },
  },
  label: (a) =>
    `Listing ${String(a?.path ?? 'the workspace')
      .split(/[\\/]/)
      .pop()}`,
  async run(a, ctx) {
    const root = rootDir(ctx, a.path);
    const depth = count(a.depth, 3, 8);
    const lines: string[] = [];
    let budget = 2_000; // entries
    const walk = (dir: string, level: number) => {
      for (const d of entries(dir)) {
        if (budget-- <= 0) return;
        const full = join(dir, d.name);
        const pad = '  '.repeat(level);
        if (d.isDirectory()) {
          lines.push(`${pad}${d.name}/`);
          if (level + 1 < depth) walk(full, level + 1);
        } else lines.push(`${pad}${d.name} (${size(statSync(full).size)})`);
      }
    };
    walk(root, 0);
    if (budget <= 0)
      lines.push('[list cut at 2000 entries; give a deeper path or a smaller depth]');
    return { content: untrusted(String(a.path ?? '.'), cap(lines.join('\n') || '(empty folder)')) };
  },
};

export const searchCodeTool: Tool = {
  name: 'search_code',
  description:
    "Search text files in a folder for a word or regular expression; returns path:line: snippet. Folder is a workspace folder or the user's own (absolute or ~ path, home only, no hidden). Skips node_modules, dist, hidden and binary files. Read-only.",
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string' },
      path: { type: 'string', description: 'Folder (default: the whole workspace)' },
      regex: {
        type: 'boolean',
        description: 'Treat pattern as a regular expression (default: plain text)',
      },
      ignore_case: { type: 'boolean' },
      max_results: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50' },
    },
    required: ['pattern'],
  },
  label: (a) => `Searching for “${String(a?.pattern ?? '').slice(0, 40)}”`,
  async run(a, ctx) {
    need(isText(a.pattern), 'Give something to search for.');
    need(a.pattern.length <= 200, 'That search pattern is too long.');
    const root = rootDir(ctx, a.path);
    const max = count(a.max_results, 50, 200);
    let re: RegExp;
    try {
      re = new RegExp(
        a.regex ? a.pattern : a.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        a.ignore_case ? 'i' : '',
      );
    } catch (e: any) {
      throw new Error(`That is not a valid regular expression: ${e.message}`);
    }
    const hits: string[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
      for (const d of entries(dir)) {
        if (hits.length >= max || scanned >= MAX_SCANNED) return;
        const full = join(dir, d.name);
        if (d.isDirectory()) {
          walk(full);
          continue;
        }
        if (statSync(full).size > MAX_FILE_BYTES) continue;
        scanned++;
        const text = readFileSync(full, 'utf8');
        if (text.includes('\u0000')) continue;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].slice(0, MAX_LINE);
          if (!re.test(line)) continue;
          if (hits.length >= max) return;
          hits.push(`${relative(root, full).split(sep).join('/')}:${i + 1}: ${line.trim()}`);
        }
      }
    };
    walk(root);
    const note =
      hits.length >= max
        ? `\n[stopped at ${max} results; narrow the pattern or folder]`
        : scanned >= MAX_SCANNED
          ? `\n[stopped after scanning ${MAX_SCANNED} files]`
          : '';
    return {
      content: untrusted(String(a.path ?? '.'), cap(hits.join('\n') || 'No matches.') + note),
    };
  },
};
