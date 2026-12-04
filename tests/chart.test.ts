import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOOLS, selectTools } from '@kairo/core';
import { toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const run = async (args: object) => {
  const { ctx } = toolCtx();
  const r = await tool('make_chart').run(args, ctx);
  return { r, svg: readFileSync(r.file!.path, 'utf8') };
};
const count = (svg: string, re: RegExp) => (svg.match(re) ?? []).length;

describe('make_chart', () => {
  it('draws a bar chart with one bar per value, labels and an accessible title and desc', async () => {
    const { r, svg } = await run({
      type: 'bar',
      title: 'Sales',
      labels: ['Jan', 'Feb', 'Mar'],
      series: [{ name: 'Units', values: [10, 25, 15] }],
      yLabel: 'Units sold',
    });
    expect(r.file).toMatchObject({ kind: 'svg', summary: 'bar chart, 3 points' });
    expect(r.file!.name).toMatch(/^Sales.*\.svg$/);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(count(svg, /<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" fill="#2563eb"/g)).toBe(3);
    expect(svg).toContain('<title id="chart-title">Sales</title>');
    expect(svg).toContain('Bar chart. Units: Jan 10, Feb 25, Mar 15.');
    expect(svg).toContain('Units sold');
    expect(svg).toContain('>25</text>');
  });

  it('draws a bar chart with negative values below the zero line', async () => {
    const { svg } = await run({
      type: 'bar',
      title: 'Balance',
      labels: ['A', 'B'],
      series: [{ name: 'Net', values: [-40, 20] }],
    });
    expect(svg).toContain('>-40</text>');
    expect(svg).toMatch(/<text[^>]*>-40<\/text>/);
    expect(count(svg, /<rect /g)).toBe(3); // background plus two bars
  });

  it('draws a legend naming every series in a multi-series bar chart', async () => {
    const { svg } = await run({
      type: 'bar',
      title: 'Units vs revenue',
      labels: ['Jan', 'Feb'],
      series: [
        { name: 'Units', values: [3, 4] },
        { name: 'Revenue', values: [30, 40] },
      ],
    });
    expect(svg).toContain('>Units</text>');
    expect(svg).toContain('>Revenue</text>');
    expect(count(svg, /<rect [^>]*fill="#f97316"\/>/g)).toBe(3); // Revenue bars plus its legend swatch
  });

  it('places category names below a negative value label so they do not overlap', async () => {
    const { svg } = await run({
      type: 'bar',
      title: 'Net',
      labels: ['A', 'B'],
      series: [{ name: 'Net', values: [-40, 20] }],
    });
    const yOf = (text: string) => Number(svg.match(new RegExp(`y="([\\d.]+)"[^>]*>${text}</text>`))![1]);
    expect(yOf('A') - yOf('-40')).toBeGreaterThanOrEqual(15);
  });

  it('keeps a surrogate pair whole when shortening a long label', async () => {
    const { svg } = await run({
      type: 'bar',
      title: 'Emoji',
      labels: ['abcdefghij😀xyz'],
      series: [{ name: 's', values: [1] }],
    });
    expect(svg).toContain('abcdefghij😀…');
    expect(svg).not.toContain('�');
    expect(() => Buffer.from(svg, 'utf8').toString('utf8')).not.toThrow();
    expect(svg).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('rejects value spans and pie totals that overflow to infinity', async () => {
    await expect(
      run({ type: 'bar', title: 'X', labels: ['a', 'b'], series: [{ name: 's', values: [1.7e308, -1.7e308] }] }),
    ).rejects.toThrow(/too large/);
    await expect(
      run({ type: 'pie', title: 'X', labels: ['a', 'b'], series: [{ name: 's', values: [1e308, 1e308] }] }),
    ).rejects.toThrow(/too large/);
  });

  it('keeps every pie slice colour distinct up to eight slices and rejects a ninth', async () => {
    const labels = Array.from({ length: 8 }, (_, i) => `S${i}`);
    const { svg } = await run({ type: 'pie', title: 'Eight', labels, series: [{ name: 'v', values: labels.map(() => 1) }] });
    const fills = new Set(svg.match(/fill="#[0-9a-f]{6}"/g));
    expect(fills.size).toBeGreaterThanOrEqual(8);
    await expect(
      run({
        type: 'pie',
        title: 'Nine',
        labels: [...labels, 'S8'],
        series: [{ name: 'v', values: [...labels, 'S8'].map(() => 1) }],
      }),
    ).rejects.toThrow(/at most 8 slices/);
  });

  it('returns the svg markup on the file card so the chat can show it inline', async () => {
    const { r, svg } = await run({ type: 'line', title: 'Inline', labels: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] });
    expect(r.file!.svg).toBe(svg);
  });

  it('draws a line chart with a polyline and a point per value for each series', async () => {
    const { r, svg } = await run({
      type: 'line',
      title: 'Trend',
      labels: ['W1', 'W2', 'W3', 'W4'],
      series: [
        { name: 'Study', values: [1, 3, 2, 5] },
        { name: 'Sleep', values: [7, 6.5, 8, 7] },
      ],
    });
    expect(r.file!.summary).toBe('line chart, 4 points');
    expect(count(svg, /<polyline /g)).toBe(2);
    expect(count(svg, /<circle /g)).toBe(8);
    expect(svg).toContain('Study');
    expect(svg).toContain('Sleep');
  });

  it('draws a pie chart with one slice per positive value and skips zero slices', async () => {
    const { svg } = await run({
      type: 'pie',
      title: 'Time',
      labels: ['Work', 'Rest', 'Gym'],
      series: [{ name: 'Hours', values: [5, 0, 3] }],
    });
    expect(count(svg, /<path /g)).toBe(2);
    expect(svg).toContain('Work: 5 (62.5%)');
    expect(svg).toContain('Rest: 0 (0%)');
  });

  it('draws a full circle for a pie with a single non-zero slice', async () => {
    const { svg } = await run({
      type: 'pie',
      title: 'All',
      labels: ['Only', 'None'],
      series: [{ name: 'Share', values: [4, 0] }],
    });
    expect(count(svg, /<circle cx="200" cy="210"/g)).toBe(1);
    expect(count(svg, /<path /g)).toBe(0);
  });

  it('escapes labels, titles and series names so they cannot inject markup', async () => {
    const { svg } = await run({
      type: 'bar',
      title: 'Q <script>&"',
      labels: ['<img src=x onerror=1>'],
      series: [{ name: "A & B's", values: [1] }],
    });
    expect(svg).not.toContain('<script>');
    expect(svg).not.toContain('<img');
    expect(svg).toContain('Q &lt;script&gt;&amp;&quot;');
    expect(svg).toContain('&lt;img src=x onerror=1&gt;');
    expect(svg).toContain('A &amp; B&#39;s');
  });

  it('rejects a series whose value count does not match the labels', async () => {
    await expect(
      run({ type: 'bar', title: 'X', labels: ['a', 'b'], series: [{ name: 's', values: [1] }] }),
    ).rejects.toThrow(/one value per label/);
  });

  it('rejects values that are not finite numbers', async () => {
    await expect(
      run({ type: 'line', title: 'X', labels: ['a'], series: [{ name: 's', values: [Number.NaN] }] }),
    ).rejects.toThrow(/finite number/);
    await expect(
      run({ type: 'line', title: 'X', labels: ['a'], series: [{ name: 's', values: ['3'] }] }),
    ).rejects.toThrow(/finite number/);
  });

  it('rejects negative values in a pie chart', async () => {
    await expect(
      run({ type: 'pie', title: 'X', labels: ['a', 'b'], series: [{ name: 's', values: [3, -1] }] }),
    ).rejects.toThrow(/cannot be negative/);
  });

  it('rejects a pie chart whose values are all zero', async () => {
    await expect(
      run({ type: 'pie', title: 'X', labels: ['a'], series: [{ name: 's', values: [0] }] }),
    ).rejects.toThrow(/above zero/);
  });

  it('rejects a pie chart with more than one series', async () => {
    await expect(
      run({
        type: 'pie',
        title: 'X',
        labels: ['a'],
        series: [
          { name: 's', values: [1] },
          { name: 't', values: [2] },
        ],
      }),
    ).rejects.toThrow(/exactly one series/);
  });

  it('rejects more than 12 labels and more than 4 series on a bar chart', async () => {
    const labels = Array.from({ length: 13 }, (_, i) => `L${i}`);
    await expect(
      run({ type: 'bar', title: 'X', labels, series: [{ name: 's', values: labels.map(() => 1) }] }),
    ).rejects.toThrow(/labels must be 1 to 12/);
    const five = Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, values: [1] }));
    await expect(run({ type: 'bar', title: 'X', labels: ['a'], series: five })).rejects.toThrow(/1 to 4/);
  });

  it('rejects an unknown chart type and a missing title', async () => {
    await expect(
      run({ type: 'donut', title: 'X', labels: ['a'], series: [{ name: 's', values: [1] }] }),
    ).rejects.toThrow(/type must be/);
    await expect(
      run({ type: 'bar', title: '  ', labels: ['a'], series: [{ name: 's', values: [1] }] }),
    ).rejects.toThrow(/title is required/);
  });

  it('is registered and sent only for chart-like requests', () => {
    expect(TOOLS.map((t) => t.name)).toContain('make_chart');
    const names = (req: string) => selectTools(TOOLS, req, []).map((t) => t.name);
    expect(names('Plot a bar chart of my expenses')).toContain('make_chart');
    expect(names('What is photosynthesis?')).not.toContain('make_chart');
  });
});
