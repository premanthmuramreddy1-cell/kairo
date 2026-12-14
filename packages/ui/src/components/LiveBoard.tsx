import type { KairoEvent, LiveItem } from '@kairo/core';

// Every request gets the same cards from the moment it is sent: reading it, one for each step, then the
// answer being written.
export function stepCards(steps: KairoEvent[], writing = false): { title: string; items: LiveItem[] } {
  const tools = steps.flatMap((s) => {
    if (s.type !== 'tool:start') return [];
    const end = steps.find((e) => e.type === 'tool:end' && e.id === s.id);
    const summary = end?.type === 'tool:end' ? end.summary : '';
    return [{ title: s.label, lines: summary ? [summary] : [], done: Boolean(end) }];
  });
  const model = steps.find((s) => s.type === 'model');
  const understood = writing || tools.length > 0 || Boolean(model);
  const read = { title: 'Reading your request', lines: model?.type === 'model' ? [`Answering with ${model.model.split('/').pop()}`] : [], done: understood };
  // While a tool runs, its own card is the one in progress.
  const answer = understood && tools.every((t) => t.done) ? [{ title: 'Writing the answer', lines: [], done: false }] : [];
  return { title: 'Working on it', items: [read, ...tools, ...answer] };
}

// A file taking shape in front of the user: each card fills the moment its writer finishes.
export function LiveBoard({ title, items, code }: { title: string; items: LiveItem[]; code?: string }) {
  const done = items.filter((i) => i.done).length;
  return (
    <section className="live" aria-label={`Writing ${title}`} aria-live="polite">
      <header>
        <strong>{title}</strong>
        <span>
          {done} of {items.length} done
        </span>
      </header>
      <div className="live-bar" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}>
        <i style={{ width: `${(done / Math.max(1, items.length)) * 100}%` }} />
      </div>
      {code && (
        <pre className="live-code" aria-hidden>
          <code>{code}</code>
        </pre>
      )}
      <ol>
        {items.map((item, i) => (
          <li key={`${i}-${item.done}`} className={item.done ? 'done' : 'writing'} style={{ animationDelay: `${(i % 6) * 70}ms` }}>
            <b>{String(i + 1).padStart(2, '0')}</b>
            <h4>{item.title}</h4>
            {item.done ? (
              <ul>
                {item.lines.map((line, k) => (
                  <li key={k} style={{ animationDelay: `${k * 90 + 120}ms` }}>
                    {line}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="shimmer-lines" aria-hidden>
                <span />
                <span />
                <span />
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
