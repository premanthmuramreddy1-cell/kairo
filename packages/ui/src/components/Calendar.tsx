import { useState } from 'react';
import type { Deadline } from '@kairo/core';
import { dayLabel, SOURCE_LABEL, timeLabel } from '../deadlines';

// Colour says what is asked; the legend and each day's label say it in words too.
const KINDS = { exam: 'Exam', submission: 'Submit', payment: 'Pay', meeting: 'Meet', other: 'Other' } as const;
const kindOf = (d: Deadline): keyof typeof KINDS => (d.kind && d.kind in KINDS ? (d.kind as keyof typeof KINDS) : 'other');
const dayKey = (at: number) => new Date(at).toDateString();

// Six weeks from this week's Monday, which always holds everything Kairo lists. Picking a day shows
// its messages and the files sent with them.
export function Calendar(props: { items: (Deadline & { passed: boolean })[]; now: number; onOpen: (path: string) => void; onRemove: (id: string) => void }) {
  const byDay = new Map<string, (typeof props.items)[number][]>();
  for (const d of props.items) byDay.set(dayKey(d.at), [...(byDay.get(dayKey(d.at)) ?? []), d]);
  const today = new Date(props.now);
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
  const [picked, setPicked] = useState<string>();
  // Nothing picked yet: the soonest day still to come.
  const open = picked ?? dayKey(props.items.find((d) => !d.passed)?.at ?? props.now);
  const shown = byDay.get(open) ?? [];
  const month = (d: Date) => d.toLocaleDateString(undefined, { month: 'long' });
  return (
    <div className="cal">
      <p className="cal-month">
        {month(days[0])} – {month(days[41])}
      </p>
      <div className="cal-grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <span key={i} className="cal-head" aria-hidden>
            {d}
          </span>
        ))}
        {days.map((day) => {
          const key = day.toDateString();
          const due = byDay.get(key) ?? [];
          const kinds = [...new Set(due.map(kindOf))];
          const past = day.getTime() < new Date(today.toDateString()).getTime();
          return (
            <button
              key={key}
              className={`cal-day${due.length ? ` has k-${kinds[0]}` : ''}${key === open ? ' picked' : ''}${key === today.toDateString() ? ' today' : ''}${past ? ' past' : ''}`}
              aria-pressed={key === open}
              aria-label={`${day.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}${due.length ? `, ${due.length} due: ${kinds.map((k) => KINDS[k]).join(', ')}` : ''}`}
              onClick={() => setPicked(key)}
            >
              {day.getDate()}
              {kinds.length > 1 && (
                <span className="cal-dots" aria-hidden>
                  {kinds.slice(1, 4).map((k) => (
                    <i key={k} className={`k-${k}`} />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <ul className="cal-legend" aria-hidden>
        {Object.entries(KINDS).map(([k, label]) => (
          <li key={k} className={`k-${k}`}>
            {label}
          </li>
        ))}
      </ul>
      <div className="cal-open" aria-live="polite">
        {!shown.length && <p className="muted small">Nothing due on this day.</p>}
        {shown.map((d) => (
          <article key={d.id} className={`cal-card k-${kindOf(d)}`}>
            <header>
              <strong>{d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.title}</a> : d.title}</strong>
              <button className="dl-remove ghost" onClick={() => props.onRemove(d.id)} aria-label={`Remove: ${d.title}`} title="Remove">
                ✕
              </button>
            </header>
            <p className="muted small">
              {dayLabel(d.at, props.now)} {d.passed ? '· passed' : d.allDay ? '' : `· ${timeLabel(d)}`} · {d.detail ?? SOURCE_LABEL[d.source]}
            </p>
            {d.message && <p className="cal-message">{d.message}</p>}
            {d.files?.map((f) => (
              <button key={f.path} className="dl-file" onClick={() => props.onOpen(f.path)} title={`Open ${f.name}`}>
                {f.name}
              </button>
            ))}
          </article>
        ))}
      </div>
    </div>
  );
}
