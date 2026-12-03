import { useEffect, useRef } from 'react';

export type OrbState = 'idle' | 'thinking' | 'listening' | 'speaking';

const LABEL: Record<OrbState, string> = { idle: 'Kairo is ready', thinking: 'Kairo is thinking', listening: 'Kairo is listening', speaking: 'Kairo is speaking' };

// The Living Orb: breathes when idle, swirls while thinking, ripples with your voice, pulses while speaking.
export function Orb({ size, state, level }: { size: number; state: OrbState; level?: () => number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const levelRef = useRef(level);
  levelRef.current = level;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'off';

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    el.width = el.height = size * dpr;
    ctx.scale(dpr, dpr);
    const accent = getComputedStyle(el).getPropertyValue('--accent').trim() || '#7c6cff';
    const c = size / 2;
    let raf = 0;
    let phase = 0;
    let speed = 0.012;
    let loud = 0; // smoothed mic level or speech pulse, 0..1

    const draw = () => {
      const thinking = stateRef.current === 'thinking';
      const voiced = stateRef.current === 'listening' || stateRef.current === 'speaking';
      loud += ((voiced ? levelRef.current?.() ?? 0 : 0) - loud) * 0.3;
      speed += ((thinking ? 0.06 : 0.012) - speed) * 0.05; // ease between states
      phase += speed;
      ctx.clearRect(0, 0, size, size);
      const breathe = 1 + Math.sin(phase * (thinking ? 1 : 2)) * 0.03;
      const base = size * 0.32 * breathe * (1 + loud * (stateRef.current === 'speaking' ? 0.08 : 0.14));
      // glow
      const glow = ctx.createRadialGradient(c, c, base * 0.4, c, c, size / 2);
      glow.addColorStop(0, `${accent}55`);
      glow.addColorStop(1, `${accent}00`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, size, size);
      // voice ripple: a ring that grows with the mic level (listening) or each spoken word (speaking)
      if (voiced) {
        ctx.beginPath();
        ctx.arc(c, c, Math.min(size / 2 - 1, base * (1.12 + loud * 0.4)), 0, Math.PI * 2);
        ctx.strokeStyle = `${accent}${Math.round(60 + loud * 160).toString(16).padStart(2, '0')}`;
        ctx.lineWidth = Math.max(1, size / 60);
        ctx.stroke();
      }
      // wobbling body
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        const wobble = Math.sin(a * 3 + phase * 2) * 0.05 + Math.sin(a * 5 - phase * 3) * (thinking ? 0.05 : 0.02);
        const r = base * (1 + wobble);
        ctx.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
      }
      const body = ctx.createRadialGradient(c - base * 0.3, c - base * 0.4, base * 0.1, c, c, base * 1.1);
      body.addColorStop(0, '#ffffff');
      body.addColorStop(0.35, accent);
      body.addColorStop(1, '#2a1f7a');
      ctx.fillStyle = body;
      ctx.fill();
      if (!still) raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [size, still, still ? state : null]); // with motion off, redraw once per state change

  return <canvas ref={canvas} className="orb" style={{ width: size, height: size }} role="img" aria-label={LABEL[state]} />;
}
