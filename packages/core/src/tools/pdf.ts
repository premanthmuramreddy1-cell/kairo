import { findImage } from './web.js';
import { loadImages } from './document.js';
import { pdfHtml, type RichSection } from './pdf-html.js';
import {
  PDFDocument,
  rgb,
  StandardFonts,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import type { Tool } from './types.js';
import {
  checkSections,
  loadSectionImages,
  sectionSchema,
  tableRows,
  themeFor,
  THEME_NAMES,
  type SectionIn,
} from './document.js';
import { isText, need, saveNew, textList } from './util.js';

// The built-in fonts use WinAnsi: Latin-1 plus these extra characters. Everything else needs a plain-text stand-in.
const WIN_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const SYMBOLS: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '…': '...',
  '–': '-',
  '—': '--',
  '•': '-',
  '\t': ' ',
  '\r': '',
  '→': '->',
  '←': '<-',
  '↔': '<->',
  '⇒': '=>',
  '⇐': '<=',
  '⇔': '<=>',
  '➔': '->',
  '≤': '<=',
  '≥': '>=',
  '≠': '!=',
  '≈': '~',
  '∞': 'inf',
  α: 'alpha',
  β: 'beta',
  γ: 'gamma',
  δ: 'delta',
  Δ: 'Delta',
  θ: 'theta',
  λ: 'lambda',
  μ: 'mu',
  π: 'pi',
  Π: 'Pi',
  σ: 'sigma',
  Σ: 'sigma',
  ω: 'omega',
  Ω: 'Omega',
  '⁰': '^0',
  '⁴': '^4',
  '⁵': '^5',
  '⁶': '^6',
  '⁷': '^7',
  '⁸': '^8',
  '⁹': '^9',
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
};
const SYMBOL_RE = new RegExp(`[${Object.keys(SYMBOLS).join('')}]`, 'gu');

// Maps text to what the built-in fonts can show; returns the distinct characters that had to become "?".
export function toPdfText(s: string): { text: string; lost: string[] } {
  const lost: string[] = [];
  let text = '';
  for (const ch of s.replace(SYMBOL_RE, (c) => SYMBOLS[c])) {
    if (ch === '\n' || /[\x20-\x7E\xA0-\xFF]/.test(ch) || WIN_EXTRA.has(ch)) text += ch;
    else {
      text += '?';
      lost.push(ch);
    }
  }
  return { text, lost };
}
export const latin1 = (s: string) => toPdfText(s).text;

