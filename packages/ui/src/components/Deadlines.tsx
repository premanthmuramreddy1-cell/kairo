import { useEffect, useRef, useState, type KeyboardEvent as KeyEvent } from 'react';
import type { Deadline, DeadlineList, Watch } from '@kairo/core';
import { planTasks } from '@kairo/core/deadlines'; // browser-safe: no Node imports
import { api } from '../api';
import { WatchUpdates } from './WatchUpdates';
import { dayLabel, groupDeadlines, planPrompt, SOURCE_LABEL, startLabel, timeLabel } from '../deadlines';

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
  const [tab, setTab] = useState<'upcoming' | 'plan'>('upcoming');
  const [done, setDone] = useState<string[]>(() => readIds(DONE_KEY));
  const toggleDone = (id: string) =>
    setDone((d) => {
      const next = d.includes(id) ? d.filter((x) => x !== id) : [...d, id];
      localStorage.setItem(DONE_KEY, JSON.stringify(next));
      return next;
    });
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
  const todo = plan.filter((d) => !done.includes(d.id));
  // Done marks are kept only for tasks still in the plan, so the list never grows or drops a live one.
  useEffect(() => {
    if (!list) return;
    const live = new Set(plan.map((d) => d.id));
    if (done.every((id) => live.has(id))) return;
    const next = done.filter((id) => live.has(id));
    localStorage.setItem(DONE_KEY, JSON.stringify(next));
    setDone(next);
  }, [list]);
  const [fileError, setFileError] = useState('');
  const openFile = (path: string) => {
    setFileError('');
    api.openFile(path).catch((e) => setFileError((e as Error).message));
  };
  const tabs = ['upcoming', 'plan'] as const;
  const tabKeys = (e: KeyEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tabs[(tabs.indexOf(tab) + 1) % 2];
    setTab(next);
    document.getElementById(`rail-tab-${next}`)?.focus();
  };
  return (
    <aside
      className={`rail${props.open ? ' open' : ''}`}
      aria-label="Coming up"
      role={props.open ? 'dialog' : undefined}
      aria-modal={props.open || undefined}
    >
      <header className="rail-head">
        <h2>Coming up</h2>
        {count > 0 && <span className="rail-count">{count}</span>}
        <button ref={closeRef} className="ghost rail-close" onClick={props.onClose} aria-label="Close Coming up">
          ×
        </button>
      </header>
      <div className="rail-tabs" role="tablist" aria-label="View" onKeyDown={tabKeys}>
        {tabs.map((t) => (
          <button
            key={t}
            id={`rail-tab-${t}`}
            role="tab"
            aria-selected={tab === t}
            aria-controls="rail-panel"
            tabIndex={tab === t ? 0 : -1}
            className={tab === t ? 'on' : ''}
            onClick={() => setTab(t)}
          >
            {t === 'plan' ? 'Plan' : 'Upcoming'}
            {t === 'plan' && todo.length > 0 && <span className="rail-tab-count">{todo.length}</span>}
          </button>
        ))}
      </div>
      {fileError && (
        <p className="muted small rail-empty" role="alert">
          {fileError}
        </p>
      )}
      {tab === 'plan' ? (
        <div className="rail-body" id="rail-panel" role="tabpanel" aria-labelledby="rail-tab-plan">
          {!list && <p className="muted small rail-empty">Loading…</p>}
          {list && !plan.length && (
            <p className="muted small rail-empty">
              Nothing to work on yet. Projects, assignments and exams from WhatsApp show here in the order to start them.
            </p>
          )}
          {plan.length > 0 && (
            <ol className="plan">
              {plan.map((d) => (
                <PlanItem key={d.id} d={d} now={now} done={done.includes(d.id)} onDone={() => toggleDone(d.id)} onOpen={openFile} />
              ))}
            </ol>
          )}
          {todo.length > 0 && (
            <button className="rail-link plan-ask" onClick={() => props.onPlan(planPrompt(todo, now))}>
              Make a day-by-day plan
            </button>
          )}
        </div>
      ) : (
      <div className="rail-body" id="rail-panel" role="tabpanel" aria-labelledby="rail-tab-upcoming">
        {!list && !failed && <p className="muted small rail-empty">Loading…</p>}
        {failed && (
          <p className="muted small rail-empty">
            {list ? 'Could not update just now. ' : 'Could not load what is coming up. '}
            <button className="ghost rail-retry" onClick={() => setRetry((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {list && !groups.length && (
          <p className="muted small rail-empty">Nothing due in the next 30 days.</p>
        )}
        <WatchUpdates watches={watches} />
        {groups.map((g) => (
          <section key={g.label} className="rail-day">
            <h3>{g.label}</h3>
            <ul>
              {g.items.map((d) => (
                <li key={d.id} className={`dl${d.passed ? ' passed' : ''}`}>
                  <span className="dl-time">{d.passed ? 'Passed' : timeLabel(d)}</span>
                  <span className="dl-main">
                    {d.url ? (
                      <a className="dl-title" href={d.url} target="_blank" rel="noreferrer">
                        {d.title}
                      </a>
                    ) : (
                      <span className="dl-title">{d.title}</span>
                    )}
                    <span className="dl-meta">
                      <span className={`dl-src src-${d.source}`}>{SOURCE_LABEL[d.source]}</span>
                      {d.detail && <span className="dl-detail">{d.detail}</span>}
                    </span>
                    <Files d={d} onOpen={openFile} />
                  </span>
                  <button className="dl-remove ghost" onClick={() => remove(d.id)} aria-label={`Remove: ${d.title}`} title="Remove from Coming up">
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {list && list.more > 0 && (
          <p className="muted small rail-empty">
            {list.more} more in the next 30 days. Ask Kairo "what is due this month?" to see them all.
          </p>
        )}
      </div>
      )}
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

const DONE_KEY = 'kairo.plan.done';
const REMOVED_KEY = 'kairo.deadlines.removed';
function readIds(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

// The PDF or picture that came with a WhatsApp task; opens in the computer's own viewer.
function Files({ d, onOpen }: { d: Deadline; onOpen: (path: string) => void }) {
  if (!d.files?.length) return null;
  return (
    <span className="dl-files">
      {d.files.map((f) => (
        <button key={f.path} className="dl-file" onClick={() => onOpen(f.path)} title={`Open ${f.name}`}>
          {f.name}
        </button>
      ))}
    </span>
  );
}

function PlanItem(p: { d: Deadline; now: number; done: boolean; onDone: () => void; onOpen: (path: string) => void }) {
  const { d } = p;
  const late = !p.done && d.startBy! <= p.now && d.at - p.now < (d.work ?? 0) * 86_400_000;
  return (
    <li className={`plan-item${p.done ? ' done' : ''}`}>
      <input type="checkbox" checked={p.done} onChange={p.onDone} aria-label={`Done: ${d.title}`} />
      <span className="dl-main">
        <span className="dl-title">{d.title}</span>
        <span className="dl-meta">
          <span className={`plan-start${late ? ' late' : ''}`}>{p.done ? 'Done' : startLabel(d.startBy!, p.now)}</span>
          <span className="dl-detail">
            Due {dayLabel(d.at, p.now)}
            {d.allDay ? '' : ` ${timeLabel(d)}`} · ~{d.work} day{d.work === 1 ? '' : 's'}
          </span>
        </span>
        <Files d={d} onOpen={p.onOpen} />
      </span>
    </li>
  );
}
