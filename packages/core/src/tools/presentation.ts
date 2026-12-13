import pptxgenModule from 'pptxgenjs';
import JSZip from 'jszip';
import type { Tool, ToolContext } from './types.js';
import { writeFileSync } from 'node:fs';
import { isText, need, saveNew, textList } from './util.js';
import type { fetchImage } from './media.js';
import { loadImages } from './document.js';
import { findImage } from './web.js';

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
  'sources', 'kpi'] as const;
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
  kpis?: { value: string; label: string }[];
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

// Cut text to max chars at a word boundary, ending with an ellipsis.
function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).trimEnd() + '…';
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const PREVIEW_IMG_BUDGET = 8 * 1024 * 1024; // bytes of pictures inlined in the preview; the rest show a grey box

// Self-contained HTML of the same slides (one 16:9 section each), so the app can show a deck without PowerPoint.
export function slidesPreviewHtml(
  title: string,
  slides: SlideIn[],
  c: Theme,
  images: Map<number, Picture>,
): string {
  let budget = PREVIEW_IMG_BUDGET;
  const list = (items?: string[]) => {
    const t = textList(items);
    return t.length ? `<ul>${t.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : '';
  };
  const pic = (i: number) => {
    const p = images.get(i);
    if (!p || p.data.length > budget) return '<div class="ph"></div>';
    budget -= p.data.length;
    return `<img src="data:${p.mime};base64,${p.data.toString('base64')}" alt="">`;
  };
  const body = (s: SlideIn, i: number) => {
    const t = `<h2>${esc(s.title)}</h2>`;
    switch (s.layout) {
      case 'title':
        return `<div class="mid"><h1>${esc(s.title)}</h1>${isText(s.subtitle) ? `<p class="sub">${esc(s.subtitle)}</p>` : ''}</div>`;
      case 'section':
        return `<div class="mid"><h1>${esc(s.title)}</h1></div>`;
      case 'two-column':
        return `${t}<div class="cols two"><div><h3>${esc(s.leftHeading ?? '')}</h3>${list(s.left)}</div><div><h3>${esc(s.rightHeading ?? '')}</h3>${list(s.right)}</div></div>`;
      case 'kpi':
        return `${t}<div class="kpis">${(s.kpis ?? []).map((k) => `<div><b>${esc(k.value)}</b><span>${esc(k.label)}</span></div>`).join('')}</div>`;
      case 'big-stat':
        return `${t}<div class="mid"><div class="stat">${esc(s.stat)}</div>${isText(s.caption) ? `<p class="sub">${esc(s.caption)}</p>` : ''}</div>`;
      case 'image':
        return `${t}<div class="cols">${images.has(i) ? `<figure>${pic(i)}${isText(s.image?.caption) ? `<figcaption>${esc(s.image!.caption)}</figcaption>` : ''}</figure>` : ''}<div>${list(s.bullets)}</div></div>`;
      case 'quote':
        return `<div class="mid"><blockquote>“${esc(s.quote)}”</blockquote>${isText(s.attribution) ? `<p class="sub">— ${esc(s.attribution)}</p>` : ''}</div>`;
      case 'timeline':
        return `${t}<ol class="tl">${(s.events ?? []).map((e) => `<li><b>${esc(e.label)}</b><span>${esc(e.text)}</span></li>`).join('')}</ol>`;
      case 'chart': {
        const ch = s.chart!;
        const max = Math.max(...ch.series.flatMap((x) => x.values), 1);
        return `${t}<div class="bars">${ch.labels
          .map(
            (l, k) =>
              `<div class="bar"><span>${esc(l)}</span>${ch.series.map((x) => `<i style="width:${Math.max(2, (Math.abs(x.values[k]) / max) * 100)}%">${esc(x.values[k])}</i>`).join('')}</div>`,
          )
          .join('')}</div>`;
      }
      case 'sources':
        return `${t}${list(s.sources)}`;
      default: {
        const items = textList(s.bullets);
        return asCards(items) && items.length
          ? `${t}<ul class="cards${items.length > 3 ? ' wide' : ''}">${items.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`
          : `${t}${list(s.bullets)}`;
      }
    }
  };
  const vars = (t: Theme) => `--bg:#${t.bg};--text:#${t.text};--accent:#${t.accent};--accent2:#${t.accent2};--muted:#${t.muted};--surface:#${t.surface}`;
  const css = `:root{${vars(c)}}
*{box-sizing:border-box}body{margin:0;padding:24px;background:#888;display:flex;flex-direction:column;align-items:center;gap:24px;font-family:${c.body},sans-serif}
section{width:min(960px,100%);aspect-ratio:16/9;background:var(--bg);color:var(--text);padding:5% 6%;position:relative;overflow:hidden;container-type:inline-size;box-shadow:0 4px 20px #0006}
h1,h2,h3{font-family:${c.head},serif;margin:0}h1{font-size:6cqw;color:var(--text)}h2{font-size:3.6cqw;margin-bottom:3cqw;border-left:.6cqw solid var(--accent);padding-left:1.6cqw}h3{font-size:2.2cqw;color:var(--accent2);margin-bottom:1cqw}
ul{margin:0;padding-left:2.4cqw;font-size:2.4cqw;line-height:1.5}li::marker{color:var(--accent)}.sub{font-size:2.6cqw;color:var(--muted)}.mid{height:100%;display:flex;flex-direction:column;justify-content:center}
.mid h1{border-bottom:.5cqw solid var(--accent);padding-bottom:1.5cqw;width:fit-content;max-width:100%}.cols{display:flex;gap:4cqw}.cols>*{flex:1}figure{margin:0}img,.ph{width:100%;max-height:48cqw;object-fit:contain;display:block;background:var(--surface)}.ph{height:24cqw}figcaption{font-size:1.6cqw;color:var(--muted);margin-top:.8cqw}
.stat{font-size:14cqw;font-weight:700;color:var(--accent);font-family:${c.head},serif}blockquote{margin:0;font-size:3.6cqw;font-style:italic;font-family:${c.head},serif}.tl{font-size:2.3cqw;line-height:1.6;padding-left:2.4cqw}.tl b{color:var(--accent)}
.bar{display:flex;align-items:center;gap:1.5cqw;font-size:2cqw;margin:.8cqw 0}.bar span{flex:none;width:16cqw;color:var(--muted)}.bar i{font-style:normal;background:var(--accent);color:var(--bg);padding:.4cqw 1cqw;border-radius:.4cqw;white-space:nowrap}.bar i+i{background:var(--accent2)}
.n{position:absolute;right:2.5%;bottom:3%;font-size:1.6cqw;color:var(--muted)}
.cards{list-style:none;padding:0;display:grid;gap:1.6cqw;counter-reset:card}.cards.wide{grid-template-columns:1fr 1fr}
.cards li{counter-increment:card;display:flex;align-items:center;gap:2cqw;min-height:11.5cqw;padding:1.4cqw 2cqw;background:var(--surface);border-left:.6cqw solid var(--accent);border-radius:.8cqw;font-size:2.3cqw;line-height:1.4}
.cards li:nth-child(even){border-color:var(--accent2)}.cards li::before{content:counter(card,decimal-leading-zero);font-weight:700;font-size:2.8cqw;font-family:${c.head},serif;color:var(--accent)}.cards li:nth-child(even)::before{color:var(--accent2)}
.two>div{background:var(--surface);border-top:.6cqw solid var(--accent);border-radius:.8cqw;padding:2.4cqw;min-height:34cqw}.two>div+div{border-color:var(--accent2)}
.tl{list-style:none;padding:0;display:flex;gap:1.4cqw;margin-top:6cqw}.tl li{flex:1;border-top:.5cqw solid var(--accent);padding-top:2cqw;position:relative;line-height:1.4}.tl li::before{content:"";position:absolute;top:-1.15cqw;left:0;width:1.8cqw;height:1.8cqw;border-radius:50%;background:var(--accent)}.tl b{display:block;font-size:2.8cqw}
body.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));align-content:start}body.grid section{cursor:pointer}
section:fullscreen{width:100vw;border:0}
.kpis{display:flex;gap:2cqw;margin-top:5cqw}.kpis div{flex:1;text-align:center;background:var(--surface);border-top:.6cqw solid var(--accent);border-radius:.8cqw;padding:5cqw 1cqw}.kpis b{display:block;font-size:6cqw;color:var(--accent)}.kpis span{font-size:2cqw;color:var(--muted)}
.bar-hint{position:fixed;left:8px;bottom:6px;font:12px sans-serif;color:#fff;background:#0009;border-radius:6px;padding:3px 8px}`;
  // Theme switching reuses the deck's own variables, so every slide changes at once.
  const themes = JSON.stringify([vars(c), ...Object.values(THEMES).map(vars)]);
  const controls = `<div class="bar-hint">← → move · G grid · F fullscreen · T theme</div><script>
const s=[...document.querySelectorAll('section')],t=${themes};let i=0,k=0;
const go=n=>{i=Math.max(0,Math.min(s.length-1,n));s[i].scrollIntoView({block:'center',behavior:'smooth'})};
addEventListener('keydown',e=>{const key=e.key.toLowerCase();
if(key==='arrowright'||key==='arrowdown'||key===' '){e.preventDefault();go(i+1)}
else if(key==='arrowleft'||key==='arrowup'){e.preventDefault();go(i-1)}
else if(key==='g')document.body.classList.toggle('grid')
else if(key==='f')document.fullscreenElement?document.exitFullscreen():s[i].requestFullscreen()
else if(key==='t')document.documentElement.style.cssText=t[k=(k+1)%t.length]});
s.forEach((el,n)=>el.addEventListener('click',()=>{const was=document.body.classList.remove('grid');i=n;el.scrollIntoView({block:'center'})}));
document.addEventListener('fullscreenchange',()=>document.fullscreenElement||go(i));
</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${css}</style></head><body>${slides
    .map((s, i) => `<section aria-label="Slide ${i + 1}">${body(s, i)}<span class="n">${i + 1}</span></section>`)
    .join('')}${controls}</body></html>`;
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
  const panel = (slide: Slide, x: number, y: number, w: number, h: number, edge = c.accent) => {
    slide.addShape(pptx.ShapeType.rect, { x, y, w, h, fill: { color: c.surface }, line: { color: c.surface } });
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
      slide.addText(text, { ...base, x: x + 1.1, y, w: w - 1.25, h, fontSize: cols === 1 ? 22 : 17, valign: 'middle' });
    });
  };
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
          bulletsAt(slide, textList(s.bullets), 8.4, 1.8, 4.3, 4.6, 19);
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
  if (!checkSlides([s]).problems.length) return [s];
  const title = capText(isText(s?.title) ? s.title : '', 70);
  const events = Array.isArray(s?.events) ? s.events.map((e) => `${e?.label ?? ''}: ${e?.text ?? ''}`) : [];
  const items = [...textList(s?.bullets), ...textList(s?.left), ...textList(s?.right), ...events]
    .concat([s?.stat, s?.caption, s?.quote, s?.subtitle].filter(isText))
    .flatMap((t) => t.match(/\S.{0,138}(?=\s|$)|\S{1,139}/g) ?? []); // long points wrap onto more lines
  const pages = items.length
    ? Array.from({ length: Math.ceil(items.length / 6) }, (_, k) => ({ layout: 'bullets', title, bullets: items.slice(k * 6, k * 6 + 6) }))
    : [{ layout: 'section', title }];
  return (pages as SlideIn[]).filter((page) => !checkSlides([page]).problems.length);
}

// Image slides may name what to show instead of a link. One that finds nothing becomes a text slide.
async function addPictures(slides: unknown, ctx: Pick<ToolContext, 'fetch' | 'signal'>) {
  if (!Array.isArray(slides)) return;
  await Promise.all(
    slides.map(async (s: SlideIn) => {
      if (s?.layout !== 'image' || !isText(s.image?.query) || isText(s.image?.url)) return;
      const found = await findImage(ctx, s.image!.query!);
      if (found) s.image = { ...s.image, url: found.url, credit: found.credit };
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
      .filter(({ s }) => s.layout === 'image' && s.image);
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
    const preview = saved.path.replace(/\.pptx$/, '.preview.html');
    writeFileSync(preview, slidesPreviewHtml(args.title, slides, theme, images));
    const summary = `${slides.length} slides, ${themeName} theme`;
    const warn = notes.length ? ` Not fully done: ${notes.join('; ')}.` : '';
    return {
      content: `Saved ${saved.name} (${summary}, ${images.size} picture(s)). Checked: the file opens and has all ${slideFiles.length} slides.${warn}`,
      file: { ...saved, kind: 'pptx', summary, preview },
    };
  },
};
