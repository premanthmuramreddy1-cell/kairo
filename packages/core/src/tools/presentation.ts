import pptxgenModule from 'pptxgenjs';
import JSZip from 'jszip';
import type { Tool } from './types.js';
import { isText, need, saveNew, textList } from './util.js';

// pptxgenjs ships CommonJS-shaped types; at runtime the ESM build's default export is the class itself.
const PptxGenJS = ((pptxgenModule as any).default ?? pptxgenModule) as typeof pptxgenModule.default;
type Slide = ReturnType<InstanceType<typeof PptxGenJS>['addSlide']>;

const THEMES = {
  dark: { bg: '0B0B10', text: 'FAFAF7', muted: 'A1A1B5', accent: '7C6CFF' },
  light: { bg: 'FAFAF7', text: '14141C', muted: '5B5B6E', accent: '6A5AE0' },
};
const FONT = 'Arial'; // installed on both macOS and Windows, so Keynote and PowerPoint render the same
const LAYOUTS = ['title', 'section', 'bullets', 'two-column', 'big-stat'] as const;
type Layout = (typeof LAYOUTS)[number];
interface SlideIn {
  layout: Layout;
  title: string;
  subtitle?: string;
  bullets?: string[];
  leftHeading?: string;
  left?: string[];
  rightHeading?: string;
  right?: string[];
  stat?: string;
  caption?: string;
  notes?: string;
}

// Overflow rules checked before writing, so the model fixes text instead of shipping a cramped slide.
export function checkSlides(raw: unknown): { slides: SlideIn[]; problems: string[] } {
  const problems: string[] = [];
  const slides = (Array.isArray(raw) ? raw : []) as SlideIn[];
  if (slides.length < 1 || slides.length > 20) problems.push('use 1-20 slides');
  slides.forEach((s, i) => {
    const n = `slide ${i + 1}`;
    if (!LAYOUTS.includes(s?.layout)) problems.push(`${n}: layout must be one of ${LAYOUTS.join(', ')}`);
    if (!isText(s?.title)) problems.push(`${n}: needs a title`);
    else if (s.title.length > 70) problems.push(`${n}: title over 70 characters`);
    for (const [key, list] of [['bullets', s?.bullets], ['left', s?.left], ['right', s?.right]] as const) {
      const items = textList(list);
      if (items.length > 6) problems.push(`${n}: ${key} has ${items.length} items, keep it to 6`);
      if (items.some((b) => b.length > 140)) problems.push(`${n}: a ${key} item is over 140 characters`);
    }
    if (s?.layout === 'bullets' && !textList(s.bullets).length) problems.push(`${n}: bullets layout needs bullets`);
    if (s?.layout === 'two-column' && (!textList(s.left).length || !textList(s.right).length))
      problems.push(`${n}: two-column needs left and right items`);
    if (s?.layout === 'big-stat' && !isText(s.stat)) problems.push(`${n}: big-stat needs a stat like "70%"`);
  });
  return { slides, problems };
}

