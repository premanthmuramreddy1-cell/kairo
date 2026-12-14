import pptxgenModule from 'pptxgenjs';
import JSZip from 'jszip';
import type { Tool, ToolContext } from './types.js';
import { writeFileSync } from 'node:fs';
import { isText, need, saveNew, textList } from './util.js';
import type { fetchImage } from './media.js';
import { loadImages } from './document.js';
import { findImage } from './web.js';
import { animate } from './deck-motion.js';
import { deckHtml } from './deck-html.js';
import { crc32, deflateSync } from 'node:zlib';

// pptxgenjs ships CommonJS-shaped types; at runtime the ESM build's default export is the class itself.
const PptxGenJS = ((pptxgenModule as any).default ?? pptxgenModule) as typeof pptxgenModule.default;
type Slide = ReturnType<InstanceType<typeof PptxGenJS>['addSlide']>;
type Picture = Awaited<ReturnType<typeof fetchImage>>;

export interface Theme {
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
  aurora: {
    bg: '0B0F2A',
    text: 'F3F5FF',
    muted: 'A4ABD1',
    accent: '7C5CFF',
    accent2: '2FE6C8',
    surface: '171D45',
    head: 'Trebuchet MS',
    body: 'Arial',
  },
  sakura: {
    bg: 'FFF5F7',
    text: '3A1C2B',
    muted: '8A6172',
    accent: 'E8517F',
    accent2: '9B6BD6',
    surface: 'FFFFFF',
    head: 'Georgia',
    body: 'Arial',
  },
  neon: {
    bg: '08080F',
    text: 'F5F7FF',
    muted: '9AA0C3',
    accent: 'FF2BD6',
    accent2: '21F3FF',
    surface: '15152A',
    head: 'Trebuchet MS',
    body: 'Arial',
  },
  noir: {
    bg: '0C0C0D',
    text: 'F6F3EC',
    muted: 'A09C92',
    accent: 'E3B341',
    accent2: 'C9C5BA',
    surface: '19191B',
    head: 'Georgia',
    body: 'Arial',
  },
  lavender: {
    bg: 'F6F3FF',
    text: '251B45',
    muted: '6E6590',
    accent: '7454E8',
    accent2: 'E86FB0',
    surface: 'FFFFFF',
    head: 'Georgia',
    body: 'Arial',
  },
  emerald: {
    bg: '04201A',
    text: 'EEFBF5',
    muted: '94BCAE',
    accent: '34E3A0',
    accent2: 'F2C14E',
    surface: '0B362C',
    head: 'Georgia',
    body: 'Arial',
  },
  sandstone: {
    bg: 'FBF4EA',
    text: '33261A',
    muted: '7C6A55',
    accent: 'C4622D',
    accent2: '2D7D74',
    surface: 'FFFDF9',
    head: 'Georgia',
    body: 'Arial',
  },
  arctic: {
    bg: 'EEF6FB',
    text: '0F2536',
    muted: '5B7488',
    accent: '0B84D8',
    accent2: '14B8A6',
    surface: 'FFFFFF',
    head: 'Trebuchet MS',
    body: 'Arial',
  },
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
  'sources', 'kpi', 'cards'] as const;
