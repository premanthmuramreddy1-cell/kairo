import type { Tool } from './types.js';
import { isText, need, saveNew } from './util.js';

// Fixed palette, used by series order (bar and line) and by slice order (pie).
export const CHART_PALETTE = [
  '#2563eb',
  '#f97316',
  '#16a34a',
  '#9333ea',
  '#dc2626',
  '#0891b2',
  '#ca8a04',
  '#db2777',
];
const MAX_POINTS = 12;
const MAX_SERIES = 4;
const W = 640;
const H = 420;
const PLOT = { l: 72, r: 620, t: 70, b: 330 };
const INK = '#1f2328';
const MUTED = '#5f6670';
const GRID = '#d0d7de';
const TYPES = ['bar', 'line', 'pie'] as const;

type Series = { name: string; values: number[] };
type Chart = {
  type: (typeof TYPES)[number];
  title: string;
  labels: string[];
  series: Series[];
  xLabel: string;
  yLabel: string;
};

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);
// Counts code points, not UTF-16 units, so an emoji is never split into a lone surrogate.
const shorten = (s: string, n = 12) => {
  const cps = Array.from(s);
  return cps.length > n ? `${cps.slice(0, n - 1).join('')}…` : s;
};
const fmt = (v: number) => String(Number(v.toPrecision(10)));

// Checks the arguments and returns a clean chart; throws a message the model can act on.
function checkChart(a: any): Chart {
  need(TYPES.includes(a.type), 'type must be bar, line or pie');
  need(isText(a.title), 'title is required');
  need(
    Array.isArray(a.labels) &&
      a.labels.length > 0 &&
      a.labels.length <= MAX_POINTS &&
      a.labels.every(isText),
    `labels must be 1 to ${MAX_POINTS} non-empty names`,
  );
  const pie = a.type === 'pie';
  need(
    Array.isArray(a.series) && a.series.length > 0 && a.series.length <= (pie ? 1 : MAX_SERIES),
    pie ? 'a pie chart takes exactly one series' : `series must be 1 to ${MAX_SERIES} items`,
  );
  const series: Series[] = a.series.map((s: any, i: number) => {
    need(isText(s?.name), `series ${i + 1} needs a name`);
    need(
      Array.isArray(s.values) && s.values.length === a.labels.length,
      `series "${s.name}" needs one value per label (${a.labels.length})`,
    );
    need(
      s.values.every((v: unknown) => typeof v === 'number' && Number.isFinite(v)),
      `series "${s.name}" has a value that is not a finite number`,
    );
    return { name: s.name.trim(), values: s.values as number[] };
  });
  // Overflow turns the axis span or the pie total into Infinity, which would write NaN into the SVG.
  const all = series.flatMap((s) => s.values);
  need(Number.isFinite(Math.max(0, ...all) - Math.min(0, ...all)), 'values are too large to chart');
  if (pie) {
    need(
      a.labels.length <= CHART_PALETTE.length,
      `a pie chart takes at most ${CHART_PALETTE.length} slices, one colour each`,
    );
    const v = series[0].values;
    need(
      v.every((x) => x >= 0),
      'pie values cannot be negative',
    );
    need(
      v.some((x) => x > 0),
      'pie needs at least one value above zero',
    );
    need(Number.isFinite(v.reduce((x, y) => x + y, 0)), 'pie values are too large to add up');
  }
  return {
    type: a.type,
    title: a.title.trim(),
    labels: a.labels.map((l: string) => l.trim()),
    series,
    xLabel: isText(a.xLabel) ? a.xLabel.trim() : '',
    yLabel: isText(a.yLabel) ? a.yLabel.trim() : '',
  };
}

// Rounds the axis outward to a 1, 2, 2.5 or 5 step (times a power of ten), always including zero.
function niceScale(values: number[]) {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (hi === lo) hi = lo + 1;
  const raw = (hi - lo) / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const min = Math.floor(lo / step) * step;
  const n = Math.ceil(hi / step) - Math.floor(lo / step);
  const ticks = Array.from({ length: n + 1 }, (_, i) => Number((min + i * step).toPrecision(12)));
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}

