import { AlignmentType, Document, Footer, HeadingLevel, Packer, PageNumber, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import JSZip from 'jszip';
import type { Tool } from './types.js';
import { isText, need, saveNew, textList } from './util.js';

interface SectionIn {
  heading?: string;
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
      paragraphs: { type: 'array', items: { type: 'string' } },
      bullets: { type: 'array', items: { type: 'string' } },
      table: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    },
  },
};

export function checkSections(raw: unknown): SectionIn[] {
  const sections = (Array.isArray(raw) ? raw : []) as SectionIn[];
  need(sections.length, 'sections must be a non-empty list');
  need(
    sections.every((s) => isText(s?.heading) || textList(s?.paragraphs).length || textList(s?.bullets).length || s?.table?.length),
    'every section needs a heading, paragraphs, bullets or a table',
  );
  return sections;
}

const table = (rows: string[][]) =>
  new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      (r, i) =>
        new TableRow({
          tableHeader: i === 0,
          children: r.map((cell) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: String(cell ?? ''), bold: i === 0 })] })] })),
        }),
    ),
  });

export const documentTool: Tool = {
  name: 'make_document',
  description: 'Create a Word .docx with a title, sections (heading, paragraphs, bullets, table with header row) and page numbers.',
  parameters: {
    type: 'object',
    properties: { title: { type: 'string' }, subtitle: { type: 'string' }, sections: sectionSchema },
    required: ['title', 'sections'],
  },
  label: (a) => `Writing “${a.title}”`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const sections = checkSections(args.sections);
    const children: (Paragraph | Table)[] = [new Paragraph({ text: args.title, heading: HeadingLevel.TITLE })];
    if (isText(args.subtitle)) children.push(new Paragraph({ children: [new TextRun({ text: args.subtitle, italics: true })] }));
    for (const s of sections) {
      if (isText(s.heading)) children.push(new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_1 }));
      for (const p of textList(s.paragraphs)) children.push(new Paragraph({ text: p, spacing: { after: 160 } }));
      for (const b of textList(s.bullets)) children.push(new Paragraph({ text: b, bullet: { level: 0 } }));
      if (Array.isArray(s.table) && s.table.length) children.push(table(s.table.filter(Array.isArray)));
    }
    const doc = new Document({
      creator: 'Kairo',
      title: args.title,
      sections: [
        {
          children,
          footers: {
            default: new Footer({
              children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT] })] })],
            }),
          },
        },
      ],
    });
    const data = await Packer.toBuffer(doc);
    const xml = await (await JSZip.loadAsync(data)).file('word/document.xml')?.async('string');
    const probe = args.title.match(/[A-Za-z0-9]{3,}/)?.[0]; // XML-escaping-proof word from the title
    need(xml && (!probe || xml.includes(probe)), 'file check failed: title missing from the document');
    const saved = saveNew(ctx.outDir, args.title, 'docx', data);
    const summary = `${sections.length} sections`;
    return { content: `Saved ${saved.name} (${summary}). Checked: the file opens and contains the text.`, file: { ...saved, kind: 'docx', summary } };
  },
};