const CHART_TYPES = ['bar', 'pie', 'line', 'doughnut'] as const;
type Layout = (typeof LAYOUTS)[number];
export interface SlideIn {
  layout: Layout;
  title: string;
  subtitle?: string;
  bullets?: string[];
  leftHeading?: string;
  left?: string[];
  rightHeading?: string;
  right?: string[];
  stat?: string;
  kpis?: { value: string; label: string }[];
  takeaway?: string;
  cards?: { heading: string; detail: string }[];
  caption?: string;
  image?: { url: string; query?: string; caption?: string; credit?: string };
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
    else if (s.title.length > 90) problems.push(`${n}: title over 90 characters`);
    for (const [key, list] of [
      ['bullets', s?.bullets],
      ['left', s?.left],
      ['right', s?.right],
    ] as const) {
      const items = textList(list);
      if (items.length > 6) problems.push(`${n}: ${key} has ${items.length} items, keep it to 6`);
      if (items.some((b) => b.length > 230))
        problems.push(`${n}: a ${key} item is over 230 characters`);
    }
    if (s?.layout === 'bullets' && !textList(s.bullets).length)
      problems.push(`${n}: bullets layout needs bullets`);
    if (s?.layout === 'two-column' && (!textList(s.left).length || !textList(s.right).length))
      problems.push(`${n}: two-column needs left and right items`);
    if (s?.layout === 'big-stat' && !isText(s.stat))
      problems.push(`${n}: big-stat needs a stat like "70%"`);
    if (s?.layout === 'cards') {
      const list = Array.isArray(s.cards) ? s.cards : [];
      if (list.length < 2 || list.length > 4 || list.some((k) => !isText(k?.heading) || !isText(k?.detail) || k.heading.length > 48 || k.detail.length > 360))
        problems.push(`${n}: cards needs 2-4 entries, each a short heading and a detail under 230 characters`);
    }
    if (s?.layout === 'kpi') {
      const list = Array.isArray(s.kpis) ? s.kpis : [];
      if (list.length < 2 || list.length > 4 || list.some((k) => !isText(k?.value) || !isText(k?.label) || k.value.length > 12 || k.label.length > 60))
        problems.push(`${n}: kpi needs 2-4 entries, each a short value and label`);
    }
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

// `amount` of the second colour laid over the first, both "rrggbb".
const mix = (under: string, over: string, amount: number) =>
  [0, 2, 4].map((i) => Math.round(parseInt(under.slice(i, i + 2), 16) * (1 - amount) + parseInt(over.slice(i, i + 2), 16) * amount).toString(16).padStart(2, '0')).join('');

// The largest size at which the text fits its box: a character is about half an em, a line 1.25 em.
export function fitSize(text: string, w: number, h: number, max: number, min = 10): number {
  for (let size = max; size > min; size--) {
    const perLine = Math.max(1, Math.floor((w * 72) / (size * 0.52)));
    const lines = text.split('\n').reduce((n, part) => n + Math.max(1, Math.ceil(part.length / perLine)), 0);
    if ((lines * size * 1.25) / 72 <= h) return size;
  }
  return min;
}

// A model sometimes splits one sentence across two points: the second half starts small.
export function rejoin(points: unknown): string[] {
  const out: string[] = [];
  const junk = (p: string) => !/[\p{L}\p{N}]{2,}/u.test(p) || /^(notes?|title|takeaway|bullets?|image|layout|caption)\s*:?$/i.test(p);
  for (const point of textList(points).filter((p) => !junk(p))) {
    const last = out.at(-1);
    // Only a clear case: it starts small and closes a sentence the one before left open.
    if (last && /^[a-z]{2,}\s.*[.!?]$/.test(point) && !/[.!?:;]$/.test(last)) out[out.length - 1] = `${last} ${point}`;
    else out.push(point);
  }
  return out;
}

// Cut text to max chars at a word boundary, ending with an ellipsis.
function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).trimEnd() + '…';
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

// Cards suit up to six short points.
const asCards = (items: string[]) => items.length <= 6 && items.every((t) => t.length <= 150);

