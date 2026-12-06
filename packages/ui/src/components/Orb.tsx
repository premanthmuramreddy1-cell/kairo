import { useEffect, useRef } from 'react';

export type OrbState = 'idle' | 'thinking' | 'listening' | 'speaking';

const LABEL: Record<OrbState, string> = { idle: 'Kairo is ready', thinking: 'Kairo is thinking', listening: 'Kairo is listening', speaking: 'Kairo is speaking' };

// The Kairo mark, alive: an open ring (kairos, "the right moment") with a bright point riding its leading tip
// and a small spark at the centre. Idle: the point drifts. Thinking: it races and the arc stretches.
// Listening or speaking: the ring swells and a ripple follows the voice.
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
    const readAccent = () => getComputedStyle(el).getPropertyValue('--accent').trim() || '#4f5bd5';
    let accent = readAccent();
    const c = size / 2;
    let raf = 0;
    let frame = 0;
    let phase = 0;
    let speed = 0.012;
    let loud = 0; // smoothed mic level or speech pulse, 0..1

    const spark = (x: number, y: number, r: number) => {
      // four-point star: the "AI" spark, drawn with curved waists so it reads soft, not sharp
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 - Math.PI / 2;
        const b = a + Math.PI / 4;
        ctx[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * r, y + Math.sin(a) * r);
        ctx.quadraticCurveTo(x + Math.cos(b) * r * 0.18, y + Math.sin(b) * r * 0.18, x + Math.cos(a + Math.PI / 2) * r, y + Math.sin(a + Math.PI / 2) * r);
      }
      ctx.closePath();
      ctx.fill();
    };

    const draw = () => {
      if (frame++ % 60 === 0) accent = readAccent(); // follows a theme switch without a remount
      const thinking = stateRef.current === 'thinking';
      const voiced = stateRef.current === 'listening' || stateRef.current === 'speaking';
      loud += ((voiced ? levelRef.current?.() ?? 0 : 0) - loud) * 0.3;
      speed += ((thinking ? 0.07 : 0.012) - speed) * 0.05; // ease between states
      phase += speed;
      ctx.clearRect(0, 0, size, size);
      const breathe = 1 + Math.sin(phase * 2) * 0.025;
      const r = size * 0.34 * breathe * (1 + loud * 0.12);
      const line = Math.max(1.5, size * 0.055) * (1 + loud * 0.6);

      // soft halo
      const glow = ctx.createRadialGradient(c, c, r * 0.3, c, c, size / 2);
      glow.addColorStop(0, `${accent}26`);
      glow.addColorStop(1, `${accent}00`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, size, size);

      // voice ripple
      if (voiced) {
        ctx.beginPath();
        ctx.arc(c, c, Math.min(size / 2 - 1, r * (1.18 + loud * 0.35)), 0, Math.PI * 2);
        ctx.strokeStyle = `${accent}${Math.round(50 + loud * 150).toString(16).padStart(2, '0')}`;
        ctx.lineWidth = Math.max(1, size / 70);
        ctx.stroke();
      }

      // the open ring: a faint full track, then the bright arc that ends at the moving tip
      const tip = phase * 1.6 - Math.PI / 2;
      const sweep = Math.PI * (thinking ? 1.2 + Math.sin(phase * 1.5) * 0.35 : 1.55);
      ctx.lineCap = 'round';
      ctx.lineWidth = line;
      ctx.strokeStyle = `${accent}2e`;
      ctx.beginPath();
      ctx.arc(c, c, r, 0, Math.PI * 2);
      ctx.stroke();
      const arc = ctx.createConicGradient(tip - sweep, c, c);
      arc.addColorStop(0, `${accent}00`);
      arc.addColorStop(sweep / (Math.PI * 2), accent);
      ctx.strokeStyle = arc;
      ctx.beginPath();
      ctx.arc(c, c, r, tip - sweep, tip);
      ctx.stroke();

      // the moment: a bright point at the tip
      const tx = c + Math.cos(tip) * r;
      const ty = c + Math.sin(tip) * r;
      const dot = ctx.createRadialGradient(tx, ty, 0, tx, ty, line * 1.4);
      dot.addColorStop(0, '#ffffff');
      dot.addColorStop(0.45, accent);
      dot.addColorStop(1, `${accent}00`);
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(tx, ty, line * 1.4, 0, Math.PI * 2);
      ctx.fill();

      // centre spark, gently breathing
      ctx.fillStyle = accent;
      spark(c, c, r * (0.36 + Math.sin(phase * 2.4) * 0.03 + (thinking ? 0.04 : 0)));
      if (!still) raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [size, still, still ? state : null]); // with motion off, redraw once per state change

  return <canvas ref={canvas} className="orb" style={{ width: size, height: size }} role="img" aria-label={LABEL[state]} />;
}

// The Kairo mark, still: the same open ring, tip and spark, for the sidebar (the favicon in index.html matches).
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8" opacity="0.2" />
      <path d="M17.14 18.13A8 8 0 1 1 18.93 8" />
      <circle cx="18.93" cy="8" r="2.2" fill="currentColor" stroke="none" />
      <path d="M12 8Q12.6 11.4 16 12Q12.6 12.6 12 16Q11.4 12.6 8 12Q11.4 11.4 12 8Z" fill="currentColor" stroke="none" />
    </svg>
  );
}
