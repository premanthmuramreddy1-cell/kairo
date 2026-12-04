import { useEffect, useRef, useState } from 'react';
import type { KairoEvent } from '@kairo/core';
import { api } from '../api';

type Wait = Extract<KairoEvent, { type: 'wait' }>;
const HOLD_MS = 1200;

// Kairo is paused until the user acts: a hand-off in the browser, a risky site, or the final submit.
export function WaitCard({ wait }: { wait: Wait }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const answer = async (a: 'approved' | 'declined') => {
    setBusy(true);
    setError('');
    try {
      await api.answerWait(wait.id, a);
    } catch (e) {
      setError((e as Error).message); // e.g. Touch ID cancelled: the card stays so they can retry
      setBusy(false);
    }
  };

  if (wait.kind === 'submit' || wait.kind === 'approve') {
    const submit = wait.kind === 'submit';
    return (
      <div className="overlay approve-overlay">
        <section
          className="sheet approve"
          role="dialog"
          aria-modal="true"
          aria-labelledby="approve-title"
        >
          <h1 id="approve-title">{wait.title}</h1>
          <p className="muted">{wait.detail}</p>
          <dl className="review">
            {(wait.fields ?? []).map((f, i) => (
              <div key={i} className={f.value.endsWith("(Kairo's guess)") ? 'guess' : ''}>
                <dt>{f.label}</dt>
                <dd>{f.value || '—'}</dd>
                {f.basis && <dd className="muted small basis">— {f.basis}</dd>}
              </div>
            ))}
          </dl>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="approve-actions">
            <button onClick={() => answer('declined')} disabled={busy}>
              {submit ? "Don't submit" : 'Cancel'}
            </button>
            <HoldButton
              label={submit ? 'Hold to submit' : 'Hold to approve'}
              disabled={busy}
              onConfirm={() => answer('approved')}
            />
          </div>
        </section>
      </div>
    );
  }

  const risk = wait.kind === 'risk';
  return (
    <div
      className={`ask-card wait-card ${risk ? 'risk' : ''}`}
      role="region"
      aria-label={wait.title}
    >
      <strong>{wait.title}</strong>
      <p>{wait.detail}</p>
      {!risk && (
        <p className="muted small">Use the Kairo browser window, then come back and click Done.</p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="file-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="primary" onClick={() => answer('approved')} disabled={busy}>
          {risk ? 'Open it anyway' : 'Done'}
        </button>
        <button onClick={() => answer('declined')} disabled={busy}>
          {risk ? "Don't open it" : 'Cancel'}
        </button>
      </div>
    </div>
  );
}

// Press and hold (mouse, touch, Space or Enter) for 1.2 s; letting go early cancels.
export function HoldButton({
  label,
  onConfirm,
  disabled,
}: {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const start = () => {
    if (disabled || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      onConfirm();
    }, HOLD_MS);
  };
  const cancel = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  };
  useEffect(() => cancel, []);
  return (
    <button
      className={`primary hold ${holding ? 'holding' : ''}`}
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && (e.preventDefault(), start())}
      onKeyUp={cancel}
      onBlur={cancel}
      aria-describedby="hold-hint"
    >
      <svg className="hold-ring" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="10" />
      </svg>
      {holding ? 'Keep holding…' : label}
      <span id="hold-hint" className="sr-only">
        Press and hold for about one second to confirm.
      </span>
    </button>
  );
}
