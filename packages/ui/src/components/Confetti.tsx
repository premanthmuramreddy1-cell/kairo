import { useMemo } from 'react';

const COLOURS = ['#ffd76a', '#ff6ec7', '#6ee7ff', '#8b7bff', '#57d98b'];

// A short burst when something has been made. Decorative only: it never takes a click or a screen reader's turn.
export function Confetti({ seed }: { seed: number }) {
  const bits = useMemo(
    () =>
      Array.from({ length: 90 }, (_, i) => ({
        left: Math.random() * 100,
        dx: (Math.random() - 0.5) * 240,
        delay: Math.random() * 0.25,
        time: 1.2 + Math.random() * 0.9,
        spin: (Math.random() - 0.5) * 900,
        colour: COLOURS[i % COLOURS.length],
        size: 6 + Math.random() * 7,
      })),
    [seed],
  );
  return (
    <div className="confetti" aria-hidden key={seed}>
      {bits.map((b, i) => (
        <i
          key={i}
          style={{ left: `${b.left}%`, width: b.size, height: b.size * 0.45, background: b.colour, animationDelay: `${b.delay}s`, animationDuration: `${b.time}s`, ['--dx' as string]: `${b.dx}px`, ['--spin' as string]: `${b.spin}deg` }}
        />
      ))}
    </div>
  );
}
