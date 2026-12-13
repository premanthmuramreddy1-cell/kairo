import type { Watch } from '@kairo/core';

const ago = (at: number) => {
  const min = Math.max(0, Math.round((Date.now() - at) / 60_000));
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 1440 ? `${Math.round(min / 60)} h ago` : new Date(at).toLocaleDateString();
};

// What is actually new on each watched page, not only that something changed.
export function WatchUpdates({ watches }: { watches: Watch[] }) {
  const changed = watches
    .filter((w) => w.updates?.length)
    .sort((a, b) => b.updates![0].at - a.updates![0].at);
  if (!changed.length) return null;
  return (
    <section className="updates" aria-label="New on watched pages">
      <h3>New on watched pages</h3>
      <ul>
        {changed.map((w) => {
          const [latest] = w.updates!;
          return (
            <li key={w.id}>
              <header>
                <a href={w.url} target="_blank" rel="noreferrer">
                  {w.label}
                </a>
                <time>{ago(latest.at)}</time>
              </header>
              <p>{latest.summary.replace(/^New: /, '')}</p>
              <details>
                <summary>Show the new lines ({latest.lines.length})</summary>
                <ul>
                  {latest.lines.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