const A4 = [595.28, 841.89] as const;
const M = 56; // margin
const BAND = 150; // cover band height
const hex = (h: string) => {
  const n = parseInt(h, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};
const INK = hex('1F2328');
const MUTED = hex('5F6670');
const GRID = rgb(0.82, 0.84, 0.87);
const WHITE = rgb(1, 1, 1);

// Greedy word wrap; a single word wider than the line is split by character.
export function wrapText(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = [];
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= maxW;
  for (const para of text.split('\n')) {
    let cur = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${word}` : word;
      if (fits(next)) {
        cur = next;
        continue;
      }
      if (cur) out.push(cur);
      cur = '';
      for (const ch of word) {
        if (cur && !fits(cur + ch)) {
          out.push(cur);
          cur = ch;
        } else cur += ch;
      }
    }
    out.push(cur);
  }
  return out;
}

// One line cut to maxW, ending in '…' when it had to be shortened.
export function fitLine(text: string, font: PDFFont, size: number, maxW: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxW) return text;
  let s = text;
  while (s && font.widthOfTextAtSize(`${s}…`, size) > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

// Wrapped lines capped at maxLines; the overflow is folded into the last line and cut with '…'.
export function clampLines(
  text: string,
  font: PDFFont,
  size: number,
  maxW: number,
  maxLines: number,
): string[] {
  const lines = wrapText(text, font, size, maxW);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = fitLine(lines.slice(maxLines - 1).join(' '), font, size, maxW);
  return kept;
}

export const pdfTool: Tool = {
  name: 'make_pdf',
  description:
    'Create a styled PDF (notes, recaps, summaries): cover band with title and date, themed headings, paragraphs, bullets, real tables, callout boxes, images with captions, and a numbered References section from sources.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      subtitle: { type: 'string' },
      cover: { type: 'object', properties: { query: { type: 'string' } }, description: 'Picture for the cover: what to show' },
      theme: { type: 'string', enum: THEME_NAMES, description: 'Colour theme. Default midnight.' },
      sections: {
        ...sectionSchema,
        items: {
          ...sectionSchema.items,
          properties: {
            ...sectionSchema.items.properties,
            stats: {
              type: 'array',
              description: 'Up to 4 headline numbers shown as a strip',
              items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } } },
            },
            chart: {
              type: 'object',
              description: 'A bar chart',
              properties: { title: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } }, values: { type: 'array', items: { type: 'number' } } },
            },
          },
        },
      },
      sources: {
        type: 'array',
        items: { type: 'string' },
        description: 'Numbered References section. Cite as [n] in the text.',
      },
    },
    required: ['title', 'sections'],
  },
  label: (a) => `Making PDF “${a.title}”`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const sections: SectionIn[] = checkSections(args.sections);
    const pal = themeFor(args.theme);
    const accent = hex(pal.accent);
    const tint = hex(pal.tint);
    const { images, skipped } = await loadSectionImages(sections, ctx);
    const refs = textList(args.sources).map((r) => r.replace(/^\[\d+\]\s*/, '')); // the list adds its own [n]

    // The desktop app lays the page out as real HTML: cards, charts, any script or language.
    if (ctx.printPdf) {
      // A picture for the cover page, when one can be found quickly.
      const used = new Set<string>(sections.flatMap((s: { image?: { url?: string } }) => (s.image?.url ? [s.image.url] : [])));
        const cover = isText(args.cover?.query) ? await findImage(ctx, args.cover.query, used, true) : undefined;
      const coverPic = cover ? (await loadImages([cover.url], ctx)).pics.get(cover.url) : undefined;
      const html = pdfHtml({
        cover: coverPic,
        title: args.title,
        subtitle: isText(args.subtitle) ? args.subtitle : undefined,
        palette: pal,
        sections: sections as RichSection[],
        images,
        refs,
        date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      });
      const printed = await ctx.printPdf(html).catch(() => undefined); // the drawn version below still works
      if (printed) {
        const count = (await PDFDocument.load(printed)).getPageCount();
        const saved = saveNew(ctx.outDir, args.title, 'pdf', printed, ctx.versions);
        const summary = `${count} page${count === 1 ? '' : 's'}`;
        const note = skipped.length ? ` Skipped ${skipped.length} image(s) that could not be loaded.` : '';
        return {
          content: `Saved ${saved.name} (${summary}). Checked: the file opens.${note}`,
          file: { ...saved, kind: 'pdf' as const, summary, preview: saved.path },
        };
      }
    }

    const lost = new Set<string>();
    const t = (s: string) => {
      const r = toPdfText(s);
      r.lost.forEach((c) => lost.add(c));
      return r.text;
    };

    const doc = await PDFDocument.create();
    doc.setTitle(t(args.title));
    doc.setCreator('Kairo');
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
    const width = A4[0] - 2 * M;
    const runTitle = fitLine(t(args.title).replace(/\s+/g, ' '), regular, 8.5, width);
    let page: PDFPage = doc.addPage([...A4]);
    let y = A4[1] - M;
    let skippedGif = 0;
    let skippedTables = 0;

    // Starts a page; pages after the first repeat a small running title.
    const newPage = () => {
      page = doc.addPage([...A4]);
      y = A4[1] - M;
      page.drawText(runTitle, { x: M, y: A4[1] - 32, size: 8.5, font: regular, color: MUTED });
    };
    const ensure = (h: number) => {
      if (y - h < M) newPage();
    };

    // Writes wrapped text at the current position.
    const write = (
      raw: string,
      font: PDFFont,
      size: number,
      color = INK,
      indent = 0,
      gapAfter = 6,
    ) => {
      for (const ln of wrapText(t(raw), font, size, width - indent)) {
        ensure(size * 1.45);
        if (ln) page.drawText(ln, { x: M + indent, y: y - size, size, font, color });
        y -= size * 1.45;
      }
      y -= gapAfter;
    };

    // Cover band: accent block with the title in white. Titles over three lines shrink to 18pt; the title is capped at
    // 4 lines and the subtitle at 2, so the band never grows past about 45% of the page.
    const sub = [
      isText(args.subtitle) ? args.subtitle.trim() : '',
      new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    ]
      .filter(Boolean)
      .join('  ·  ');
    const titleSize = wrapText(t(args.title), bold, 24, width).length > 3 ? 18 : 24;
    const titleLines = clampLines(t(args.title), bold, titleSize, width, 4);
    const subLines = clampLines(t(sub), regular, 12, width, 2);
    const bandH = Math.max(
      BAND,
      48 + titleLines.length * titleSize * 1.45 + 4 + subLines.length * 12 * 1.45 + 24,
    );
    page.drawRectangle({ x: 0, y: A4[1] - bandH, width: A4[0], height: bandH, color: accent });
    y = A4[1] - 48;
    for (const ln of titleLines) {
      page.drawText(ln, { x: M, y: y - titleSize, size: titleSize, font: bold, color: WHITE });
      y -= titleSize * 1.45;
    }
    y -= 4;
    for (const ln of subLines) {
      page.drawText(ln, { x: M, y: y - 12, size: 12, font: regular, color: tint });
      y -= 12 * 1.45;
    }
    y = A4[1] - bandH - 28;

    // Callout: tinted box with an accent bar on the left.
    const callout = (text: string) => {
      const pad = 10;
      const lines = wrapText(t(text), regular, 11, width - 2 * pad - 14);
      const h = lines.length * 11 * 1.45 + 2 * pad;
      ensure(h);
      page.drawRectangle({ x: M, y: y - h, width, height: h, color: tint });
      page.drawRectangle({ x: M, y: y - h, width: 3.5, height: h, color: accent });
      lines.forEach((ln, i) =>
        page.drawText(ln, {
          x: M + pad + 10,
          y: y - pad - 11 * (i + 1) - 1.5 * i,
          size: 11,
          font: regular,
          color: INK,
        }),
      );
      y -= h + 10;
    };

    // Table: header row in accent, zebra rows, grid lines; the header repeats after a page break.
    const table = (rows: string[][]) => {
      if (!rows.length) return;
      const cols = Math.max(...rows.map((r) => r.length));
      const colW = width / cols;
      const pad = 5;
      const lh = 13;
      const drawRow = (cells: string[], header: boolean, zebra: boolean) => {
        const font = header ? bold : regular;
        const lines = Array.from({ length: cols }, (_, c) =>
          wrapText(t(String(cells[c] ?? '')), font, 10, colW - 2 * pad),
        );
        const h = Math.max(...lines.map((l) => l.length)) * lh + 2 * pad;
        if (y - h < M) {
          newPage();
          if (!header && headerRow) drawRow(headerRow, true, false);
        }
        const top = y;
        lines.forEach((cellLines, c) => {
          const x = M + c * colW;
          page.drawRectangle({
            x,
            y: top - h,
            width: colW,
            height: h,
            color: header ? accent : zebra ? tint : WHITE,
            borderColor: GRID,
            borderWidth: 0.5,
          });
          cellLines.forEach((ln, i) =>
            page.drawText(ln, {
              x: x + pad,
              y: top - pad - lh * (i + 1) + 3,
              size: 10,
              font,
              color: header ? WHITE : INK,
            }),
          );
        });
        y = top - h;
      };
      const headerRow = rows[0];
      drawRow(headerRow, true, false);
      rows.slice(1).forEach((r, i) => drawRow(r, false, i % 2 === 1));
      y -= 12;
    };

    for (const s of sections) {
      if (isText(s.heading)) {
        y -= 6;
        write(s.heading, bold, 16, accent, 0, 6);
      }
      if (isText(s.subheading)) write(s.subheading, bold, 12.5, INK, 0, 4);
      if (isText(s.callout)) callout(s.callout.trim());
      const img = images.get(s);
      if (img?.ext === 'gif') {
        skippedGif++;
      } else if (img) {
        let embedded: PDFImage | undefined;
        try {
          // Copy into a fresh array: a small fetched image can be a slice of Node's shared pool, and pdf-lib reads the whole pool.
          const bytes = Uint8Array.from(img.data);
          embedded = img.ext === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        } catch {
          skipped.push(`${s.image?.url}: the file could not be placed in the PDF`);
        }
        if (embedded) {
          const scale = Math.min(width / img.width, 300 / img.height, 1);
          const w = img.width * scale;
          const h = img.height * scale;
          ensure(h + 30);
          page.drawImage(embedded, { x: M + (width - w) / 2, y: y - h, width: w, height: h });
          y -= h + 6;
          const note = [
            s.image?.caption?.trim(),
            s.image?.credit && `Image: ${s.image.credit.trim()}`,
          ]
            .filter(Boolean)
            .join(' · ');
          if (note) write(note, italic, 9, MUTED, 0, 10);
          else y -= 6;
        }
      }
      for (const p of textList(s.paragraphs)) write(p, regular, 11, INK, 0, 8);
      for (const b of textList(s.bullets)) {
        ensure(11 * 1.45);
        page.drawText('-', { x: M + 2, y: y - 11, size: 11, font: bold, color: accent });
        write(b, regular, 11, INK, 16, 3);
      }
      const rows = tableRows(s.table);
      if (rows.length) table(rows);
      else if (s.table !== undefined) skippedTables++;
      y -= 8;
    }

    if (refs.length) {
      y -= 6;
      write('References', bold, 16, accent, 0, 6);
      refs.forEach((r, i) => {
        const label = `[${i + 1}]`;
        const lines = wrapText(t(r), regular, 10, width - 28);
        lines.forEach((ln, j) => {
          ensure(10 * 1.45);
          if (j === 0) page.drawText(label, { x: M, y: y - 10, size: 10, font: bold, color: INK });
          page.drawText(ln, { x: M + 28, y: y - 10, size: 10, font: regular, color: INK });
          y -= 10 * 1.45;
        });
        y -= 3;
      });
    }

    const pages = doc.getPageCount();
    doc
      .getPages()
      .forEach((p, i) =>
        p.drawText(`${i + 1} / ${pages}`, {
          x: A4[0] - M - 30,
          y: 28,
          size: 9,
          font: regular,
          color: MUTED,
        }),
      );

    const data = await doc.save();
    need(
      (await PDFDocument.load(data)).getPageCount() === pages,
      'file check failed: page count mismatch',
    );
    const saved = saveNew(ctx.outDir, args.title, 'pdf', data, ctx.versions);
    const summary = `${pages} page${pages === 1 ? '' : 's'}`;
    const lostList = [...lost];
    const notes = [
      skipped.length
        ? `Skipped ${skipped.length} image${skipped.length === 1 ? '' : 's'} that could not be loaded: ${skipped.join('; ')}.`
        : '',
      skippedGif
        ? `Skipped ${skippedGif} GIF image${skippedGif === 1 ? '' : 's'} (PDF supports PNG and JPEG only).`
        : '',
      skippedTables
        ? `Skipped ${skippedTables} table${skippedTables === 1 ? '' : 's'} with no valid rows (each row must be a list of cells).`
        : '',
      lostList.length > 3
        ? `${lostList.length} characters the PDF's built-in font cannot show were replaced with "?" (e.g. ${lostList
            .slice(0, 6)
            .map((c) => `"${c}"`)
            .join(
              ' ',
            )}). For text in other scripts such as Chinese, Japanese, Arabic or Hindi, use make_document (Word), which supports Unicode.`
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    return {
      content: `Saved ${saved.name} (${summary}). Checked: the file opens.${notes ? ` ${notes}` : ''}`,
      file: { ...saved, kind: 'pdf', summary, preview: saved.path },
    };
  },
};
