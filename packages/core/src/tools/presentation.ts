import pptxgenModule from 'pptxgenjs';
import JSZip from 'jszip';
import type { Tool } from './types.js';
import { isText, need, saveNew, textList } from './util.js';
import { fetchImage } from './media.js';

// pptxgenjs ships CommonJS-shaped types; at runtime the ESM build's default export is the class itself.
const PptxGenJS = ((pptxgenModule as any).default ?? pptxgenModule) as typeof pptxgenModule.default;
type Slide = ReturnType<InstanceType<typeof PptxGenJS>['addSlide']>;
type Picture = Awaited<ReturnType<typeof fetchImage>>;

interface Theme {
  bg: string;
  text: string;
  muted: string;
  accent: string;
  accent2: string;
  surface: string;
  head: string;
  body: string; // Font pairs present on both macOS and Windows
}
const THEMES: Record<string, Theme> = {
  midnight: {
    bg: '0F1B2D',
    text: 'F4F6FA',
    muted: '9AA8BF',
    accent: 'F5B942',
    accent2: '4FA3E0',
    surface: '1A2A44',
    head: 'Georgia',
    body: 'Arial',
  },
  ocean: {
    bg: '0B3C49',
    text: 'EAF6F6',
    muted: '9CC9CF',
    accent: '2EC4B6',
    accent2: 'F4D35E',
    surface: '0F4C5C',
    head: 'Trebuchet MS',
    body: 'Verdana',
  },
  forest: {
    bg: '1E2D24',
    text: 'F2F0E6',
    muted: 'A9BBA8',
    accent: 'C9A227',
    accent2: '7FB069',
    surface: '2A3D31',
    head: 'Georgia',
    body: 'Arial',
  },
  sunset: {
    bg: 'FFF4E8',
    text: '2B1B17',
    muted: '7A5A4F',
    accent: 'E4572E',
    accent2: 'F3A712',
    surface: 'FBE3CF',
    head: 'Georgia',
    body: 'Arial',
  },
  paper: {
    bg: 'FBF8F1',
    text: '1F1F1F',
    muted: '6B6B6B',
    accent: '8B2E2E',
    accent2: '2F5D62',
    surface: 'F1EBDD',
    head: 'Palatino Linotype',
    body: 'Arial',
  },
  royal: {
    bg: '1B1464',
    text: 'FFFFFF',
    muted: 'C5C3E8',
    accent: 'FFC857',
    accent2: '8E7DFF',
    surface: '2A1F80',
    head: 'Georgia',
    body: 'Trebuchet MS',
  },
  mono: {
    bg: 'FFFFFF',
    text: '111111',
    muted: '666666',
    accent: '111111',
    accent2: '999999',
    surface: 'F2F2F2',
    head: 'Arial',
    body: 'Arial',
  },
  candy: {
    bg: 'FFF0F6',
    text: '3A1D4A',
    muted: '7D5A8C',
    accent: 'FF4F8B',
    accent2: '27C4C0',
    surface: 'FFE0EE',
    head: 'Trebuchet MS',
    body: 'Verdana',
  },
  dark: {
    bg: '0B0B10',
    text: 'FAFAF7',
    muted: 'A1A1B5',
    accent: '7C6CFF',
    accent2: '2EC4B6',
    surface: '16161F',
    head: 'Georgia',
    body: 'Arial',
  },
  light: {
    bg: 'FAFAF7',
    text: '14141C',
    muted: '5B5B6E',
    accent: '6A5AE0',
    accent2: 'E0A526',
    surface: 'EEEEF5',
    head: 'Georgia',
    body: 'Arial',
  },
};
const THEME_NAMES = Object.keys(THEMES);
const FOOTER_Y = 6.95;
const LAYOUTS = [
  'title',
  'section',
  'bullets',
  'two-column',
  'big-stat',
  'image',
  'quote',
  'timeline',
  'chart',
  'sources',
] as const;
const CHART_TYPES = ['bar', 'pie', 'line', 'doughnut'] as const;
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
  image?: { url: string; caption?: string; credit?: string };
  quote?: string;
  attribution?: string;
  events?: { label: string; text: string }[];
  chart?: {
    type: (typeof CHART_TYPES)[number];
    labels: string[];
    series: { name: string; values: number[] }[];
  };
  sources?: string[];
  notes?: string;
}