function build(title: string, slides: SlideIn[], theme: keyof typeof THEMES) {
  const c = THEMES[theme];
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
  pptx.title = title;
  const W = 13.33;
  const base = { fontFace: FONT, color: c.text, fit: 'shrink' as const };
  const bulletsAt = (slide: Slide, items: string[], x: number, y: number, w: number, h: number) =>
    slide.addText(
      items.map((text) => ({ text, options: { bullet: { indent: 18 }, breakLine: true, color: c.text } })), // bullet dot takes the run colour
      { ...base, x, y, w, h, fontSize: 22, valign: 'top', paraSpaceAfter: 10 },
    );
  const heading = (slide: Slide, text: string) => {
    slide.addText(text, { ...base, x: 0.6, y: 0.45, w: W - 1.2, h: 0.9, fontSize: 32, bold: true });
    slide.addShape(pptx.ShapeType.rect, { x: 0.6, y: 1.35, w: 1.1, h: 0.06, fill: { color: c.accent }, line: { color: c.accent } });
  };

  slides.forEach((s, i) => {
    const slide = pptx.addSlide();
    slide.background = { color: c.bg };
    switch (s.layout) {
      case 'title':
        slide.addShape(pptx.ShapeType.rect, { x: 0.6, y: 2.45, w: 0.12, h: 2.3, fill: { color: c.accent }, line: { color: c.accent } });
        slide.addText(s.title, { ...base, x: 0.95, y: 2.3, w: W - 2, h: 1.6, fontSize: 48, bold: true, valign: 'bottom' });
        if (s.subtitle) slide.addText(s.subtitle, { ...base, x: 0.95, y: 3.95, w: W - 2, h: 0.9, fontSize: 22, color: c.muted });
        break;
      case 'section':
        slide.addText(s.title, { ...base, x: 0.6, y: 2.6, w: W - 1.2, h: 1.4, fontSize: 40, bold: true, align: 'center' });
        slide.addShape(pptx.ShapeType.rect, { x: W / 2 - 0.6, y: 4.1, w: 1.2, h: 0.06, fill: { color: c.accent }, line: { color: c.accent } });
        break;
      case 'bullets':
        heading(slide, s.title);
        bulletsAt(slide, textList(s.bullets), 0.6, 1.75, W - 1.2, 5.2);
        break;
      case 'two-column':
        heading(slide, s.title);
        [[s.leftHeading, s.left, 0.6], [s.rightHeading, s.right, 6.9]].forEach(([h, items, x]) => {
          if (isText(h)) slide.addText(h, { ...base, x: x as number, y: 1.75, w: 5.8, h: 0.6, fontSize: 22, bold: true, color: c.accent });
          bulletsAt(slide, textList(items), x as number, 2.45, 5.8, 4.5);
        });
        break;
      case 'big-stat':
        slide.addText(s.title, { ...base, x: 0.6, y: 0.6, w: W - 1.2, h: 0.7, fontSize: 22, color: c.muted, align: 'center' });
        slide.addText(String(s.stat), { ...base, x: 0.6, y: 1.7, w: W - 1.2, h: 2.6, fontSize: 110, bold: true, color: c.accent, align: 'center' });
        if (s.caption) slide.addText(s.caption, { ...base, x: 1.5, y: 4.5, w: W - 3, h: 1.4, fontSize: 26, align: 'center' });
        break;
    }
    if (i > 0) slide.addText(`${i + 1} / ${slides.length}`, { ...base, x: W - 1.8, y: 6.9, w: 1.2, h: 0.4, fontSize: 11, color: c.muted, align: 'right' });
    if (isText(s.notes)) slide.addNotes(s.notes);
  });
  return pptx;
}

export const presentationTool: Tool = {
  name: 'make_presentation',
  description:
    'Create a designed .pptx. Write all slide text first. Layouts: title (title, subtitle), section (title), bullets (title, bullets<=6), two-column (title, leftHeading, left, rightHeading, right), big-stat (title, stat, caption). Add speaker notes to every content slide.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      theme: { type: 'string', enum: ['dark', 'light'] },
      slides: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            layout: { type: 'string', enum: [...LAYOUTS] },
            title: { type: 'string' },
            subtitle: { type: 'string' },
            bullets: { type: 'array', items: { type: 'string' } },
            leftHeading: { type: 'string' },
            left: { type: 'array', items: { type: 'string' } },
            rightHeading: { type: 'string' },
            right: { type: 'array', items: { type: 'string' } },
            stat: { type: 'string' },
            caption: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['layout', 'title'],
        },
      },
    },
    required: ['title', 'slides'],
  },
  label: (a) => `Designing “${a.title}” (${Array.isArray(a.slides) ? a.slides.length : '?'} slides)`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const theme = args.theme === 'light' ? 'light' : 'dark';
    const { slides, problems } = checkSlides(args.slides);
    need(!problems.length, `Fix these and call again: ${problems.join('; ')}`);

    const raw = (await build(args.title, slides, theme).write({ outputType: 'nodebuffer' })) as Buffer;
    // Quality bar: re-open the finished file and confirm every slide made it in.
    const zip = await JSZip.loadAsync(raw);
    const slideFiles = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    need(slideFiles.length === slides.length, `file check failed: ${slideFiles.length} of ${slides.length} slides written`);
    // pptxgenjs has no bullet colour option; Keynote then draws bullets black. Set accent bullets explicitly.
    for (const f of slideFiles) {
      const xml = await zip.file(f)!.async('string');
      zip.file(f, xml.replaceAll('<a:buSzPct', `<a:buClr><a:srgbClr val="${THEMES[theme].accent}"/></a:buClr><a:buSzPct`));
    }
    const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const inFile = slideFiles.length;

    const saved = saveNew(ctx.outDir, args.title, 'pptx', data);
    const summary = `${slides.length} slides, ${theme} theme`;
    return {
      content: `Saved ${saved.name} (${summary}). Checked: the file opens and has all ${inFile} slides.`,
      file: { ...saved, kind: 'pptx', summary },
    };
  },
};