function axes(sc: ReturnType<typeof niceScale>, y: (v: number) => number, c: Chart) {
  const grid = sc.ticks
    .map(
      (t) =>
        `<line x1="${PLOT.l}" x2="${PLOT.r}" y1="${y(t)}" y2="${y(t)}" stroke="${GRID}"/>` +
        `<text x="${PLOT.l - 8}" y="${y(t) + 4}" font-size="11" fill="${MUTED}" text-anchor="end">${fmt(t)}</text>`,
    )
    .join('');
  const yTitle = c.yLabel
    ? `<text transform="translate(18 ${(PLOT.t + PLOT.b) / 2}) rotate(-90)" font-size="12" fill="${MUTED}" text-anchor="middle">${esc(c.yLabel)}</text>`
    : '';
  const xTitle = c.xLabel
    ? `<text x="${(PLOT.l + PLOT.r) / 2}" y="${PLOT.b + 44}" font-size="12" fill="${MUTED}" text-anchor="middle">${esc(c.xLabel)}</text>`
    : '';
  return grid + yTitle + xTitle;
}

function legend(c: Chart) {
  if (c.series.length < 2) return '';
  return c.series
    .map((s, i) => {
      const x = PLOT.l + i * 150;
      return (
        `<rect x="${x}" y="${H - 26}" width="12" height="12" fill="${CHART_PALETTE[i]}"/>` +
        `<text x="${x + 18}" y="${H - 16}" font-size="12" fill="${INK}">${esc(shorten(s.name, 18))}</text>`
      );
    })
    .join('');
}

function bars(c: Chart) {
  const all = c.series.flatMap((s) => s.values);
  const sc = niceScale(all);
  const y = (v: number) => PLOT.b - ((v - sc.min) / (sc.max - sc.min)) * (PLOT.b - PLOT.t);
  const n = c.labels.length;
  const k = c.series.length;
  const group = (PLOT.r - PLOT.l) / n;
  const bw = Math.min(48, (group * 0.8) / k);
  const zero = y(0);
  let out = axes(sc, y, c);
  c.series.forEach((s, si) =>
    s.values.forEach((v, i) => {
      const x = PLOT.l + group * i + group / 2 - (bw * k) / 2 + si * bw;
      const top = Math.min(y(v), zero);
      const h = Math.abs(y(v) - zero);
      const ly = v >= 0 ? top - 5 : top + h + 13;
      out +=
        `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" fill="${CHART_PALETTE[si]}"/>` +
        `<text x="${(x + bw / 2).toFixed(1)}" y="${ly.toFixed(1)}" font-size="11" fill="${INK}" text-anchor="middle">${fmt(v)}</text>`;
    }),
  );
  // A negative value label sits about 13px under the axis floor, so category names drop below it.
  const catY = all.some((v) => v < 0) ? PLOT.b + 32 : PLOT.b + 18;
  c.labels.forEach((l, i) => {
    out += `<text x="${(PLOT.l + group * i + group / 2).toFixed(1)}" y="${catY}" font-size="11" fill="${INK}" text-anchor="middle">${esc(shorten(l))}</text>`;
  });
  return (
    out +
    `<line x1="${PLOT.l}" x2="${PLOT.r}" y1="${zero}" y2="${zero}" stroke="${MUTED}"/>` +
    legend(c)
  );
}