// Overflow and shape rules checked before writing, so the model fixes text instead of shipping a cramped slide.
export function checkSlides(
  raw: unknown,
  topSources?: unknown,
): { slides: SlideIn[]; problems: string[] } {
  const problems: string[] = [];
  const slides = (Array.isArray(raw) ? raw : []) as SlideIn[];
  if (slides.length < 1 || slides.length > 20) problems.push('use 1-20 slides');
  if (
    topSources !== undefined &&
    (!Array.isArray(topSources) || textList(topSources).length !== topSources.length)
  )
    problems.push('sources must be a list of text items like "Title — https://..."');
  slides.forEach((s, i) => {
    const n = `slide ${i + 1}`;
    if (!LAYOUTS.includes(s?.layout))
      problems.push(`${n}: layout must be one of ${LAYOUTS.join(', ')}`);
    if (!isText(s?.title)) problems.push(`${n}: needs a title`);
    else if (s.title.length > 70) problems.push(`${n}: title over 70 characters`);
    for (const [key, list] of [
      ['bullets', s?.bullets],
      ['left', s?.left],
      ['right', s?.right],
    ] as const) {
      const items = textList(list);
      if (items.length > 6) problems.push(`${n}: ${key} has ${items.length} items, keep it to 6`);
      if (items.some((b) => b.length > 140))
        problems.push(`${n}: a ${key} item is over 140 characters`);
    }
    if (s?.layout === 'bullets' && !textList(s.bullets).length)
      problems.push(`${n}: bullets layout needs bullets`);
    if (s?.layout === 'two-column' && (!textList(s.left).length || !textList(s.right).length))
      problems.push(`${n}: two-column needs left and right items`);
    if (s?.layout === 'big-stat' && !isText(s.stat))
      problems.push(`${n}: big-stat needs a stat like "70%"`);
    if (s?.layout === 'image') {
      if (!/^https?:\/\//.test(s.image?.url ?? ''))
        problems.push(
          `${n}: image layout needs image.url (a public http(s) link to a png/jpg/gif)`,
        );
      if (textList(s.bullets).length > 4)
        problems.push(`${n}: image slides take at most 4 bullets`);
      if (s.image?.caption && s.image.caption.length > 160)
        problems.push(`${n}: image caption over 160 characters`);
    }
    if (s?.layout === 'quote') {
      if (!isText(s.quote)) problems.push(`${n}: quote layout needs a quote`);
      else if (s.quote.length > 220) problems.push(`${n}: quote over 220 characters, shorten it`);
    }
    if (isText(s?.caption) && s.caption.length > 140)
      problems.push(`${n}: caption over 140 characters, shorten it`);
    if (s?.layout === 'timeline') {
      const ev = Array.isArray(s.events) ? s.events : [];
      if (ev.length < 1 || ev.length > 6) problems.push(`${n}: timeline needs 1-6 events`);
      if (ev.some((e) => !isText(e?.label) || !isText(e?.text)))
        problems.push(`${n}: every timeline event needs label and text`);
      if (ev.some((e) => isText(e?.text) && e.text.length > 90))
        problems.push(`${n}: timeline event text over 90 characters, shorten it`);
    }
    if (s?.layout === 'chart') {
      const c = s.chart;
      if (!c || !CHART_TYPES.includes(c.type))
        problems.push(`${n}: chart.type must be one of ${CHART_TYPES.join(', ')}`);
      else {
        const labels = Array.isArray(c.labels) ? c.labels : [];
        const series = Array.isArray(c.series) ? c.series : [];
        if (labels.length < 1 || labels.length > 12) problems.push(`${n}: chart needs 1-12 labels`);
        if (series.length < 1 || series.length > 4) problems.push(`${n}: chart needs 1-4 series`);
        if ((c.type === 'pie' || c.type === 'doughnut') && series.length > 1)
          problems.push(`${n}: ${c.type} charts take one series`);
        series.forEach((x) => {
          if (
            !Array.isArray(x?.values) ||
            x.values.length !== labels.length ||
            x.values.some((v) => !Number.isFinite(v))
          )
            problems.push(
              `${n}: series "${x?.name ?? '?'}" needs one number per label (${labels.length})`,
            );
        });
      }
    }
    if (s?.layout === 'sources' && !textList(s.sources).length)
      problems.push(`${n}: sources layout needs sources`);
    if (Array.isArray(s?.sources) && textList(s.sources).some((x) => x.length > 200))
      problems.push(`${n}: a source is over 200 characters`);
  });
  // Deck caps, counted the way expandSlides will lay the deck out (sources split 8 per slide).
  const srcSlides = slides.filter((s) => s?.layout === 'sources');
  const srcItems =
    srcSlides.reduce((sum, s) => sum + textList(s.sources).length, 0) + textList(topSources).length;
  const srcPages =
    srcSlides.reduce((sum, s) => sum + Math.ceil(textList(s.sources).length / 8), 0) +
    Math.ceil(textList(topSources).length / 8);
  if (srcItems > 24) problems.push(`sources: ${srcItems} items in total, the limit is 24`);
  if (srcPages > 3) problems.push(`sources: they would take ${srcPages} slides, the limit is 3`);
  const deckSlides = slides.length - srcSlides.length + srcPages;
  if (deckSlides > 24)
    problems.push(
      `the deck would have ${deckSlides} slides after sources are split, the limit is 24: cut slides or sources`,
    );
  return { slides, problems };
}

// What a picture slide shows when its picture cannot be used: bullets, else the caption, else the first note sentence.
export function pictureFallback(s: SlideIn): { kind: string; items: string[] } {
  const bullets = textList(s.bullets);
  if (bullets.length) return { kind: 'bullets', items: bullets };
  const cap = s.image?.caption;
  if (isText(cap)) return { kind: 'the caption', items: [cap] };
  const first = isText(s.notes) ? s.notes.trim().split(/(?<=[.!?])\s/)[0] : '';
  // shortcut: fixed 220-char cut at a word boundary, no text fitting; upgrade to measured fit if fallback text must be longer
  if (first) return { kind: 'the speaker note', items: [capText(first, 220)] };
  return { kind: 'a text note', items: ['The picture could not be loaded.'] };
}

// Cut text to max chars at a word boundary, ending with an ellipsis.
function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).trimEnd() + '…';
}

