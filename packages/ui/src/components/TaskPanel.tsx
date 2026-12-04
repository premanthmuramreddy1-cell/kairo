import type { KairoEvent } from '@kairo/core';
import type { Shot } from '../timeline';
import { TimeTravel } from './TimeTravel';

type FormEvent = Extract<KairoEvent, { type: 'form' }>;
const STATUS_TEXT = {
  green: 'sure',
  amber: 'guessed, check it',
  red: 'missing',
  todo: 'optional',
} as const;

// Live Task Panel: the browser view and every field's chip while Kairo fills a form (Ghost Hands).
export function TaskPanel({
  form,
  screenshot,
  running,
  steps,
  shots,
  onClose,
}: {
  form: FormEvent;
  screenshot?: string;
  running: boolean;
  steps: KairoEvent[];
  shots?: Shot[];
  onClose: () => void;
}) {
  const done = form.fields.filter((f) => f.status === 'green' || f.status === 'amber').length;
  // A saved form's field was renamed since last time; Kairo matched it anyway. Shown so the user can check it.
  const heals = steps.filter((s): s is Extract<KairoEvent, { type: 'heal' }> => s.type === 'heal' && s.url === form.url);
  const total = form.fields.length || 1;
  return (
    <aside
      className="preview task-panel"
      aria-label="Live task panel"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <header className="preview-head">
        <strong>{form.title || 'Form'}</strong>
        <span className="muted">
          Page {Math.max(1, form.page)} · {done}/{form.fields.length} fields
        </span>
        <button onClick={onClose} aria-label="Close task panel">
          ✕
        </button>
      </header>
      {heals.length > 0 && (
        <ul className="heal-list" aria-label="Fields Kairo adapted">
          {heals.map((h, i) => (
            <li key={i} className="chip chip-amber">
              <span className="chip-label">Kairo adapted to a changed field: “{h.from}” is now “{h.to}”</span>
            </li>
          ))}
        </ul>
      )}
      <div
        className="progress"
        role="progressbar"
        aria-label="Fields done on this page"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
      >
        <span style={{ width: `${(done / total) * 100}%` }} />
      </div>
      {screenshot ? (
        <img
          className="browser-view"
          src={screenshot}
          alt={`Live view of ${form.title || 'the form'}`}
        />
      ) : (
        <p className="muted preview-msg">
          {running
            ? 'The form is open in the browser window.'
            : 'Live view ends when the task finishes.'}
        </p>
      )}
      <ul className="field-chips">
        {form.fields.map((f) => (
          <li key={f.id} className={`chip chip-${f.status}`}>
            <span className="chip-dot" aria-hidden />
            <span className="chip-label">{f.label || 'Unnamed field'}</span>
            {f.value && <span className="chip-value">{f.value}</span>}
            {f.basis && <span className="chip-basis muted small">— {f.basis}</span>}
            <span className="sr-only">({STATUS_TEXT[f.status]})</span>
          </li>
        ))}
        {!form.fields.length && <li className="muted small">No fields on this page.</li>}
      </ul>
      <p className="muted small legend">
        <span className="chip-dot green" aria-hidden /> sure{' '}
        <span className="chip-dot amber" aria-hidden /> guessed{' '}
        <span className="chip-dot red" aria-hidden /> missing
      </p>
      <details className="tt-details">
        <summary>Time-Travel Log</summary>
        <TimeTravel steps={steps} shots={shots} />
      </details>
    </aside>
  );
}