function lines(c: Chart) {
  const sc = niceScale(c.series.flatMap((s) => s.values));
  const y = (v: number) => PLOT.b - ((v - sc.min) / (sc.max - sc.min)) * (PLOT.b - PLOT.t);
  const n = c.labels.length;
  const xs = c.labels.map((_, i) => PLOT.l + ((i + 0.5) * (PLOT.r - PLOT.l)) / n);
  let out = axes(sc, y, c);
  c.series.forEach((s, si) => {
    const pts = s.values.map((v, i) => `${xs[i].toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    out += `<polyline points="${pts}" fill="none" stroke="${CHART_PALETTE[si]}" stroke-width="2.5" stroke-linejoin="round"/>`;
    s.values.forEach((v, i) => {
      out +=
        `<circle cx="${xs[i].toFixed(1)}" cy="${y(v).toFixed(1)}" r="4" fill="${CHART_PALETTE[si]}"/>` +
        `<text x="${xs[i].toFixed(1)}" y="${(y(v) - 9).toFixed(1)}" font-size="11" fill="${INK}" text-anchor="middle">${fmt(v)}</text>`;
    });
  });
  c.labels.forEach((l, i) => {
    out += `<text x="${xs[i].toFixed(1)}" y="${PLOT.b + 18}" font-size="11" fill="${INK}" text-anchor="middle">${esc(shorten(l))}</text>`;
  });
  return out + legend(c);
}

function pie(c: Chart) {
  const cx = 200;
  const cy = 210;
  const r = 120;
  const vals = c.series[0].values;
  const total = vals.reduce((a, b) => a + b, 0);
  let angle = -Math.PI / 2;
  let out = '';
  vals.forEach((v, i) => {
    if (v <= 0) return;
    const frac = v / total;
    const colour = CHART_PALETTE[i];
    if (frac >= 1) {
      out += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${colour}"/>`;
    } else {
      const end = angle + frac * 2 * Math.PI;
      const [x1, y1] = [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
      const [x2, y2] = [cx + r * Math.cos(end), cy + r * Math.sin(end)];
      const large = frac > 0.5 ? 1 : 0;
      out += `<path d="M${cx} ${cy} L${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${colour}" stroke="#ffffff" stroke-width="2"/>`;
      angle = end;
    }
  });
  c.labels.forEach((l, i) => {
    const y = 130 + i * 24;
    const pct = Math.round((vals[i] / total) * 1000) / 10;
    out +=
      `<rect x="380" y="${y - 10}" width="12" height="12" fill="${CHART_PALETTE[i]}"/>` +
      `<text x="398" y="${y}" font-size="12" fill="${INK}">${esc(shorten(l, 22))}: ${fmt(vals[i])} (${pct}%)</text>`;
  });
  return out;
}

const TYPE_NAME: Record<Chart['type'], string> = { bar: 'Bar', line: 'Line', pie: 'Pie' };

// Pure string generation: no fonts or external resources, so it renders the same anywhere.
export function chartSvg(c: Chart): string {
  const body = c.type === 'pie' ? pie(c) : c.type === 'bar' ? bars(c) : lines(c);
  const summary = c.series
    .map((s) => `${s.name}: ${c.labels.map((l, i) => `${l} ${fmt(s.values[i])}`).join(', ')}`)
    .join('; ');
  const desc = `${TYPE_NAME[c.type]} chart. ${summary}.`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="chart-title chart-desc" font-family="Helvetica, Arial, sans-serif">` +
    `<title id="chart-title">${esc(c.title)}</title><desc id="chart-desc">${esc(desc)}</desc>` +
    `<rect width="${W}" height="${H}" fill="#ffffff"/>` +
    `<text x="24" y="36" font-size="18" font-weight="bold" fill="${INK}">${esc(c.title)}</text>` +
    body +
    `</svg>\n`
  );
}

export const chartTool: Tool = {
  name: 'make_chart',
  description:
    'Create a clean SVG chart: bar, line or pie. Title, axis labels, values on the chart, a legend for several series and accessible text. Up to 12 points; bar and line take up to 4 series and may use negative values; pie takes one series of zero or more values.',
  parameters: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [...TYPES] },
      title: { type: 'string' },
      labels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Category names, 1 to 12 (x-axis or pie slices).',
      },
      series: {
        type: 'array',
        description: 'Bar and line: 1 to 4 series. Pie: exactly one series.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            values: {
              type: 'array',
              items: { type: 'number' },
              description: 'One number per label.',
            },
          },
          required: ['name', 'values'],
        },
      },
      xLabel: { type: 'string' },
      yLabel: { type: 'string' },
    },
    required: ['type', 'title', 'labels', 'series'],
  },
  label: (a) => `Making chart “${a.title}”`,
  async run(args, ctx) {
    const c = checkChart(args);
    const svg = chartSvg(c);
    const saved = saveNew(ctx.outDir, c.title, 'svg', Buffer.from(svg, 'utf8'), ctx.versions);
    const summary = `${c.type} chart, ${c.labels.length} points`;
    // The markup travels with the card so the chat can show it inline without another file read.
    return {
      content: `Saved ${saved.name} (${summary}).`,
      file: { ...saved, kind: 'svg', summary, svg },
    };
  },
};
