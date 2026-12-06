import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPreviewServer, lineDiff } from '@kairo/core';
import { tempDir } from './helpers';

describe('lineDiff', () => {
  it('marks added and removed lines with context', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc')).toBe('  a\n- b\n+ B\n  c');
    expect(lineDiff('same', 'same')).toBe('No changes.');
  });

  it('collapses unchanged stretches between distant changes', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    const after = before.replace('line 1\n', 'LINE 1\n').replace('line 18', 'LINE 18');
    const diff = lineDiff(before, after);
    expect(diff).toContain('…');
    expect(diff).not.toContain('line 9');
  });
});

describe('preview server', () => {
  let server: ReturnType<typeof createPreviewServer> | undefined;
  afterEach(() => server?.close());

  it('serves project pages only with its token and never outside the root', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'Todo app'));
    writeFileSync(join(root, 'Todo app', 'index.html'), '<h1>todo</h1>');
    writeFileSync(join(root, 'Todo app', 'app.mjs'), 'export {}');
    server = createPreviewServer(root);
    const url = await server.urlFor(join(root, 'Todo app', 'index.html'));
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/Todo%20app\/index\.html$/);

    const page = await fetch(url);
    expect(await page.text()).toBe('<h1>todo</h1>');
    expect(
      (await fetch(url.replace('index.html', 'app.mjs'))).headers.get('content-type'),
    ).toContain('text/javascript');
    expect((await fetch(url.replace(/\/[0-9a-f]{32}\//, '/wrongtoken/'))).status).toBe(404);
    expect(
      (await fetch(url.replace('Todo%20app/index.html', '..%2F..%2Fetc%2Fhosts'))).status,
    ).toBe(404);
    expect((await fetch(url.replace('index.html', '%E0%A4%A'))).status).toBe(404); // malformed escape must not crash
    await expect(server.urlFor('/etc/hosts')).rejects.toThrow('Only projects Kairo made');
  });

  it('a project\'s link opens only that project, never another one under the same root', async () => {
    const root = tempDir();
    for (const p of ['A', 'B']) {
      mkdirSync(join(root, p));
      writeFileSync(join(root, p, 'index.html'), `<h1>${p}</h1>`);
      writeFileSync(join(root, p, 'secret.txt'), `${p} secret`);
    }
    server = createPreviewServer(root);
    const a = await server.urlFor(join(root, 'A', 'index.html'));
    const b = await server.urlFor(join(root, 'B', 'secret.txt'));
    expect((await fetch(a.replace('A/index.html', 'B/secret.txt'))).status).toBe(404);
    expect(await (await fetch(b)).text()).toBe('B secret');
    expect(await (await fetch(a.replace('index.html', 'secret.txt'))).text()).toBe('A secret');
  });

  it('a loose page saved straight in the root opens only itself', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'B'));
    writeFileSync(join(root, 'B', 'secret.txt'), 'B secret');
    writeFileSync(join(root, 'page.html'), '<h1>loose</h1>');
    server = createPreviewServer(root);
    const url = await server.urlFor(join(root, 'page.html'));
    expect(await (await fetch(url)).text()).toBe('<h1>loose</h1>');
    expect((await fetch(url.replace('page.html', 'B/secret.txt'))).status).toBe(404);
  });

  it('does not follow symlinks out of a project', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'p'));
    symlinkSync('/etc/hosts', join(root, 'p', 'leak.txt'));
    server = createPreviewServer(root);
    const url = await server.urlFor(join(root, 'p', 'leak.txt'));
    expect((await fetch(url)).status).toBe(404);
  });
});
