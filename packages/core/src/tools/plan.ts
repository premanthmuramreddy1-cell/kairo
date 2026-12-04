import type { Tool } from './types.js';
import { need, textList } from './util.js';

export const planTool: Tool = {
  name: 'plan',
  description:
    'Show the user a live checklist. For 3+ steps, call first, in the same reply as the independent tool calls.',
  parameters: {
    type: 'object',
    properties: {
      steps: { type: 'array', items: { type: 'string' }, description: '3-8 short steps' },
    },
    required: ['steps'],
  },
  label: (a) => `Planning ${textList(a.steps).length} steps`,
  async run(args, ctx) {
    const steps = textList(args.steps).slice(0, 12);
    need(steps.length, 'steps must be a non-empty list of short strings');
    ctx.plan.splice(
      0,
      ctx.plan.length,
      ...steps.map((text, i) => ({ text, status: i ? 'todo' : 'doing' }) as const),
    );
    ctx.emit({ type: 'plan', steps: [...ctx.plan] });
    return { content: `Plan shown with ${steps.length} steps. Step 0 is in progress.` };
  },
};

export const planUpdateTool: Tool = {
  name: 'plan_update',
  description: 'Mark a plan step done (and the next one in progress). Index starts at 0.',
  parameters: {
    type: 'object',
    properties: { index: { type: 'integer' }, status: { type: 'string', enum: ['doing', 'done'] } },
    required: ['index', 'status'],
  },
  label: (a) => `Step ${Number(a.index) + 1} ${a.status}`,
  async run(args, ctx) {
    const i = Number(args.index);
    need(
      Number.isInteger(i) && ctx.plan[i],
      `index must be 0-${ctx.plan.length - 1}; call plan first`,
    );
    need(args.status === 'doing' || args.status === 'done', 'status must be "doing" or "done"');
    // Steps run in order: moving on to step i means the ones before it are finished.
    for (let k = 0; k < i; k++) if (ctx.plan[k].status !== 'done') ctx.plan[k] = { ...ctx.plan[k], status: 'done' };
    ctx.plan[i] = { ...ctx.plan[i], status: args.status };
    if (args.status === 'done' && ctx.plan[i + 1]?.status === 'todo')
      ctx.plan[i + 1] = { ...ctx.plan[i + 1], status: 'doing' };
    ctx.emit({ type: 'plan', steps: [...ctx.plan] });
    return { content: 'Plan updated.' };
  },
};
