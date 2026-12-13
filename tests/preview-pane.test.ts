import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPreviewServer } from '@kairo/core';
import { tempDir } from './helpers';

describe('preview pane', () => {
  it('serves a PDF with the PDF content type so the browser viewer opens it', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'chat'));
    writeFileSync(join(root, 'chat', 'report.pdf'), '%PDF-1.4\n');
    const server = createPreviewServer(root);
    try {
      const res = await fetch(await server.urlFor(join(root, 'chat', 'report.pdf')));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/pdf/);
    } finally {
      await server.close();
    }
  });

  const ui = (f: string) => readFileSync(join(__dirname, '..', 'packages/ui/src', f), 'utf8');

  it('offers Preview on pdf cards and on any card with a preview page', () => {
    const card = ui('components/FileCard.tsx');
    expect(card).toMatch(/canPreview = Boolean\(onPreview\) && \(Boolean\(file\.preview\) \|\| file\.kind === 'pdf'\)/);
    expect(card).toContain('{canPreview && (');
  });

  it('opens a pdf by its own path and any other card by its preview page', () => {
    const pane = ui('components/PreviewPane.tsx');
    expect(pane).toContain('project.preview ?? project.path');
    expect(pane).toContain("project.kind === 'pdf'");
  });

  it('keeps the slide-in from making the app scroll', () => {
    const css = ui('styles.css');
    const tail = css.slice(css.indexOf('/* U2: preview pane containment'));
    expect(tail).toMatch(/\.app \{ overflow: clip; \}/);
    expect(tail).toMatch(/\.file-meta \{ flex: 1 1 12rem; \}/);
  });
});
