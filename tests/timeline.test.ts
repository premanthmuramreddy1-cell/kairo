import { describe, expect, it } from 'vitest';
import type { KairoEvent } from '@kairo/core';
import { elapsed, timeline } from '../packages/ui/src/timeline.ts';

const T = 1_000_000;
const steps = [
  { type: 'start', runId: 'r', threadId: 't', at: T },
  {
    type: 'tool:start',
    runId: 'r',
    id: 'a',
    name: 'browser_open',
    label: 'Opening the form',
    at: T + 1000,
  },
  { type: 'tool:end', runId: 'r', id: 'a', ok: true, summary: 'ok', at: T + 3000 },
  {
    type: 'tool:start',
    runId: 'r',
    id: 'b',
    name: 'browser_fill',
    label: 'Filling 3 fields',
    at: T + 4000,
  },
  {
    type: 'tool:end',
    runId: 'r',
    id: 'b',
    ok: false,
    summary: '"Maybe" is not a choice',
    at: T + 5000,
  },
  {
    type: 'wait',
    runId: 'r',
    id: 'w',
    kind: 'submit',
    title: 'Submit the form?',
    detail: '',
    at: T + 6000,
  },
  { type: 'wait:end', runId: 'r', id: 'w', answer: 'approved', at: T + 9000 },
  { type: 'final', runId: 'r', text: 'Done', at: T + 12_000 },
] as KairoEvent[];

describe('Time-Travel Log timeline', () => {
  it('makes one frame per action, with times from the start and failures marked', () => {
    const f = timeline(steps);
    expect(f.map((x) => [elapsed(x.at), x.label, x.tone])).toEqual([
      ['0:00', 'Started', 'info'],
      ['0:01', 'Opening the form', 'ok'],
      ['0:04', 'Filling 3 fields: "Maybe" is not a choice', 'bad'],
      ['0:06', 'Waiting for you: Submit the form?', 'wait'],
      ['0:09', 'You approved', 'ok'],
      ['0:12', 'Answered', 'ok'],
    ]);
    expect(f.every((x) => !x.image)).toBe(true);
  });

  it('shows the browser view as it stood when each step ended, carrying it forward', () => {
    const f = timeline(steps, [
      { at: T + 2500, image: 'after-open' },
      { at: T + 4500, image: 'after-fill' },
    ]);
    expect(f.map((x) => x.image)).toEqual([
      undefined,
      'after-open',
      'after-fill',
      'after-fill',
      'after-fill',
      'after-fill',
    ]);
  });

  it('copes with old chats saved before steps had times', () => {
    const old = steps.map(({ at: _at, ...s }) => s) as KairoEvent[];
    expect(timeline(old).map((x) => x.at)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(elapsed(75_400)).toBe('1:15');
  });
});