// Runs fn over items with at most `limit` in flight; results keep input order.
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Sources lists paginate at 8 per slide; a top-level sources list appends one Sources slide.
export function expandSlides(slides: SlideIn[], topSources?: string[]): SlideIn[] {
  const out: SlideIn[] = [];
  let top = textList(topSources);
  // The deck already has its own sources slide: add any missing top sources to it instead of a second list.
  const own = slides.findIndex((s) => s.layout === 'sources');
  if (own >= 0 && top.length) {
    const have = textList(slides[own].sources);
    const seen = new Set(have.map((x) => x.toLowerCase()));
    slides = slides.map((s, i) => (i === own ? { ...s, sources: [...have, ...top.filter((x) => !seen.has(x.toLowerCase()))] } : s));
    top = [];
  }
  for (const s of slides) {
    if (s.layout !== 'sources') {
      out.push(s);
      continue;
    }
    const items = textList(s.sources);
    for (let k = 0; k * 8 < items.length; k++)
      out.push({
        ...s,
        title: k ? `${s.title} (${k + 1})` : s.title,
        sources: items.slice(k * 8, k * 8 + 8),
      });
  }
  if (top.length)
    out.push(...expandSlides([{ layout: 'sources', title: 'Sources', sources: top }] as SlideIn[]));
  return out;
}

const tinySlice = (values: number[]) => {
  const total = values.reduce((a, b) => a + b, 0);
  return values.some((v) => v / total < 0.04);
};

