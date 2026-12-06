import { useEffect, useRef } from 'react';
import type { OrbState } from './Orb';

// Voice mode's orb: a sphere of glowing particles ("nanobots") that breathes with the voice and, when Kairo
// answers, flows into the words it is saying. All particles are allocated once; each frame only moves them.
const N = 1600;
const TAU = Math.PI * 2;

// Points where text would be drawn, from an offscreen canvas, centred on (0, 0) in CSS pixels.
export function textPoints(text: string, width: number, max = N): Float32Array {
  const font = Math.round(Math.max(22, Math.min(44, width / 11)));
  const words = text.split(/\s+/).filter(Boolean);
  const c = document.createElement('canvas');
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g || !words.length) return new Float32Array(0);
  g.font = `700 ${font}px system-ui, sans-serif`;
  const lines: string[] = [];
  for (const w of words) {
    const last = lines.at(-1);
    if (last && g.measureText(`${last} ${w}`).width <= width * 0.9)
      lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  const lh = font * 1.25;
  c.width = Math.ceil(width);
  c.height = Math.ceil(lh * lines.length + font);
  g.font = `700 ${font}px system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  lines.forEach((l, i) => g.fillText(l, c.width / 2, lh * (i + 0.5) + font / 2));
  const { data } = g.getImageData(0, 0, c.width, c.height);
  const found: number[] = [];
  const step = Math.max(2, Math.round(font / 11));
  for (let y = 0; y < c.height; y += step)
    for (let x = 0; x < c.width; x += step)
      if (data[(y * c.width + x) * 4 + 3] > 128) found.push(x - c.width / 2, y - c.height / 2);
  const n = Math.min(max, found.length / 2);
  const out = new Float32Array(n * 2);
  const stride = found.length / 2 / n; // evenly thinned when there are more pixels than particles
  for (let i = 0; i < n; i++) {
    const j = Math.floor(i * stride) * 2;
    out[i * 2] = found[j];
    out[i * 2 + 1] = found[j + 1];
  }
  return out;
}

export function NanoOrb(p: { state: OrbState; level: () => number; text: string; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef(p);
  live.current = p;

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Home positions on a sphere (Fibonacci spiral), plus where each particle is drawn now.
    const hx = new Float32Array(N),
      hy = new Float32Array(N),
      hz = new Float32Array(N);
    const px = new Float32Array(N),
      py = new Float32Array(N);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const t = i * 2.399963;
      hx[i] = Math.cos(t) * r;
      hy[i] = y;
      hz[i] = Math.sin(t) * r;
      seed[i] = Math.random();
    }
    let targets: Float32Array = new Float32Array(0);
    let shownText = '';
    let shownSize = 0;
    let morph = 0; // 0 = sphere, 1 = text
    let angle = 0;
    let raf = 0;
    let last = performance.now();
    const accent = getComputedStyle(el).getPropertyValue('--accent').trim() || '#6d7cff';

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { state, level, text, size } = live.current;
      const dpr = window.devicePixelRatio || 1;
      const w = size;
      const h = size;
      if (el.width !== Math.round(w * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      if (text !== shownText || size !== shownSize) {
        shownText = text;
        shownSize = size;
        targets = text ? textPoints(text, w * 0.92) : new Float32Array(0);
      }
      const wantText = targets.length > 0 ? 1 : 0;
      morph += (wantText - morph) * Math.min(1, dt * 4);
      const speed =
        state === 'thinking'
          ? 1.6
          : state === 'speaking'
            ? 0.7
            : state === 'listening'
              ? 0.45
              : 0.25;
      if (!reduce) angle += dt * speed;
      const lv =
        state === 'speaking' ? 0.35 + 0.25 * Math.sin(now / 90) * Math.sin(now / 37) : level();
      const radius =
        w * 0.3 * (1 + lv * 0.18 + (state === 'thinking' ? 0.04 * Math.sin(now / 160) : 0));
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const tn = targets.length / 2;

      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = accent;
      for (let i = 0; i < N; i++) {
        // The sphere, turning, with a little shimmer so it never looks frozen.
        const x3 = hx[i] * cos - hz[i] * sin;
        const z3 = hx[i] * sin + hz[i] * cos;
        const jitter = reduce ? 0 : Math.sin(now / 300 + seed[i] * TAU) * 0.015 * (1 + lv * 3);
        const persp = 1 / (1.8 - z3 * 0.6);
        let x = w / 2 + x3 * radius * (1 + jitter) * persp * 1.3;
        let y = h / 2 + hy[i] * radius * (1 + jitter) * persp * 1.3;
        let a = 0.25 + (0.75 * (z3 + 1)) / 2;
        if (morph > 0.001 && tn) {
          const j = i % tn;
          const spread = i >= tn ? (seed[i] - 0.5) * 1.5 : 0; // spare particles thicken the strokes
          const tx = w / 2 + targets[j * 2] + spread;
          const ty = h / 2 + targets[j * 2 + 1] + spread;
          // Each particle leaves at a slightly different moment, so the words assemble rather than snap.
          const m = Math.min(1, Math.max(0, morph * 1.4 - seed[i] * 0.4));
          x += (tx - x) * m;
          y += (ty - y) * m;
          a += (0.9 - a) * m;
        }
        px[i] += (x - px[i]) * Math.min(1, dt * 12);
        py[i] += (y - py[i]) * Math.min(1, dt * 12);
        g.globalAlpha = a * 0.8;
        g.fillRect(px[i], py[i], 1.6, 1.6);
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <canvas
      ref={canvas}
      className="nano-orb"
      style={{ width: p.size, height: p.size }}
      aria-hidden="true"
    />
  );
}
