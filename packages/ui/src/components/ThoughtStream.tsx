import { useEffect, useState } from 'react';
import type { KairoEvent, PlanStep } from '@kairo/core';
import { isTask, type Shot } from '../timeline';
import { TimeTravel } from './TimeTravel';

type Step = KairoEvent;

// Glass-box timeline inside each reply: plan, every tool call, which model answered.
export function ThoughtStream({
  steps,
  running,
  startedAt,
  durationMs,
  shots,
}: {
  steps: Step[];
  running: boolean;
  startedAt?: number;
  durationMs?: number;
  shots?: Shot[];
}) {
  const [open, setOpen] = useState(running);
  const [travel, setTravel] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => setOpen(running), [running]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  const plan = [...steps]
    .reverse()
    .find((s): s is Extract<Step, { type: 'plan' }> => s.type === 'plan')?.steps;
  const ends = new Map(steps.filter((s) => s.type === 'tool:end').map((s: any) => [s.id, s]));
  const tools = steps.filter(
    (s): s is Extract<Step, { type: 'tool:start' }> => s.type === 'tool:start',
  );
  const models = steps.filter((s): s is Extract<Step, { type: 'model' }> => s.type === 'model');
  const errors = steps.filter((s): s is Extract<Step, { type: 'error' }> => s.type === 'error');
  const lastModel = models.at(-1);
  const last = steps.at(-1);
  const busy = running && last?.type === 'busy' ? last : undefined;
  if (!running && !tools.length && !plan && !lastModel) return null;

  const seconds = Math.max(
    1,
    Math.round((running ? now - (startedAt ?? now) : (durationMs ?? 0)) / 1000),
  );
  const count = tools.length + (plan ? 1 : 0);
  const plain = !isTask(steps) && !errors.length; // a text reply: a quiet line, not a box
  const title = running
    ? `${plain ? 'Thinking' : 'Working'}… ${seconds}s`
    : count
      ? `Worked for ${seconds} s · ${count} step${count === 1 ? '' : 's'}`
      : `Thought for ${seconds} s`;

  return (
    <div className={`thought ${running ? 'running' : ''} ${plain ? 'plain' : ''}`}>
      <button className="thought-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="chev" aria-hidden>
          {open ? '▾' : '▸'}
        </span>{' '}
        {title}
      </button>
      {open && (
        <ol className="thought-body">
          {plan && <PlanList steps={plan} />}
          {tools.map((t) => {
            const end = ends.get(t.id) as Extract<Step, { type: 'tool:end' }> | undefined;
            return (
              <li key={t.id} className="step">
                <span
                  className={`icon ${end ? (end.ok ? 'ok' : 'bad') : 'spin'}`}
                  aria-label={end ? (end.ok ? 'done' : 'failed') : 'working'}
                />
                <span className="step-text">
                  {t.label}
                  {end && !end.ok && <span className="step-note"> — {end.summary}</span>}
                </span>
                {end && t.at !== undefined && end.at !== undefined && (
                  <span className="step-time">{fmtMs(Math.max(0, end.at - t.at))}</span>
                )}
              </li>
            );
          })}
          {busy && (
            <li className="step meta" role="status">
              The free models are busy, so Kairo is waiting {busy.seconds}s and will carry on by
              itself.
            </li>
          )}
          {running && <li className="step shimmer" aria-hidden />}
          {errors.map((e, i) => (
            <li key={`e${i}`} className="step error">
              {e.message}
            </li>
          ))}
          {lastModel && (
            <li className="step meta">
              Answered by {lastModel.provider} · {lastModel.model}
              {lastModel.remaining !== undefined && ` · ${lastModel.remaining} requests left today`}
            </li>
          )}
          {tools.length > 0 && (
            <li className="step meta">
              <button className="link" aria-expanded={travel} onClick={() => setTravel((t) => !t)}>
                {travel ? 'Hide' : 'Open'} Time-Travel Log
              </button>
            </li>
          )}
          {travel && (
            <li>
              <TimeTravel steps={steps} shots={shots} />
            </li>
          )}
        </ol>
      )}
    </div>
  );
}

function PlanList({ steps }: { steps: PlanStep[] }) {
  const done = steps.filter((s) => s.status === 'done').length;
  return (
    <li className="plan">
      <div className="plan-head">
        <span>
          {done}/{steps.length} done
        </span>
        <div
          className="progress"
          role="progressbar"
          aria-label="Plan progress"
          aria-valuemin={0}
          aria-valuemax={steps.length}
          aria-valuenow={done}
        >
          <span style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }} />
        </div>
      </div>
      <ul>
        {steps.map((s, i) => (
          <li key={i} className={`plan-${s.status}`}>
            <span aria-hidden className="plan-mark">
              {s.status === 'done' ? '✓' : s.status === 'doing' ? '◐' : '○'}
            </span>
            <span>{s.text}</span>
            <span className="sr-only"> ({s.status})</span>
          </li>
        ))}
      </ul>
    </li>
  );
}

const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
