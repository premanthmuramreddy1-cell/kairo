import { useEffect, useRef, useState } from 'react';
import type { DeadlineList, Watch } from '@kairo/core';
import { planTasks } from '@kairo/core/deadlines'; // browser-safe: no Node imports
import { api } from '../api';
import { WatchUpdates } from './WatchUpdates';
import { groupDeadlines, planPrompt } from '../deadlines';
import { Calendar } from './Calendar';

// The "Coming up" panel on the right: WhatsApp deadlines, Google Calendar and reminders, soonest first.
// Wide windows always show it; narrow ones open it as a drawer from the header button.
export function Deadlines(props: {
  open: boolean; // the drawer, on narrow windows
  refreshKey: number; // bumped when a WhatsApp alert or reminder arrives
  onClose: () => void;
  onCount: (n: number) => void;
  onConnect: (what: 'whatsapp' | 'google') => void;
  onPlan: (prompt: string) => void; // asks Kairo for a day-by-day plan
}) {
  // Items the user removed from Coming up: hidden on this device, newest 300 kept.
  const [removed, setRemoved] = useState<string[]>(() => readIds(REMOVED_KEY));
  const remove = (id: string) =>
    setRemoved((r) => {
      const next = [...r.filter((x) => x !== id), id].slice(-300);
      localStorage.setItem(REMOVED_KEY, JSON.stringify(next));
      return next;
    });
  const [list, setList] = useState<DeadlineList>();
  const [watches, setWatches] = useState<Watch[]>([]);
  useEffect(() => {
    let live = true;
    // Read again on every watch alert and once a minute, so a new notice shows without a reload.
    const load = () => api.listRadar().then((r) => live && setWatches(r.watches), () => {});
    void load();
    const t = setInterval(load, 60_000);
    return () => ((live = false), clearInterval(t));
  }, [props.refreshKey]);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [retry, setRetry] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      api
        .deadlines()
        .then((l) => {
          if (!live) return;
          setList(l);
          setFailed(false);
          setNow(Date.now());
        })
        .catch(() => live && setFailed(true));
    void load();
    const every = setInterval(load, 5_000); // the list is read from this computer, so new dates show at once
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(every);
      window.removeEventListener('focus', load);
    };
  }, [props.refreshKey, retry]);
  // As a drawer: focus goes in when it opens and back to the header button when it closes.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (props.open) closeRef.current?.focus();
    else if (wasOpen.current) document.querySelector<HTMLElement>('.rail-toggle')?.focus();
    wasOpen.current = props.open;
    if (!props.open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [props.open]);

  const shown = list ? list.items.filter((d) => !removed.includes(d.id)) : [];
  const groups = list ? groupDeadlines(shown, now) : [];
  // One number for the badge here and the header button: what has not passed yet, plus any beyond the list.
  const count = groups.flatMap((g) => g.items).filter((d) => !d.passed).length + (list?.more ?? 0);
  useEffect(() => props.onCount(count), [count]);
  const plan = list ? planTasks(shown) : [];
  const [fileError, setFileError] = useState('');
  const openFile = (path: string) => {
    setFileError('');
    api.openFile(path).catch((e) => setFileError((e as Error).message));
  };
  return (
    <aside
      className={`rail${props.open ? ' open' : ''}`}
      aria-label="Coming up"
      role={props.open ? 'dialog' : undefined}
      aria-modal={props.open || undefined}
    >
      <header className="rail-head">
        <h2>WhatsApp planner</h2>
        {count > 0 && <span className="rail-count">{count}</span>}
        <button ref={closeRef} className="ghost rail-close" onClick={props.onClose} aria-label="Close Coming up">
          ×
        </button>
      </header>
      {fileError && (
        <p className="muted small rail-empty" role="alert">
          {fileError}
        </p>
      )}
      <div className="rail-body">
        {!list && !failed && <p className="muted small rail-empty">Loading…</p>}
        {failed && (
          <p className="muted small rail-empty">
            {list ? 'Could not update just now. ' : 'Could not load what is coming up. '}
            <button className="ghost rail-retry" onClick={() => setRetry((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {list && <Calendar items={groups.flatMap((g) => g.items)} now={now} onOpen={openFile} onRemove={remove} />}
        {plan.length > 0 && (
          <button className="rail-link plan-ask" onClick={() => props.onPlan(planPrompt(plan, now))}>
            Make a day-by-day plan
          </button>
        )}
        {list && list.more > 0 && (
          <p className="muted small rail-empty">
            {list.more} more in the next 30 days. Ask Kairo "what is due this month?" to see them all.
          </p>
        )}
        <section className="rail-links" aria-label="Watched links">
          <h3>Watched links</h3>
          <WatchUpdates watches={watches} />
          {watches
            .filter((w) => !w.updates?.length)
            .map((w) => (
              <p key={w.id} className="small">
                <a href={w.url} target="_blank" rel="noreferrer">
                  {w.label}
                </a>{' '}
                <span className="muted">· nothing new yet</span>
              </p>
            ))}
          {!watches.length && <p className="muted small">Ask Kairo to watch a page, and what is new on it shows here.</p>}
        </section>
      </div>
      {list && (!list.whatsapp || list.calendar !== 'connected') && (
        <footer className="rail-foot">
          {list.calendar === 'failed' && (
            <p className="muted small">
              Google Calendar could not be reached. Kairo tries again shortly.
            </p>
          )}
          {!list.whatsapp && (
            <button className="rail-link" onClick={() => props.onConnect('whatsapp')}>
              Link WhatsApp
            </button>
          )}
          {list.calendar === 'off' && (
            <button className="rail-link" onClick={() => props.onConnect('google')}>
              Connect Google Calendar
            </button>
          )}
        </footer>
      )}
    </aside>
  );
}

const REMOVED_KEY = 'kairo.deadlines.removed';
function readIds(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
