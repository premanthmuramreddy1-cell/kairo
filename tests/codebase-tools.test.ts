import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '@kairo/core';
import { tempDir, toolCtx } from './helpers';

const list = TOOLS.find((t) => t.name === 'list_files')!;
const search = TOOLS.find((t) => t.name === 'search_code')!;

function project() {
  const { ctx } = toolCtx();
  const w = (p: string, text: string) => {
    mkdirSync(join(ctx.outDir, p, '..'), { recursive: true });
    writeFileSync(join(ctx.outDir, p), text);
  };
  w('app/src/main.ts', 'import x from "y";\nexport const TODO_ITEM = 1;\n// todo: later\n');
  w('app/src/util.ts', 'export function add(a, b) { return a + b; }\n');
  w('app/README.md', '# App\nTodo list app\n');
  w('app/node_modules/dep/index.js', 'TODO_ITEM in a dependency\n');
  w('app/dist/out.js', 'TODO_ITEM built\n');
  w('app/.git/config', 'TODO_ITEM secret\n');
  w('app/image.bin', 'TODO_ITEM\u0000binary');
  return ctx;
}

describe('list_files', () => {
  it('shows a tree with sizes and skips node_modules, dist and hidden folders', async () => {
    const out = (await list.run({ path: 'app' }, project())).content;
    expect(out).toContain('src/\n  main.ts (');
    expect(out).toContain('README.md (');
    expect(out).toMatch(/util\.ts \(\d+ B\)/);
    for (const hidden of ['node_modules', 'dist', '.git']) expect(out).not.toContain(hidden);
  });

  it('respects the depth limit', async () => {
    const ctx = project();
    expect((await list.run({ path: 'app', depth: 1 }, ctx)).content).not.toContain('main.ts');
    expect((await list.run({ path: 'app', depth: 2 }, ctx)).content).toContain('main.ts');
  });

  it('lists the whole workspace by default and rejects escapes and missing folders', async () => {
    const ctx = project();
    expect((await list.run({}, ctx)).content).toContain('app/');
    await expect(list.run({ path: '../outside' }, ctx)).rejects.toThrow('inside the workspace');
    await expect(list.run({ path: 'nope' }, ctx)).rejects.toThrow('no folder');
    await expect(list.run({ path: '/etc' }, ctx)).rejects.toThrow('home folder');
  });

  it('does not follow links out of the workspace', async () => {
    const ctx = project();
    const outside = tempDir();
    writeFileSync(join(outside, 'secret.txt'), 'TODO_ITEM');
    symlinkSync(outside, join(ctx.outDir, 'app', 'link'));
    expect((await list.run({ path: 'app' }, ctx)).content).not.toContain('secret.txt');
    expect((await search.run({ pattern: 'TODO_ITEM', path: 'app' }, ctx)).content).not.toContain(
      'secret',
    );
    await expect(list.run({ path: 'app/link' }, ctx)).rejects.toThrow('link');
  });
});

describe('search_code', () => {
  it('returns path:line: snippet for plain text and skips ignored and binary files', async () => {
    const out = (await search.run({ pattern: 'TODO_ITEM', path: 'app' }, project())).content;
    expect(out).toContain('src/main.ts:2: export const TODO_ITEM = 1;');
    for (const bad of ['node_modules', 'dist', '.git', 'image.bin']) expect(out).not.toContain(bad);
  });

  it('treats plain text literally, supports regex and ignore_case', async () => {
    const ctx = project();
    expect((await search.run({ pattern: 'a + b;', path: 'app' }, ctx)).content).not.toContain(
      'No matches',
    );
    expect((await search.run({ pattern: 'add\\(', path: 'app' }, ctx)).content).toContain(
      'No matches',
    );
    expect(
      (await search.run({ pattern: 'function \\w+\\(a', path: 'app', regex: true }, ctx)).content,
    ).toContain('util.ts:1');
    expect(
      (await search.run({ pattern: 'todo', path: 'app', ignore_case: true }, ctx)).content,
    ).toMatch(/main\.ts:2[\s\S]*main\.ts:3/);
  });

  it('caps results and says so', async () => {
    const ctx = project();
    writeFileSync(join(ctx.outDir, 'many.txt'), 'hit\n'.repeat(30));
    const out = (await search.run({ pattern: 'hit', max_results: 5 }, ctx)).content;
    expect(out.match(/many\.txt:\d+/g)).toHaveLength(5);
    expect(out).toContain('stopped at 5 results');
  });

  it('validates input', async () => {
    const ctx = project();
    await expect(search.run({ pattern: '' }, ctx)).rejects.toThrow('search for');
    await expect(search.run({ pattern: '(', regex: true }, ctx)).rejects.toThrow(
      'not a valid regular expression',
    );
    await expect(search.run({ pattern: 'x', path: '../..' }, ctx)).rejects.toThrow(
      'inside the workspace',
    );
  });
});
