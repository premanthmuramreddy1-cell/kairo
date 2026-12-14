import type { KairoEvent } from '@kairo/core';

// Time-Travel Log: one frame per thing Kairo did, with the browser view right after it (when one exists).
export interface Frame {
  at: number; // ms since the task started
  label: string;
  tone: 'ok' | 'bad' | 'wait' | 'info';
  image?: string;
}
export interface Shot {
  at: number;
  image: string;
}

export function timeline(steps: KairoEvent[], shots: Shot[] = []): Frame[] {
  const frames: (Frame & { abs: number })[] = [];
  const byTool = new Map<string, Frame>();
  let last = steps.find((s) => s.at)?.at ?? 0;
  for (const s of steps) {
    const abs = (last = s.at ?? last); // old chats have no times: keep the previous one
    const add = (label: string, tone: Frame['tone'] = 'info') => {
      const f = { abs, at: 0, label, tone };
      frames.push(f);
      return f;
    };
    if (s.type === 'start') add('Started');
    else if (s.type === 'plan' && !frames.some((f) => f.label.startsWith('Plan:')))
      add(`Plan: ${s.steps.length} steps`);
    else if (s.type === 'tool:start') byTool.set(s.id, add(s.label));
    else if (s.type === 'tool:end') {
      const f = byTool.get(s.id);
      if (f)
        Object.assign(
          f,
          s.ok ? { tone: 'ok' } : { tone: 'bad', label: `${f.label}: ${s.summary}` },
        );
    } else if (s.type === 'file') add(`Made ${s.file.name}`, 'ok');
    else if (s.type === 'form')
      add(
        `Form page ${Math.max(1, s.page)}: ${s.fields.filter((f) => f.status === 'green' || f.status === 'amber').length}/${s.fields.length} fields`,
      );
    else if (s.type === 'wait') add(`Waiting for you: ${s.title}`, 'wait');
    else if (s.type === 'wait:end')
      add(
        s.answer === 'approved' ? 'You approved' : 'You declined',
        s.answer === 'approved' ? 'ok' : 'bad',
      );
    else if (s.type === 'error') add(s.message, 'bad');
    else if (s.type === 'final') add('Answered', 'ok');
  }
  const start = frames[0]?.abs ?? 0;
  const sorted = [...shots].sort((a, b) => a.at - b.at);
  return frames.map(({ abs, ...f }, i) => {
    const end = frames[i + 1]?.abs ?? Infinity;
    // The view as it stood when this step ended: the newest screenshot before the next step.
    const image = sorted.filter((sh) => sh.at < end).at(-1)?.image;
    return { ...f, at: abs - start, ...(image ? { image } : {}) };
  });
}

export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Small helpers behind an ordinary answer: using one does not turn a chat reply into a task.
const QUIET_TOOLS = new Set(['calculate', 'remember', 'forget', 'search_chats', 'use_skill']);
// Cards are for work (a plan, or a tool that does something); plain text replies get none.
export function isTask(steps: KairoEvent[]): boolean {
  return steps.some((s) => s.type === 'plan' || (s.type === 'tool:start' && !QUIET_TOOLS.has(s.name)));
}
