import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { documentTool } from './document.js';
import { pdfTool } from './pdf.js';
import { presentationTool } from './presentation.js';
import { spreadsheetTool } from './spreadsheet.js';

// Builds one tiny file per kind in a throwaway folder so the first real request does not pay for
// cold library start-up (pptxgenjs, docx, pdf-lib, exceljs). Never throws; returns ms per tool.
export async function prewarm(): Promise<Record<string, number>> {
  const dir = mkdtempSync(join(tmpdir(), 'kairo-warm-'));
  const ctx = {
    outDir: dir,
    emit: () => {},
    plan: [],
    fetch: (() => Promise.reject(new Error('prewarm makes no requests'))) as typeof fetch,
  };
  const jobs: [string, () => Promise<unknown>][] = [
    ['make_pdf', () => pdfTool.run({ title: 'w', sections: [{ heading: 'w', paragraphs: ['w'], bullets: ['w'], table: [['a'], ['b']] }] }, ctx)],
    ['make_document', () => documentTool.run({ title: 'w', sections: [{ heading: 'w', paragraphs: ['w'], bullets: ['w'], table: [['a'], ['b']] }] }, ctx)],
    ['make_presentation', () => presentationTool.run({ title: 'w', slides: [{ layout: 'title', title: 'w' }, { layout: 'bullets', title: 'w', bullets: ['w'] }] }, ctx)],
    ['make_spreadsheet', () => spreadsheetTool.run({ title: 'w', sheets: [{ name: 'w', columns: ['a'], rows: [[1]] }] }, ctx)],
  ];
  const ms: Record<string, number> = {};
  // One at a time: warming is background work and must not compete with a real request for the CPU.
  for (const [name, job] of jobs) {
    const t = performance.now();
    try {
      await job();
    } catch {
      // a failed warm-up only means the first real call is cold
    }
    ms[name] = Math.round(performance.now() - t);
  }
  rmSync(dir, { recursive: true, force: true });
  return ms;
}
