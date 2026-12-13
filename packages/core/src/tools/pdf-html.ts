// Print-first HTML for a PDF. The desktop app renders it with the Chromium it already ships.
import type { Palette, SectionIn } from './document.js';
import { isText, textList } from './util.js';

type Pic = { data: Buffer; mime: string };
export type Stat = { value: string; label: string };
export type Bars = { labels: string[]; values: number[]; title?: string };
export type RichSection = SectionIn & { stats?: Stat[]; chart?: Bars };

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);
const colour = (v: string) => (v.startsWith('#') ? v : `#${v}`);

function stats(list: Stat[] | undefined) {
  const rows = Array.isArray(list) ? list.filter((s) => isText(s?.value) && isText(s?.label)).slice(0, 4) : [];
  return rows.length
    ? `<div class="kpis">${rows.map((s) => `<div class="kpi"><b>${esc(s.value)}</b><span>${esc(s.label)}</span></div>`).join('')}</div>`
    : '';
}

function bars(c: Bars | undefined) {
  if (!c || !Array.isArray(c.labels) || !Array.isArray(c.values)) return '';
  const rows = c.labels.slice(0, 10).map((l, i) => ({ l, v: Number(c.values[i]) })).filter((r) => Number.isFinite(r.v));
  if (!rows.length) return '';
  const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
  return `<figure class="chart">${isText(c.title) ? `<figcaption>${esc(c.title)}</figcaption>` : ''}<svg viewBox="0 0 600 ${rows.length * 30}" width="100%" role="img">${rows
    .map((r, i) => {
      const w = Math.max(2, (Math.abs(r.v) / max) * 380);
      return `<text x="140" y="${i * 30 + 19}" text-anchor="end">${esc(String(r.l).slice(0, 22))}</text><rect x="150" y="${i * 30 + 5}" width="${w}" height="20" rx="3"/><text x="${158 + w}" y="${i * 30 + 19}">${esc(r.v)}</text>`;
    })
    .join('')}</svg></figure>`;
}

export function pdfHtml(opts: {
  title: string;
  subtitle?: string;
  palette: Palette;
  sections: RichSection[];
  images: Map<SectionIn, Pic>;
  refs: string[];
  date: string;
}): string {
  const p = opts.palette;
  const section = (s: RichSection) => {
    const pic = opts.images.get(s);
    const rows = Array.isArray(s.table) ? s.table.filter((r) => Array.isArray(r) && r.length) : [];
    return `<section>${isText(s.heading) ? `<h2>${esc(s.heading)}</h2>` : ''}${isText(s.subheading) ? `<h3>${esc(s.subheading)}</h3>` : ''}${stats(s.stats)}${
      pic
        ? `<figure><img src="data:${pic.mime};base64,${pic.data.toString('base64')}" alt="">${[s.image?.caption, s.image?.credit && `Image: ${s.image.credit}`].filter(isText).map((t) => `<figcaption>${esc(t)}</figcaption>`).join('')}</figure>`
        : ''
    }${textList(s.paragraphs).map((t) => `<p>${esc(t)}</p>`).join('')}${
      textList(s.bullets).length ? `<ul>${textList(s.bullets).map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''
    }${isText(s.callout) ? `<aside>${esc(s.callout)}</aside>` : ''}${
      rows.length
        ? `<table><thead><tr>${rows[0].map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
        : ''
    }${bars(s.chart)}</section>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${esc(opts.title)}</title><style>
@page{size:A4;margin:16mm}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;font:10.5pt/1.6 -apple-system,'Helvetica Neue',Arial,sans-serif;color:${colour(p.ink)}}
header{background:${colour(p.accent)};color:#fff;border-radius:10px;padding:26px 28px;margin-bottom:22px}
header h1{font:700 26pt/1.2 ${p.heading},Georgia,serif;margin:0}header p{margin:6px 0 0;opacity:.9}
h2{font:700 15pt/1.3 ${p.heading},Georgia,serif;color:${colour(p.accent)};border-bottom:2px solid ${colour(p.tint)};padding-bottom:4px;margin:22px 0 8px}
h3{font-size:11.5pt;color:${colour(p.muted)};margin:0 0 8px}h2,h3{break-after:avoid}
p{margin:0 0 8px;orphans:3;widows:3}ul{margin:0 0 10px;padding-left:18px}li{margin-bottom:3px}li::marker{color:${colour(p.accent)}}
aside{background:${colour(p.tint)};border-left:4px solid ${colour(p.accent)};border-radius:6px;padding:10px 14px;margin:8px 0 12px}
.kpis{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:8px;margin:8px 0 12px}
.kpi{background:${colour(p.tint)};border-radius:8px;padding:10px 12px}.kpi b{display:block;font-size:18pt;color:${colour(p.accent)}}.kpi span{font-size:8.5pt;color:${colour(p.muted)}}
table{width:100%;border-collapse:collapse;margin:8px 0 14px;font-size:9.5pt}th{background:${colour(p.accent)};color:#fff;text-align:left}th,td{padding:6px 9px;border-bottom:1px solid ${colour(p.tint)}}tbody tr:nth-child(even){background:${colour(p.tint)}}thead{display:table-header-group}
figure{margin:8px 0 12px}img{max-width:100%;max-height:100mm;display:block;border-radius:8px}figcaption{font-size:8.5pt;color:${colour(p.muted)};margin-top:4px}
svg text{font-size:13px;fill:${colour(p.ink)}}svg rect{fill:${colour(p.accent)}}
aside,.kpis,table tr,figure{break-inside:avoid}
.refs{font-size:9pt}
</style></head><body>
<header><h1>${esc(opts.title)}</h1><p>${[opts.subtitle, opts.date].filter(isText).map(esc).join(' · ')}</p></header>
${opts.sections.map(section).join('')}
${opts.refs.length ? `<section class="refs"><h2>References</h2><ol>${opts.refs.map((r) => `<li>${esc(r)}</li>`).join('')}</ol></section>` : ''}
</body></html>`;
}
