import { findImage } from './web.js';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  WidthType,
  type ITableBordersOptions,
} from 'docx';
import JSZip from 'jszip';
import type { Tool, ToolContext } from './types.js';
import { fetchImage } from './media.js';
import { isText, need, saveNew, textList } from './util.js';

export interface SectionIn {
  heading?: string;
  subheading?: string;
  callout?: string;
  image?: { url: string; query?: string; caption?: string; credit?: string };
  paragraphs?: string[];
  bullets?: string[];
  table?: string[][]; // first row = header
}
export const sectionSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      heading: { type: 'string' },
      subheading: { type: 'string' },
      callout: {
        type: 'string',
        description: 'A highlighted box: key idea, definition or warning.',
      },
      image: {
        type: 'object',
        description:
          'A picture: give query (what to show) and one is found for you, or a public image url. Skipped if it cannot be loaded.',
        properties: {
          query: { type: 'string' },
          url: { type: 'string' },
          caption: { type: 'string' },
          credit: { type: 'string' },
        },
      },
      paragraphs: { type: 'array', items: { type: 'string' } },
      bullets: { type: 'array', items: { type: 'string' } },
      table: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    },
  },
};

// Theme names match the presentation themes. Fonts exist on both macOS and Windows.
export interface Palette {
  accent: string;
  tint: string;
  ink: string;
  muted: string;
  heading: string;
  body: string;
}
export const THEMES: Record<string, Palette> = {
  aurora: {
    accent: '4B3BC9',
    tint: 'EEEBFF',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Trebuchet MS',
    body: 'Arial',
  },
  sakura: {
    accent: 'C2336A',
    tint: 'FDEAF1',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  neon: {
    accent: 'A3148A',
    tint: 'FCE8F8',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Trebuchet MS',
    body: 'Arial',
  },
  noir: {
    accent: '1C1C1E',
    tint: 'F2F0EA',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  lavender: {
    accent: '5B3FC4',
    tint: 'EFEBFC',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  emerald: {
    accent: '0B6B4F',
    tint: 'E4F5EE',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  sandstone: {
    accent: '9A4A1F',
    tint: 'F8EBDD',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  arctic: {
    accent: '0A66A8',
    tint: 'E3F1FB',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Trebuchet MS',
    body: 'Arial',
  },
  midnight: {
    accent: '1F2A44',
    tint: 'EEF1F7',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  ocean: {
    accent: '0B6E8A',
    tint: 'E6F4F8',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  forest: {
    accent: '2D6A4F',
    tint: 'EAF4EE',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  sunset: {
    accent: 'B4480E',
    tint: 'FDF0E8',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  paper: {
    accent: '5C4B3B',
    tint: 'F6F1E9',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Georgia',
  },
  royal: {
    accent: '3B2F9E',
    tint: 'ECEBFA',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
  mono: {
    accent: '222222',
    tint: 'F2F2F2',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Arial',
    body: 'Arial',
  },
  candy: {
    accent: 'B0175A',
    tint: 'FCE7F1',
    ink: '1F2328',
    muted: '5F6670',
    heading: 'Georgia',
    body: 'Arial',
  },
};
const ALIASES: Record<string, string> = { dark: 'midnight', light: 'paper' };
export const THEME_NAMES = [...Object.keys(THEMES), ...Object.keys(ALIASES)];
export function themeFor(name: unknown): Palette {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return THEMES[ALIASES[key] ?? key] ?? THEMES.midnight;
}

// Keeps only the real rows (non-empty arrays); a bare string or an empty row would produce an empty table.
export function tableRows(raw: unknown): string[][] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is unknown[] => Array.isArray(r) && r.length > 0)
    .map((r) => r.map((c) => String(c ?? '')));
}

export function checkSections(raw: unknown): SectionIn[] {
  const sections = (Array.isArray(raw) ? raw : []) as SectionIn[];
  need(sections.length, 'sections must be a non-empty list');
  need(
    sections.every(
      (s) =>
        isText(s?.heading) ||
        isText(s?.callout) ||
        isText(s?.image?.url) ||
        textList(s?.paragraphs).length ||
        textList(s?.bullets).length ||
        tableRows(s?.table).length,
    ),
    'every section needs a heading, paragraphs, bullets, a table with array rows, a callout or an image',
  );
  return sections;
}

// Image download limits shared by every file tool: a slow picture is dropped after timeoutMs, never waited on.
export const imageLimits = { concurrency: 10, timeoutMs: 4000 };

type Pic = Awaited<ReturnType<typeof fetchImage>>;

// Downloads each distinct URL once, `concurrency` at a time, each capped at `timeoutMs`.
// Never throws: a failed or slow image lands in `failed` (url -> reason).
export async function loadImages(
  urls: string[],
  ctx: Pick<ToolContext, 'fetch' | 'signal'>,
): Promise<{ pics: Map<string, Pic>; failed: Map<string, string> }> {
  const pics = new Map<string, Pic>();
  const failed = new Map<string, string>();
  const todo = [...new Set(urls)];
  const { concurrency, timeoutMs } = imageLimits;
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const url = todo[next++];
      const ctl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ctl.abort();
          reject(new Error(`took longer than ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      });
      const signal = ctx.signal ? AbortSignal.any([ctl.signal, ctx.signal]) : ctl.signal;
      try {
        const work = fetchImage({ fetch: ctx.fetch, signal }, url);
        work.catch(() => {}); // the race below owns the outcome; a late failure must not go unhandled
        pics.set(url, await Promise.race([work, slow]));
      } catch (e) {
        failed.set(url, e instanceof Error ? e.message : 'could not load');
      } finally {
        clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  return { pics, failed };
}

// Downloads section images in parallel. A failed image is skipped and its reason reported, never thrown.
export async function loadSectionImages(
  sections: SectionIn[],
  ctx: Pick<ToolContext, 'fetch' | 'signal'>,
) {
  // One picture, one place: a link used again is swapped for a picture of that section's own subject.
  const taken = new Set<string>();
  for (const s of sections) {
    const url = isText(s.image?.url) ? s.image!.url.trim() : '';
    if (!url) continue;
    if (taken.has(url)) s.image = { query: isText(s.image!.query) ? s.image!.query : s.heading } as typeof s.image;
    else taken.add(url);
  }
  await Promise.all(
    sections.map(async (s) => {
      if (!s.image || isText(s.image.url) || !isText(s.image.query)) return;
      const found = await findImage(ctx, s.image.query, taken);
      if (found) s.image = { ...s.image, url: found.url, credit: found.credit };
    }),
  );
  const urls = sections.filter((s) => isText(s.image?.url)).map((s) => s.image!.url.trim());
  const { pics, failed } = await loadImages(urls, ctx);
  const images = new Map<SectionIn, Pic>();
  const skipped: string[] = [];
  for (const s of sections) {
    if (!isText(s.image?.url)) continue;
    const url = s.image!.url.trim();
    const pic = pics.get(url);
    if (pic) images.set(s, pic);
    else skipped.push(`${s.image!.url}: ${failed.get(url) ?? 'could not load'}`);
  }
  return { images, skipped };
}

const dateLong = () =>
  new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

// A4 content width at 96 dpi after 1 inch margins; images never exceed it.
const CONTENT_PX = 601;
const MAX_IMG_H_PX = 420;
export const fitImage = (w: number, h: number) => {
  const s = Math.min(1, CONTENT_PX / w, MAX_IMG_H_PX / h);
  return { width: Math.round(w * s), height: Math.round(h * s) };
};

const line = { style: BorderStyle.SINGLE, size: 4, color: 'D0D5DD' };
const gridBorders: ITableBordersOptions = {
  top: line,
  bottom: line,
  left: line,
  right: line,
  insideHorizontal: line,
  insideVertical: line,
};

const table = (rows: string[][], pal: Palette) =>
  new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: gridBorders,
    rows: rows.map(
      (r, i) =>
        new TableRow({
          tableHeader: i === 0,
          children: r.map(
            (cell) =>
              new TableCell({
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                shading:
                  i === 0
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: pal.accent }
                    : i % 2 === 0
                      ? { type: ShadingType.CLEAR, color: 'auto', fill: pal.tint }
                      : undefined,
                children: [
                  new Paragraph({
                    spacing: { after: 0, line: 276 },
                    children: [
                      new TextRun({
                        text: String(cell ?? ''),
                        bold: i === 0,
                        color: i === 0 ? 'FFFFFF' : pal.ink,
                        font: pal.body,
                        size: 20,
                      }),
                    ],
                  }),
                ],
              }),
          ),
        }),
    ),
  });

export const documentTool: Tool = {
  name: 'make_document',
  description:
    'Create a styled Word .docx: cover (title, subtitle, date), themed headings, sections of paragraphs, bullets, tables, callout boxes and images (public URL with caption and credit), optional References from sources, page numbers and header.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      subtitle: { type: 'string' },
      theme: {
        type: 'string',
        enum: THEME_NAMES,
        description: 'Colour and font theme. Default midnight.',
      },
      sections: sectionSchema,
      sources: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Numbered References section, e.g. "Title — https://…". Cite as [n] in the text.',
      },
    },
    required: ['title', 'sections'],
  },
  label: (a) => `Writing “${a.title}”`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const sections = checkSections(args.sections);
    const pal = themeFor(args.theme);
    const { images, skipped } = await loadSectionImages(sections, ctx);
    let emptyTables = 0;
    let shown = 0;
    const children: (Paragraph | Table)[] = [
      new Paragraph({
        heading: HeadingLevel.TITLE,
        spacing: { before: 1800, after: 240 },
        children: [
          new TextRun({
            text: args.title,
            font: pal.heading,
            size: 60,
            bold: true,
            color: pal.accent,
          }),
        ],
      }),
    ];
    if (isText(args.subtitle))
      children.push(
        new Paragraph({
          spacing: { after: 240 },
          children: [
            new TextRun({
              text: args.subtitle,
              font: pal.body,
              size: 28,
              italics: true,
              color: pal.muted,
            }),
          ],
        }),
      );
    children.push(
      new Paragraph({
        border: { bottom: { style: BorderStyle.SINGLE, size: 24, color: pal.accent, space: 8 } },
        spacing: { after: 240 },
        children: [],
      }),
      new Paragraph({
        spacing: { after: 0 },
        children: [new TextRun({ text: dateLong(), font: pal.body, size: 22, color: pal.muted })],
      }),
      new Paragraph({ pageBreakBefore: true, spacing: { after: 0 }, children: [] }), // body starts on page 2
    );
    for (const s of sections) {
      if (isText(s.heading))
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun({ text: s.heading })],
          }),
        );
      if (isText(s.subheading))
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun({ text: s.subheading })],
          }),
        );
      if (isText(s.callout))
        children.push(
          new Paragraph({
            shading: { type: ShadingType.CLEAR, color: 'auto', fill: pal.tint },
            border: { left: { style: BorderStyle.SINGLE, size: 24, color: pal.accent, space: 10 } },
            indent: { left: 240, right: 240 },
            spacing: { before: 160, after: 200 },
            children: [new TextRun({ text: s.callout.trim(), color: pal.ink })],
          }),
        );
      const img = images.get(s);
      let pic: ImageRun | undefined;
      if (img) {
        try {
          // Copy into a fresh array: a small fetched image can be a slice of Node's shared pool.
          pic = new ImageRun({
            type: img.ext,
            data: Uint8Array.from(img.data),
            transformation: fitImage(img.width, img.height),
            altText: {
              name: 'figure',
              title: s.image?.caption ?? 'figure',
              description: s.image?.caption ?? 'figure',
            },
          });
        } catch {
          skipped.push(`${s.image?.url}: the file could not be placed in the document`);
        }
      }
      if (img && pic) {
        shown++;
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            keepNext: true,
            spacing: { before: 160, after: 60 },
            children: [pic],
          }),
        );
        const note = [
          s.image?.caption?.trim(),
          s.image?.credit && `Image: ${s.image.credit.trim()}`,
        ]
          .filter(Boolean)
          .join(' · ');
        if (note)
          children.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { after: 200 },
              children: [new TextRun({ text: note, italics: true, size: 18, color: pal.muted })],
            }),
          );
      }
      for (const p of textList(s.paragraphs))
        children.push(new Paragraph({ children: [new TextRun({ text: p })] }));
      for (const b of textList(s.bullets))
        children.push(
          new Paragraph({
            bullet: { level: 0 },
            spacing: { after: 60 },
            children: [new TextRun({ text: b })],
          }),
        );
      const rows = tableRows(s.table);
      if (s.table && !rows.length) emptyTables++;
      if (rows.length)
        children.push(table(rows, pal), new Paragraph({ spacing: { after: 120 }, children: [] }));
    }
    const refs = textList(args.sources).map((r) => r.replace(/^\[\d+\]\s*/, '')); // the list adds its own [n]
    if (refs.length) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          children: [new TextRun({ text: 'References' })],
        }),
      );
      refs.forEach((r, i) =>
        children.push(
          new Paragraph({
            indent: { left: 425, hanging: 425 },
            tabStops: [{ type: TabStopType.LEFT, position: 425 }],
            spacing: { after: 80 },
            children: [new TextRun({ text: `[${i + 1}]\t${r}` })],
          }),
        ),
      );
    }
    const doc = new Document({
      creator: 'Kairo',
      title: args.title,
      styles: {
        default: {
          document: {
            run: { font: pal.body, size: 22, color: pal.ink },
            paragraph: { spacing: { after: 120, line: 300 } },
          },
        },
        paragraphStyles: [
          {
            id: 'Heading1',
            name: 'Heading 1',
            basedOn: 'Normal',
            next: 'Normal',
            quickFormat: true,
            run: { font: pal.heading, size: 32, bold: true, color: pal.accent },
            paragraph: { spacing: { before: 360, after: 160 }, keepNext: true, keepLines: true },
          },
          {
            id: 'Heading2',
            name: 'Heading 2',
            basedOn: 'Normal',
            next: 'Normal',
            quickFormat: true,
            run: { font: pal.heading, size: 26, bold: true, color: pal.ink },
            paragraph: { spacing: { before: 240, after: 120 }, keepNext: true },
          },
        ],
      },
      sections: [
        {
          properties: {
            titlePage: true,
            page: {
              size: { width: 11906, height: 16838 },
              margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 },
            },
          },
          headers: {
            default: new Header({
              children: [
                new Paragraph({
                  alignment: AlignmentType.RIGHT,
                  children: [new TextRun({ text: args.title, size: 16, color: pal.muted })],
                }),
              ],
            }),
            first: new Header({ children: [new Paragraph('')] }),
          },
          footers: {
            default: new Footer({
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [
                    new TextRun({ children: [PageNumber.CURRENT], color: pal.muted, size: 18 }),
                  ],
                }),
              ],
            }),
            first: new Footer({ children: [new Paragraph('')] }),
          },
          children,
        },
      ],
    });
    const data = await Packer.toBuffer(doc);
    const xml = await (await JSZip.loadAsync(data)).file('word/document.xml')?.async('string');
    const probe = args.title.match(/[A-Za-z0-9]{3,}/)?.[0]; // XML-escaping-proof word from the title
    need(
      xml && (!probe || xml.includes(probe)),
      'file check failed: title missing from the document',
    );
    const saved = saveNew(ctx.outDir, args.title, 'docx', data, ctx.versions);
    const summary = `${sections.length} sections${shown ? `, ${shown} image${shown === 1 ? '' : 's'}` : ''}${refs.length ? `, ${refs.length} sources` : ''}`;
    const note =
      (skipped.length
        ? ` Skipped ${skipped.length} image${skipped.length === 1 ? '' : 's'} that could not be loaded: ${skipped.join('; ')}.`
        : '') +
      (emptyTables ? ` Skipped ${emptyTables} table${emptyTables === 1 ? '' : 's'} with no valid rows.` : '');
    return {
      content: `Saved ${saved.name} (${summary}). Checked: the file opens and contains the text.${note}`,
      file: { ...saved, kind: 'docx', summary },
    };
  },
};
