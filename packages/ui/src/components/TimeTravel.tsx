import { useEffect, useMemo, useState } from 'react';
import type { KairoEvent } from '@kairo/core';
import { elapsed, timeline, type Shot } from '../timeline';

// Time-Travel Log: scrub (or play) back through a task step by step, with the browser view at each point.
export function TimeTravel({ steps, shots = [] }: { steps: KairoEvent[]; shots?: Shot[] }) {
  const frames = useMemo(() => timeline(steps, shots), [steps, shots]);
  const [picked, setPicked] = useState<number | null>(null); // null = follow the newest step
  const [playing, setPlaying] = useState(false);
  const last = frames.length - 1;
  const i = Math.min(picked ?? last, last);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(
      () =>
        setPicked((p) => {
          const next = (p ?? 0) + 1;
          if (next >= last) setPlaying(false);
          return Math.min(next, last);
        }),
      800,
    );
    return () => clearInterval(t);
  }, [playing, last]);

  if (frames.length < 2) return null;
  const f = frames[i];
  const browserTask = steps.some((s) => s.type === 'form');
  return (
    <section className="time-travel" aria-label="Time-Travel Log">
      {f.image ? (
        <img className="tt-view" src={f.image} alt={`Browser view after: ${f.label}`} />
      ) : browserTask ? (
        <p className="muted small tt-note">
          {shots.length
            ? 'No browser view at this point yet.'
            : 'Browser pictures are kept only while Kairo is open, never saved.'}
        </p>
      ) : null}
      <div className="tt-controls">
        <button
          onClick={() =>
            playing ? setPlaying(false) : (setPicked(i >= last ? 0 : i), setPlaying(true))
          }
          aria-label={playing ? 'Pause replay' : 'Play replay'}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          value={i}
          onChange={(e) => (setPlaying(false), setPicked(Number(e.target.value)))}
          aria-label="Scrub through the task"
          aria-valuetext={`${elapsed(f.at)}, ${f.label}`}
        />
        <span className="small muted tt-pos">
          {elapsed(f.at)} · {i + 1}/{frames.length}
        </span>
      </div>
      <p className={`tt-label tone-${f.tone}`} aria-live="polite">
        {f.label}
      </p>
    </section>
  );
}