function build(title: string, slides: SlideIn[], c: Theme, images: Map<number, Picture>) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5 in
  pptx.title = title;
  const W = 13.33;
  const base = { fontFace: c.body, color: c.text };
  const headFont = { fontFace: c.head, color: c.text, bold: true };
  const rule = (slide: Slide, x: number, y: number, w: number, color = c.accent) =>
    slide.addShape(pptx.ShapeType.rect, { x, y, w, h: 0.06, fill: { color }, line: { color } });
  const bulletsAt = (
    slide: Slide,
    items: string[],
    x: number,
    y: number,
    w: number,
    h: number,
    size = 22,
  ) =>
    slide.addText(
      items.map((text) => ({
        text,
        options: { bullet: { indent: 18 }, breakLine: true, color: c.text },
      })), // bullet dot takes the run colour
      { ...base, x, y, w, h, fontSize: size, valign: 'top', paraSpaceAfter: 10 },
    );
  const heading = (slide: Slide, text: string) => {
    slide.addText(text, {
      ...base,
      ...headFont,
      x: 0.6,
      y: 0.45,
      w: W - 1.2,
      h: 0.9,
      // One line only: a 32pt heading wraps past ~50 characters and runs into the accent rule.
      fontSize: text.length <= 50 ? 32 : text.length <= 60 ? 26 : 22,
    });
    rule(slide, 0.6, 1.35, 1.1);
  };
  const chartTo = (
    slide: Slide,
    s: NonNullable<SlideIn['chart']>,
    x: number,
    y: number,
    w: number,
    h: number,
  ) => {
    const pie = s.type === 'pie' || s.type === 'doughnut';
    const data = pie
      ? [{ name: s.series[0].name, labels: s.labels, values: s.series[0].values }]
      : s.series.map((x) => ({ name: x.name, labels: s.labels, values: x.values }));
    slide.addChart(s.type as any, data, {
      x,
      y,
      w,
      h,
      fontFace: c.body,
      chartColors: [c.accent, c.accent2, c.muted, c.text],
      catAxisLabelColor: c.text,
      catAxisLabelFontSize: 14,
      valAxisLabelColor: c.muted,
      valAxisLabelFontSize: 12,
      valAxisLineShow: false,
      valGridLine: { color: c.muted, style: 'dash', size: 0.5 },
      catGridLine: { style: 'none' },
      showValue: !pie,
      // Tiny slices' labels pile on top of each other; the legend still names every slice.
      showPercent: pie && tinySlice(s.series[0].values) === false,
      dataLabelColor: c.text,
      dataLabelFontSize: 13,
      dataLabelFormatCode: 'General',
      showLegend: pie || data.length > 1,
      legendPos: 'b',
      legendColor: c.text,
      legendFontSize: 13,
      showTitle: false,
    } as any);
  };
  const footerTitle = title.length > 60 ? `${title.slice(0, 57)}...` : title;
  let sectionNo = 0;

  slides.forEach((s, i) => {
    const slide = pptx.addSlide();
    slide.background = { color: c.bg };
    switch (s.layout) {
      case 'title':
        slide.addShape(pptx.ShapeType.rect, {
          x: 8.9,
          y: 0,
          w: W - 8.9,
          h: 7.5,
          fill: { color: c.surface },
          line: { color: c.surface },
        });
        slide.addShape(pptx.ShapeType.ellipse, {
          x: 9.5,
          y: 1.1,
          w: 2.6,
          h: 2.6,
          fill: { color: c.accent },
          line: { color: c.accent },
        });
        slide.addShape(pptx.ShapeType.rect, {
          x: 11.2,
          y: 4.3,
          w: 1.6,
          h: 1.6,
          fill: { color: c.accent2 },
          line: { color: c.accent2 },
        });
        // Two lines at 50pt hold ~40 characters; step down so a 70-character title still fits the 2.5in box.
        slide.addText(s.title, {
          ...base,
          ...headFont,
          x: 0.9,
          y: 1.7,
          w: 7.6,
          h: 2.5,
          fontSize: s.title.length <= 40 ? 50 : s.title.length <= 60 ? 40 : 34,
          valign: 'bottom',
        });
        rule(slide, 1.0, 4.4, 1.4);
        if (s.subtitle)
          slide.addText(s.subtitle, {
            ...base,
            x: 0.9,
            y: 4.65,
            w: 7.6,
            h: 1.0,
            fontSize: 22,
            color: c.muted,
            valign: 'top',
          });
        slide.addText(
          new Date().toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          }),
          { ...base, x: 0.9, y: 6.2, w: 7.6, h: 0.4, fontSize: 14, color: c.muted },
        );
        break;
      case 'section':
        sectionNo++;
        slide.addText(String(sectionNo).padStart(2, '0'), {
          ...base,
          x: 0.6,
          y: 2.0,
          w: W - 1.2,
          h: 0.7,
          fontSize: 24,
          bold: true,
          color: c.accent,
          align: 'center',
        });
        slide.addText(s.title, {
          ...base,
          ...headFont,
          x: 0.6,
          y: 2.7,
          w: W - 1.2,
          h: 1.4,
          fontSize: 40,
          align: 'center',
        });
        rule(slide, W / 2 - 0.6, 4.25, 1.2);
        break;
      case 'bullets':
        heading(slide, s.title);
        bulletsAt(slide, textList(s.bullets), 0.6, 1.75, W - 1.2, 5.0);
        break;
      case 'two-column':
        heading(slide, s.title);
        [
          [s.leftHeading, s.left, 0.6],
          [s.rightHeading, s.right, 6.9],
        ].forEach(([h, items, x]) => {
          if (isText(h))
            slide.addText(h, {
              ...base,
              ...headFont,
              x: x as number,
              y: 1.75,
              w: 5.8,
              h: 0.6,
              fontSize: 22,
              color: c.accent,
            });
          bulletsAt(slide, textList(items), x as number, 2.45, 5.8, 4.3);
        });
        break;
      case 'big-stat':
        slide.addText(s.title, {
          ...base,
          x: 0.6,
          y: 0.6,
          w: W - 1.2,
          h: 0.7,
          fontSize: 22,
          color: c.muted,
          align: 'center',
        });
        slide.addText(String(s.stat), {
          ...base,
          ...headFont,
          x: 0.6,
          y: 1.7,
          w: W - 1.2,
          h: 2.6,
          fontSize: 110,
          color: c.accent,
          align: 'center',
        });
        if (s.caption)
          slide.addText(s.caption, {
            ...base,
            x: 1.5,
            y: 4.5,
            w: W - 3,
            h: 1.4,
            fontSize: 26,
            align: 'center',
          });
        break;
      case 'image': {
        heading(slide, s.title);
        const pic = images.get(i);
        if (!pic) {
          // Picture unavailable: show real text instead, and the tool result names what was shown.
          const fb = pictureFallback(s);
          if (fb.kind === 'bullets') bulletsAt(slide, fb.items, 0.6, 1.75, W - 1.2, 5.0);
          else {
            const t = fb.items.join(' ');
            slide.addText(t, {
              ...base,
              x: 0.6,
              y: 1.75,
              w: W - 1.2,
              h: 5.0,
              fontSize: t.length <= 120 ? 22 : t.length <= 220 ? 18 : 16,
              valign: 'top',
            });
          }
          break;
        }
        const bx = 0.6,
          by = 1.7,
          bw = 7.4,
          bh = 4.65;
        const k = Math.min(bw / pic.width, bh / pic.height);
        const dw = pic.width * k,
          dh = pic.height * k;
        slide.addImage({
          data: `data:${pic.mime};base64,${pic.data.toString('base64')}`,
          x: bx + (bw - dw) / 2,
          y: by + (bh - dh) / 2,
          w: dw,
          h: dh,
        });
        const cap = [s.image?.caption, s.image?.credit && `Image: ${s.image.credit}`].filter(
          isText,
        );
        if (cap.length)
          slide.addText(
            cap.map((t, j) => ({ text: t, options: { breakLine: j < cap.length - 1 } })),
            { ...base, x: bx, y: 6.42, w: bw, h: 0.45, fontSize: 11, color: c.muted, italic: true },
          );
        if (textList(s.bullets).length)
          bulletsAt(slide, textList(s.bullets), 8.4, 1.8, 4.3, 4.6, 16);
        break;
      }
      case 'quote':
        slide.addText('“', {
          ...base,
          ...headFont,
          x: 0.8,
          y: 0.6,
          w: 2,
          h: 2,
          fontSize: 150,
          color: c.accent,
        });
        slide.addText(s.quote ?? '', {
          ...base,
          ...headFont,
          x: 1.4,
          y: 2.3,
          w: W - 2.8,
          h: 2.9,
          fontSize: (s.quote ?? '').length <= 120 ? 30 : 26,
          italic: true,
          bold: false,
          valign: 'middle',
        });
        rule(slide, 1.4, 5.45, 1.0, c.accent2);
        if (isText(s.attribution))
          slide.addText(`— ${s.attribution}`, {
            ...base,
            x: 1.4,
            y: 5.6,
            w: W - 2.8,
            h: 0.5,
            fontSize: 18,
            color: c.muted,
          });
        break;
      case 'timeline': {
        heading(slide, s.title);
        const ev = s.events ?? [];
        const LY = 4.1,
          n = ev.length;
        slide.addShape(pptx.ShapeType.line, {
          x: 1.0,
          y: LY,
          w: W - 2.0,
          h: 0,
          line: { color: c.muted, width: 2 },
        });
        ev.forEach((e, j) => {
          const cx = n === 1 ? W / 2 : 1.4 + ((W - 2.8) * j) / (n - 1);
          const above = j % 2 === 0;
          const lx = Math.min(Math.max(cx - 1.4, 0.4), W - 3.2);
          slide.addShape(
            pptx.ShapeType.line,
            above
              ? { x: cx, y: 3.7, w: 0, h: LY - 0.14 - 3.7, line: { color: c.muted, width: 1 } }
              : { x: cx, y: LY + 0.14, w: 0, h: 0.4, line: { color: c.muted, width: 1 } },
          );
          slide.addShape(pptx.ShapeType.ellipse, {
            x: cx - 0.14,
            y: LY - 0.14,
            w: 0.28,
            h: 0.28,
            fill: { color: c.accent },
            line: { color: c.bg, width: 2 },
          });
          slide.addText(
            [
              {
                text: e.label,
                options: { bold: true, color: c.accent, fontSize: 16, breakLine: true },
              },
              { text: e.text, options: { color: c.text, fontSize: 13 } },
            ],
            {
              ...base,
              x: lx,
              y: above ? 2.0 : 4.6,
              w: 2.8,
              h: 1.7,
              align: 'center',
              valign: above ? 'bottom' : 'top',
            },
          );
        });
        break;
      }
      case 'chart':
        heading(slide, s.title);
        if (s.chart) chartTo(slide, s.chart, 0.6, 1.7, W - 1.2, isText(s.caption) ? 4.3 : 4.95);
        if (isText(s.caption))
          slide.addText(s.caption, {
            ...base,
            x: 0.6,
            y: 6.1,
            w: W - 1.2,
            h: 0.5,
            fontSize: 14,
            color: c.muted,
            italic: true,
            align: 'center',
          });
        break;
      case 'sources': {
        heading(slide, s.title);
        const items = textList(s.sources).map((t) => t.replace(/^\[\d+\]\s*/, '')); // the list adds its own numbers
        slide.addText(
          items.map((t, j) => ({ text: `${j + 1}. ${t}`, options: { breakLine: true } })),
          {
            ...base,
            x: 0.6,
            y: 1.75,
            w: W - 1.2,
            h: 4.9,
            fontSize: 15,
            valign: 'top',
            paraSpaceAfter: 8,
          },
        );
        break;
      }
    }
    if (!(i === 0 && s.layout === 'title')) {
      slide.addText(footerTitle, {
        ...base,
        x: 0.6,
        y: FOOTER_Y,
        w: 9,
        h: 0.35,
        fontSize: 10,
        color: c.muted,
      });
      slide.addText(`${i + 1} / ${slides.length}`, {
        ...base,
        x: W - 1.8,
        y: FOOTER_Y,
        w: 1.2,
        h: 0.35,
        fontSize: 10,
        color: c.muted,
        align: 'right',
      });
    }
    if (isText(s.notes)) slide.addNotes(s.notes);
  });
  return pptx;
}