// A soft diagonal wash with an accent glow, as a small PNG the slide stretches to fill.
function backdrop(c: Theme, variant = 0): string {
  // Where the two glows sit, so neighbouring slides do not look alike.
  const [tx, ty, lx, ly] = [[0.9, -0.1, 0, 1.1], [0.05, -0.05, 1, 1.05], [0.55, -0.35, 0.95, 0.85]][variant % 3];
  const w = 160, h = 90;
  const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const base = rgb(c.bg), glow = rgb(c.accent), low = rgb(c.accent2);
  const rows = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const top = Math.max(0, 1 - Math.hypot((x - w * tx) / (w * 0.6), (y - h * ty) / (h * 0.8))) * 0.3;
      const bottom = Math.max(0, 1 - Math.hypot((x - w * lx) / (w * 0.55), (y - h * ly) / (h * 0.75))) * 0.22;
      for (let k = 0; k < 3; k++)
        rows[y * (w * 3 + 1) + 1 + x * 3 + k] = Math.round(base[k] + (glow[k] - base[k]) * top + (low[k] - base[k]) * bottom);
    }
  const block = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), block('IHDR', head), block('IDAT', deflateSync(rows)), block('IEND', Buffer.alloc(0))]);
  return `image/png;base64,${png.toString('base64')}`;
}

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
      { ...base, x, y, w, h, fontSize: fitSize(items.join('\n'), w - 0.3, h - items.length * 0.14, size), valign: 'top', paraSpaceAfter: 10 },
    );
  const panel = (slide: Slide, x: number, y: number, w: number, h: number, edge = c.accent) => {
    // pptxgenjs rewrites the shadow it is given, so each shape gets its own.
    const shadow = { type: 'outer' as const, blur: 14, offset: 5, angle: 90, color: '000000', opacity: 0.22 };
    slide.addShape(pptx.ShapeType.rect, { x, y, w, h, fill: { color: c.surface }, line: { color: c.surface }, shadow });
    slide.addShape(pptx.ShapeType.rect, { x, y, w: 0.09, h, fill: { color: edge }, line: { color: edge } });
  };
  // Short points become numbered cards that fill the slide; long ones stay a plain list so they still fit.
  const pointsAt = (slide: Slide, items: string[]) => {
    if (!asCards(items)) return bulletsAt(slide, items, 0.6, 1.75, W - 1.2, 5.0);
    const cols = items.length > 3 ? 2 : 1;
    const rows = Math.ceil(items.length / cols);
    const gap = 0.22;
    const w = (W - 1.2 - gap * (cols - 1)) / cols;
    const h = Math.min(1.5, (4.95 - gap * (rows - 1)) / rows);
    const top = 1.75 + (4.95 - rows * h - gap * (rows - 1)) / 2;
    items.forEach((text, k) => {
      const x = 0.6 + (k % cols) * (w + gap);
      const y = top + Math.floor(k / cols) * (h + gap);
      panel(slide, x, y, w, h, k % 2 ? c.accent2 : c.accent);
      slide.addText(String(k + 1).padStart(2, '0'), {
        ...base, ...headFont, x: x + 0.25, y, w: 0.8, h, fontSize: 24, color: k % 2 ? c.accent2 : c.accent, valign: 'middle',
      });
      slide.addText(text, { ...base, x: x + 1.1, y, w: w - 1.25, h, fontSize: fitSize(text, w - 1.35, h - 0.1, cols === 1 ? 22 : 17), valign: 'middle' });
    });
  };
  const takeaway = (slide: Slide, text: string) =>
    slide.addText(text, { ...base, x: 0.6, y: 1.31, w: W - 1.2, h: 0.42, fontSize: fitSize(text, W - 1.4, 0.4, 15, 10), color: c.muted, italic: true });
  const heading = (slide: Slide, text: string) => {
    slide.addText(text, {
      ...base,
      ...headFont,
      x: 0.6,
      y: 0.45,
      w: W - 1.2,
      h: 0.9,
      // One line only: a 32pt heading wraps past ~50 characters and runs into the accent rule.
      fontSize: text.length <= 50 ? 32 : text.length <= 60 ? 26 : text.length <= 78 ? 22 : 19,
    });
    rule(slide, 0.6, 1.23, 1.1);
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

  const washes = [0, 1, 2].map((v) => backdrop(c, v));
  slides.forEach((s, i) => {
    const slide = pptx.addSlide();
    slide.background = { data: washes[i % 3] };
    const bleed = s.layout === 'image' ? images.get(i) : undefined; // a photo down the whole left side
    if (s.layout !== 'title' && !bleed)
      slide.addText(String(i + 1).padStart(2, '0'), { ...base, fontFace: c.head, bold: true, x: W - 4.2, y: 5.55, w: 4, h: 1.9, fontSize: 120, color: mix(c.bg, c.accent, 0.13), align: 'right' });
    const cover = s.layout === 'title' ? images.get(i) : undefined;
    // The big-figure slide is centred, so its line goes centred underneath.
    if (isText(s.takeaway) && s.layout === 'big-stat') slide.addText(s.takeaway, { ...base, x: 1.5, y: 6.35, w: W - 3, h: 0.5, fontSize: fitSize(s.takeaway, W - 3.2, 0.45, 15, 10), color: c.muted, italic: true, align: 'center' });
    else if (isText(s.takeaway) && s.layout !== 'title' && !bleed) takeaway(slide, s.takeaway);
    switch (s.layout) {
      case 'cards': {
        heading(slide, s.title);
        const list = s.cards ?? [];
        const w = (W - 1.2 - 0.24 * (list.length - 1)) / list.length;
        list.forEach((card, n) => {
          const x = 0.6 + n * (w + 0.24);
          const tone = n % 2 ? c.accent2 : c.accent;
          panel(slide, x, 1.95, w, 4.75, tone);
          slide.addText(String(n + 1).padStart(2, '0'), { ...base, ...headFont, x: x + 0.25, y: 2.2, w: w - 0.4, h: 0.8, fontSize: 30, color: tone });
          slide.addText(card.heading, { ...base, ...headFont, x: x + 0.25, y: 3.05, w: w - 0.4, h: 0.9, fontSize: fitSize(card.heading, w - 0.5, 0.85, list.length > 3 ? 17 : 20), valign: 'top' });
          slide.addText(card.detail, { ...base, x: x + 0.25, y: 4.0, w: w - 0.42, h: 2.55, fontSize: fitSize(card.detail, w - 0.55, 2.3, list.length > 3 ? 14 : 17), color: c.text, valign: 'top', lineSpacingMultiple: 1.15 });
        });
        break;
      }
      case 'title':
        if (cover) {
          const white = { ...base, color: 'FFFFFF' };
          slide.addImage({ data: `data:${cover.mime};base64,${cover.data.toString('base64')}`, x: 0, y: 0, w: cover.width / 100, h: cover.height / 100, sizing: { type: 'cover', w: W, h: 7.5 } });
          slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: W, h: 7.5, fill: { color: '000000', transparency: 45 }, line: { type: 'none' } });
          slide.addText(s.title, { ...white, fontFace: c.head, bold: true, x: 0.9, y: 2.0, w: W - 3, h: 2.3, fontSize: s.title.length <= 40 ? 54 : 42, valign: 'bottom' });
          rule(slide, 1.0, 4.5, 1.8);
          if (s.subtitle) slide.addText(s.subtitle, { ...white, x: 0.9, y: 4.75, w: W - 3, h: 1.2, fontSize: 22, valign: 'top' });
          break;
        }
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
        pointsAt(slide, textList(s.bullets));
        break;
      case 'two-column':
        heading(slide, s.title);
        [
          [s.leftHeading, s.left, 0.6],
          [s.rightHeading, s.right, 6.9],
        ].forEach(([h, items, x], side) => {
          panel(slide, x as number, 1.75, 5.83, 4.95, side ? c.accent2 : c.accent);
          if (isText(h))
            slide.addText(h, {
              ...base,
              ...headFont,
              x: (x as number) + 0.25,
              y: 1.95,
              w: 5.4,
              h: 0.6,
              fontSize: 22,
              color: side ? c.accent2 : c.accent,
            });
          bulletsAt(slide, textList(items), (x as number) + 0.45, 2.7, 5.2, 3.85, 19);
        });
        break;
      case 'kpi': {
        heading(slide, s.title);
        const list = s.kpis ?? [];
        const w = (W - 1.2 - 0.25 * (list.length - 1)) / list.length;
        list.forEach((k, n) => {
          const x = 0.6 + n * (w + 0.25);
          panel(slide, x, 2.4, w, 3.2, n % 2 ? c.accent2 : c.accent);
          slide.addText(k.value, { ...base, ...headFont, x, y: 2.8, w, h: 1.4, fontSize: list.length > 3 ? 40 : 54, color: n % 2 ? c.accent2 : c.accent, align: 'center' });
          slide.addText(k.label, { ...base, x: x + 0.2, y: 4.3, w: w - 0.4, h: 1.0, fontSize: 16, color: c.muted, align: 'center', valign: 'top' });
        });
        break;
      }
      case 'big-stat':
        [3.9, 3.1].forEach((d, n) => slide.addShape(pptx.ShapeType.ellipse, { x: W / 2 - d / 2, y: 3.15 - d / 2, w: d, h: d, fill: { type: 'none' } as any, line: { color: n ? c.accent : c.accent2, width: n ? 2.5 : 1, transparency: n ? 45 : 65 } }));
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
            y: 5.2,
            w: W - 3,
            h: 1.1,
            fontSize: fitSize(s.caption, W - 3.4, 1.0, 26, 14),
            align: 'center',
          });
        break;
      case 'image': {
        const pic = images.get(i);
        if (!pic) {
          heading(slide, s.title);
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
        const side = 5.7;
        slide.addImage({ data: `data:${pic.mime};base64,${pic.data.toString('base64')}`, x: 0, y: 0, w: pic.width / 100, h: pic.height / 100, sizing: { type: 'cover', w: side, h: 7.5 } });
        const cap = [s.image?.caption, s.image?.credit && `Image: ${s.image.credit}`].filter(isText).join('  ·  ');
        if (cap) {
          slide.addShape(pptx.ShapeType.rect, { x: 0, y: 6.85, w: side, h: 0.65, fill: { color: '000000', transparency: 35 }, line: { type: 'none' } });
          slide.addText(cap, { ...base, x: 0.2, y: 6.88, w: side - 0.3, h: 0.58, fontSize: fitSize(cap, side - 0.45, 0.55, 11, 8), color: 'FFFFFF', italic: true });
        }
        const x = side + 0.5, w = W - side - 1;
        slide.addText(s.title, { ...base, ...headFont, x, y: 0.55, w, h: 1.55, fontSize: fitSize(s.title, w - 0.2, 1.45, 32, 20), valign: 'bottom' });
        rule(slide, x + 0.1, 2.2, 1.1);
        if (isText(s.takeaway)) slide.addText(s.takeaway, { ...base, x, y: 2.4, w, h: 0.9, fontSize: fitSize(s.takeaway, w - 0.2, 0.85, 16, 11), color: c.muted, italic: true, valign: 'top' });
        if (textList(s.bullets).length) bulletsAt(slide, textList(s.bullets), x, 3.45, w, 3.6, 19);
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

// The one fault worth another model call: most slides carry next to nothing. Empty when the deck passes.
export function deckGaps(slides: SlideIn[]): string[] {
  const bullets = slides.filter((s) => s.layout === 'bullets');
  const thin = bullets.filter((s) => textList(s.bullets).length < 3).length;
  return slides.length >= 5 && thin > bullets.length / 2 ? [`${thin} of ${bullets.length} bullet slides have under 3 points`] : [];
}

// Speaker notes come from the slide's own words when the model left them out: no second call for them.
function withNotes(s: SlideIn): SlideIn {
  const points = [...textList(s.bullets), ...textList(s.left), ...textList(s.right)];
  return isText(s.notes) || !points.length ? s : { ...s, notes: points.join('. ') };
}

// A slide that would be refused becomes plain ones holding all the same words.
export function repairSlide(s: SlideIn): SlideIn[] {
  if (s) for (const key of ['bullets', 'left', 'right'] as const) if (Array.isArray(s[key])) s = { ...s, [key]: rejoin(s[key]) };
  if (!checkSlides([s]).problems.length) return [s];
  const title = capText(isText(s?.title) ? s.title : '', 90);
  const events = Array.isArray(s?.events) ? s.events.map((e) => `${e?.label ?? ''}: ${e?.text ?? ''}`) : [];
  events.push(...(Array.isArray(s?.cards) ? s.cards.map((c) => `${c?.heading ?? ''}: ${c?.detail ?? ''}`) : []));
  const items = [...textList(s?.bullets), ...textList(s?.left), ...textList(s?.right), ...events]
    .concat([s?.stat, s?.caption, s?.quote, s?.subtitle].filter(isText))
    .flatMap((t) => t.match(/\S.{0,228}(?=\s|$)|\S{1,229}/g) ?? []); // very long points wrap onto more lines
  const pages = items.length
    ? Array.from({ length: Math.ceil(items.length / 6) }, (_, k) => ({ layout: 'bullets', title, bullets: items.slice(k * 6, k * 6 + 6) }))
    : [{ layout: 'section', title }];
  return (pages as SlideIn[]).filter((page) => !checkSlides([page]).problems.length);
}

const STOP = new Set('the and for with from that this into your you how why what are its their our new of to in on a an is by vs'.split(' '));
const significant = (title: unknown) => String(title ?? '').toLowerCase().match(/[a-z]{3,}/g)?.filter((w) => !STOP.has(w)) ?? [];

// A deck with no cover picture gets one on the word its slide titles share. Other slides only get the
// pictures their writer named: stock search cannot illustrate an abstract point without going wrong.
export function coverPicture(slides: SlideIn[]): void {
  if (slides.length < 4 || slides[0]?.layout !== 'title' || slides[0].image) return;
  const counts = new Map<string, number>();
  for (const s of slides) for (const word of new Set(significant(s?.title))) counts.set(word, (counts.get(word) ?? 0) + 1);
  const words = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([word]) => word);
  if (words.length) slides[0].image = { query: words.join(' ') } as SlideIn['image'];
}

// Image slides may name what to show instead of a link. One that finds nothing becomes a text slide.
async function addPictures(slides: unknown, ctx: Pick<ToolContext, 'fetch' | 'signal'>) {
  if (!Array.isArray(slides)) return;
  coverPicture(slides as SlideIn[]);
  // One picture, one slide: a link used again is looked up afresh from that slide's own title.
  const taken = new Set<string>();
  for (const s of slides as SlideIn[]) {
    const url = isText(s?.image?.url) ? s.image!.url!.trim() : '';
    if (!url) continue;
    if (taken.has(url)) s.image = { query: isText(s.image!.query) ? s.image!.query : s.title } as SlideIn['image'];
    else taken.add(url);
  }
  await Promise.all(
    slides.map(async (s: SlideIn) => {
      if ((s?.layout !== 'image' && s?.layout !== 'title') || !isText(s.image?.query) || isText(s.image?.url)) return;
      const found = await findImage(ctx, s.image!.query!, taken, s.layout === 'title');
      if (found) s.image = { ...s.image, url: found.url, credit: found.credit };
      else if (s.layout === 'title') delete s.image;
      else s.layout = textList(s.bullets).length ? 'bullets' : 'section';
    }),
  );
}

export const presentationTool: Tool = {
  name: 'make_presentation',
  description:
    'Create a designed .pptx from your slide text. Themes: midnight, ocean, forest, sunset, paper, royal, mono, candy, dark, light; accent optional hex. Layouts: title(title,subtitle); section(title); bullets(title,bullets<=6); two-column(title,leftHeading,left,rightHeading,right); big-stat(title,stat,caption); kpi(title,kpis:[{value,label}] 2-4); image(title,image:{query: what to show, caption},bullets<=4); quote(quote,attribution); timeline(title,events:[{label,text}]<=6); chart(title,chart:{type bar|pie|line|doughnut,labels,series:[{name,values}]}); sources(title,sources[]). Top-level sources[] appends a Sources slide. Add speaker notes (2-3 sentences) to content slides.',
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
            kpis: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } } } },
            caption: { type: 'string' },
            image: {
              type: 'object',
              properties: {
                query: { type: 'string' },
                url: { type: 'string' },
                caption: { type: 'string' },
                credit: { type: 'string' },
              },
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
    await addPictures(args.slides, ctx);
    const wanted = ctx.hurry && Array.isArray(args.slides) ? args.slides.flatMap(repairSlide).slice(0, 20) : args.slides;
    const { slides: checked, problems } = checkSlides(wanted, args.sources);
    if (ctx.strict && !ctx.gated && !problems.length) {
      const gaps = deckGaps(checked);
      if (gaps.length) {
        ctx.gated = true; // once: a second try is accepted as it comes
        need(false, `Make the deck stronger and call again: ${gaps.join('; ')}`);
      }
    }
    need(!problems.length, `Fix these and call again: ${problems.join('; ')}`);
    const slides = expandSlides(checked, args.sources).map(withNotes);

    // Fetch pictures first. A picture that fails falls back to bullets and is named in the result.
    const images = new Map<number, Picture>();
    const notes: string[] = [];
    const picSlides = slides
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => (s.layout === 'image' || s.layout === 'title') && isText(s.image?.url));
    const { pics, failed } = await loadImages(
      picSlides.map(({ s }) => s.image!.url),
      ctx,
    );
    for (const { s, i } of picSlides) {
      const pic = pics.get(s.image!.url);
      if (pic) images.set(i, pic);
      else
        notes.push(
          `slide ${i + 1} picture not used (${failed.get(s.image!.url)}); ${pictureFallback(s).kind} shown instead`,
        );
    }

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
    const size = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(await zip.file('ppt/presentation.xml')!.async('string'));
    for (const f of slideFiles) {
      const faded = (await zip.file(f)!.async('string')).replace('</p:clrMapOvr>', '</p:clrMapOvr><p:transition spd="med"><p:fade/></p:transition>');
      const xml = animate(faded, Number(size?.[1] ?? 12_192_000), Number(size?.[2] ?? 6_858_000));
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
    const preview = saved.path.replace(/\.pptx$/, '.preview.html');
    writeFileSync(preview, deckHtml(args.title, slides, [theme, ...Object.values(THEMES)], images));
    const summary = `${slides.length} slides, ${themeName} theme`;
    const warn = notes.length ? ` Not fully done: ${notes.join('; ')}.` : '';
    return {
      content: `Saved ${saved.name} (${summary}, ${images.size} picture(s)). Checked: the file opens and has all ${slideFiles.length} slides.${warn}`,
      file: { ...saved, kind: 'pptx', summary, preview },
    };
  },
};
