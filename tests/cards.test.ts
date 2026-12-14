import { describe, expect, it } from 'vitest';
import type { KairoEvent } from '@kairo/core';
import { isTask } from '../packages/ui/src/timeline';

const tool = (name: string) => ({ type: 'tool:start', id: name, name, label: name, runId: 'r', at: 0 }) as KairoEvent;
const model = { type: 'model', provider: 'groq', model: 'm', runId: 'r', at: 0 } as KairoEvent;

describe('cards are for tasks, not plain replies', () => {
  it('draws none for a text answer, even one that used a small helper', () => {
    expect(isTask([])).toBe(false);
    expect(isTask([model])).toBe(false);
    expect(isTask([tool('calculate'), tool('remember'), model])).toBe(false);
  });

  it('draws them for a plan or for a tool that does work', () => {
    expect(isTask([{ type: 'plan', steps: [], runId: 'r', at: 0 } as KairoEvent])).toBe(true);
    expect(isTask([model, tool('make_presentation')])).toBe(true);
    expect(isTask([tool('calculate'), tool('research')])).toBe(true);
  });
});
