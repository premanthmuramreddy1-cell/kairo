import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import type { Tool } from './types.js';
import { checkSections, sectionSchema } from './document.js';
import { isText, need, saveNew, textList } from './util.js';

// shortcut: built-in Helvetica only covers Latin-1; other characters become "?". Embed a
// Unicode font (fontkit) when notes in other scripts are needed.
export const latin1 = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•·]/g, '-')
    .replace(/[^\n\x20-\x7E\xA0-\xFF]/g, '?');

const A4 = [595.28, 841.89] as const;
const M = 56; // margin
const ACCENT = rgb(0.486, 0.424, 1); // #7C6CFF

export const pdfTool: Tool = {
  name: 'make_pdf',
  description: 'Create a clean PDF (notes, recaps, summaries) with a title and sections of headings, paragraphs, bullets and simple tables.',
  parameters: {
    type: 'object',
    properties: { title: { type: 'string' }, sections: sectionSchema },
    required: ['title', 'sections'],
  },
  label: (a) => `Making PDF “${a.title}”`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const sections = checkSections(args.sections);
    const doc = await PDFDocument.create();
    doc.setTitle(latin1(args.title));
    doc.setCreator('Kairo');
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    let page: PDFPage = doc.addPage([...A4]);
    let y = A4[1] - M;
    const width = A4[0] - 2 * M;

    // Writes wrapped text, adding pages as needed.
    const write = (raw: string, font: PDFFont, size: number, indent = 0, gapAfter = 6, color = rgb(0.08, 0.08, 0.11)) => {
      const words = latin1(raw).split(/\s+/);
      let line = '';
      const flush = () => {
        if (y < M + size) {
          page = doc.addPage([...A4]);
          y = A4[1] - M;
        }
        page.drawText(line, { x: M + indent, y: y - size, size, font, color });
        y -= size * 1.45;
        line = '';
      };
      for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (font.widthOfTextAtSize(next, size) > width - indent && line) {
          flush();
          line = w;
        } else line = next;
      }
      if (line) flush();
      y -= gapAfter;
    };

    write(args.title, bold, 24, 0, 4);
    page.drawRectangle({ x: M, y: y - 2, width: 48, height: 3, color: ACCENT });
    y -= 18;
    for (const s of sections) {
      if (isText(s.heading)) write(s.heading, bold, 15, 0, 4);
      for (const p of textList(s.paragraphs)) write(p, regular, 11, 0, 8);
      for (const b of textList(s.bullets)) write(`-  ${b}`, regular, 11, 10, 3);
      if (Array.isArray(s.table)) for (const [i, row] of s.table.entries()) write(row.map(String).join('   |   '), i ? regular : bold, 10, 0, 2);
      y -= 8;
    }
    const pages = doc.getPageCount();
    doc.getPages().forEach((p, i) => p.drawText(`${i + 1} / ${pages}`, { x: A4[0] - M - 30, y: 28, size: 9, font: regular, color: rgb(0.45, 0.45, 0.5) }));

    const data = await doc.save();
    need((await PDFDocument.load(data)).getPageCount() === pages, 'file check failed: page count mismatch');
    const saved = saveNew(ctx.outDir, args.title, 'pdf', data);
    const summary = `${pages} page${pages === 1 ? '' : 's'}`;
    return { content: `Saved ${saved.name} (${summary}). Checked: the file opens.`, file: { ...saved, kind: 'pdf', summary } };
  },
};