export const presentationTool: Tool = {
  name: 'make_presentation',
  description:
    'Create a designed .pptx. Research first (research tool), then write slide text. Themes: midnight, ocean, forest, sunset, paper, royal, mono, candy, dark, light; accent optional hex. Layouts: title(title,subtitle); section(title); bullets(title,bullets<=6); two-column(title,leftHeading,left,rightHeading,right); big-stat(title,stat,caption); image(title,image:{url,caption,credit} public png/jpg/gif,bullets<=4); quote(quote,attribution); timeline(title,events:[{label,text}]<=6); chart(title,chart:{type bar|pie|line|doughnut,labels,series:[{name,values}]}); sources(title,sources[]). Top-level sources[] appends a Sources slide. Add notes to content slides.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      theme: { type: 'string', enum: THEME_NAMES },
      accent: {
        type: 'string',
        description: 'Optional hex colour like 1E88E5 overriding the theme accent',
      },
      sources: {
        type: 'array',
        items: { type: 'string' },
        description: 'Citations "Title — url"; adds a Sources slide',
      },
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
            image: {
              type: 'object',
              properties: {
                url: { type: 'string' },
                caption: { type: 'string' },
                credit: { type: 'string' },
              },
              required: ['url'],
            },
            quote: { type: 'string' },
            attribution: { type: 'string' },
            events: {
              type: 'array',
              items: {
                type: 'object',
                properties: { label: { type: 'string' }, text: { type: 'string' } },
                required: ['label', 'text'],
              },
            },
            chart: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: [...CHART_TYPES] },
                labels: { type: 'array', items: { type: 'string' } },
                series: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      values: { type: 'array', items: { type: 'number' } },
                    },
                    required: ['name', 'values'],
                  },
                },
              },
              required: ['type', 'labels', 'series'],
            },
            sources: { type: 'array', items: { type: 'string' } },
            notes: { type: 'string' },
          },
          required: ['layout', 'title'],
        },
      },
    },
    required: ['title', 'slides'],
  },
  label: (a) =>
    `Designing “${a.title}” (${Array.isArray(a.slides) ? a.slides.length : '?'} slides)`,
  async run(args, ctx) {
    need(isText(args.title), 'title is required');
    const themeName: string = THEMES[args.theme] ? args.theme : 'dark'; // 'dark' was the old default
    const accent =
      isText(args.accent) && /^#?[0-9a-fA-F]{6}$/.test(args.accent.trim())
        ? args.accent.trim().replace('#', '')
        : undefined;
    const theme: Theme = { ...THEMES[themeName], ...(accent && { accent }) };
    const { slides: checked, problems } = checkSlides(args.slides, args.sources);
    need(!problems.length, `Fix these and call again: ${problems.join('; ')}`);
    const slides = expandSlides(checked, args.sources);

    // Fetch pictures first. A picture that fails falls back to bullets and is named in the result.
    const images = new Map<number, Picture>();
    const notes: string[] = [];
    const picSlides = slides
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.layout === 'image' && s.image);
    await mapPool(picSlides, 4, async ({ s, i }) => {
      try {
        images.set(i, await fetchImage({ fetch: ctx.fetch, signal: ctx.signal }, s.image!.url));
      } catch (e) {
        notes.push(
          `slide ${i + 1} picture not used (${(e as Error).message}); ${pictureFallback(s).kind} shown instead`,
        );
      }
    });

    const raw = (await build(args.title, slides, theme, images).write({
      outputType: 'nodebuffer',
    })) as Buffer;
    // Quality bar: re-open the finished file and confirm every slide made it in.
    const zip = await JSZip.loadAsync(raw);
    const slideFiles = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    need(
      slideFiles.length === slides.length,
      `file check failed: ${slideFiles.length} of ${slides.length} slides written`,
    );
    // pptxgenjs has no bullet colour option; Keynote then draws bullets black. Set accent bullets explicitly.
    for (const f of slideFiles) {
      const xml = await zip.file(f)!.async('string');
      zip.file(
        f,
        xml.replaceAll(
          '<a:buSzPct',
          `<a:buClr><a:srgbClr val="${theme.accent}"/></a:buClr><a:buSzPct`,
        ),
      );
    }
    const data = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

    const saved = saveNew(ctx.outDir, args.title, 'pptx', data, ctx.versions);
    const summary = `${slides.length} slides, ${themeName} theme`;
    const warn = notes.length ? ` Not fully done: ${notes.join('; ')}.` : '';
    return {
      content: `Saved ${saved.name} (${summary}, ${images.size} picture(s)). Checked: the file opens and has all ${slideFiles.length} slides.${warn}`,
      file: { ...saved, kind: 'pptx', summary },
    };
  },
};
