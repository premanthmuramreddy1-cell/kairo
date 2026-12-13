import { useCallback, useEffect, useState } from 'react';
import type { Activity } from '@kairo/core';
import { api } from '../api';

const POLL_MS = 3000;

export interface ActivityState {
  items: Activity[] | null; // null until the first answer
  paused: boolean;
  error: string;
  refresh: () => Promise<void>;
}

// Polls while the tab is visible; the header badge and the panel share one list.
export function useActivity(): ActivityState {
  const [items, setItems] = useState<Activity[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const [list, p] = await Promise.all([api.listActivity(), api.activityPaused()]);
      setItems(list);
      setPaused(p);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => !document.hidden && void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);
  return { items, paused, error, refresh };
}

const ago = (since: number, now: number) => {
  const s = Math.max(0, Math.round((now - since) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
};

export function ActivityPanel({ state, onClose }: { state: ActivityState; onClose: () => void }) {
  const { items, paused, error, refresh } = state;
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const act = async (key: string, fn: () => Promise<void>) => {
    if (busy) return; // a double click must not fire twice
    setBusy(key);
    setActionError('');
    try {
      await fn();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      await refresh();
      setBusy('');
    }
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <section
        className="sheet activity"
        role="dialog"
        aria-modal="true"
        aria-labelledby="activity-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="sheet-head">
          <h1 id="activity-title">Activity</h1>
          <button autoFocus onClick={onClose} aria-label="Close activity">
            ✕
          </button>
        </div>
        <p className="muted">Everything Kairo is doing in the background. Stop any of it here.</p>
        {(error || actionError) && (
          <p className="activity-error" role="alert">
            {actionError || `Could not load activity: ${error}`}{' '}
            <button onClick={() => void refresh()}>Retry</button>
          </p>
        )}
        {items === null && !error && <p className="muted" role="status">Loading…</p>}
        {items?.length === 0 && (
          <p className="muted" role="status">
            Nothing is running right now.
          </p>
        )}
        {paused && (
          <p className="activity-paused" role="status">
            Reminders, page watches and routines are paused.
          </p>
        )}
        {!!items?.length && (
          <ul className="activity-list" aria-label="Running activity">
            {items.map((a) => (
              <li key={a.id} className="activity-row">
                <span className="activity-kind">{a.kind}</span>
                <span className="activity-label">{a.label}</span>
                <span className="muted">{ago(a.since, now)}</span>
                {a.stoppable && (
                  <button
                    className="danger"
                    disabled={!!busy}
                    aria-label={`Stop ${a.label}`}
                    onClick={() => void act(a.id, () => api.stopActivity(a.id))}
                  >
                    {busy === a.id ? 'Stopping…' : 'Stop'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="activity-actions">
          <button
            className="danger"
            disabled={!!busy || (!items?.length && !paused)}
            onClick={() => void act('all', () => api.stopAll())}
          >
            {busy === 'all' ? 'Stopping…' : 'Stop everything'}
          </button>
          <button
            disabled={!!busy || !paused}
            onClick={() => void act('resume', () => api.resumeBackground())}
          >
            {busy === 'resume' ? 'Resuming…' : 'Resume background'}
          </button>
        </div>
      </section>
    </div>
  );
}
