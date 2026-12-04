import { parseRoutine } from '../routines.js';
import type { Tool, ToolContext } from './types.js';
import { isText, need } from './util.js';

const routines = (ctx: ToolContext) => {
  need(ctx.routines, 'Routines are not available here.');
  return ctx.routines;
};

export const routineAddTool: Tool = {
  name: 'routine_add',
  description:
    'Set up an autopilot routine: a task Kairo runs on a schedule while the app is open, in its own chat. "when" is plain words: "every Monday 8am", "every day at 7:30 pm", "every weekday 9am", "every 2 hours", or "on the 1st of every month at 10am".',
  parameters: {
    type: 'object',
    properties: {
      task: { type: 'string', description: 'What Kairo should do each time, in one line' },
      when: { type: 'string' },
    },
    required: ['task', 'when'],
  },
  label: (a) => `Setting a routine: ${a.task}`,
  async run(a, ctx) {
    need(isText(a.task) && isText(a.when), 'Give the routine task and when it runs.');
    const svc = routines(ctx);
    need(parseRoutine(a.when), 'Kairo did not understand that time. Try "every Monday 8am" or "every 2 hours".');
    need(ctx.confirm, 'Routines need your approval here.');
    // A standing rule runs unattended with tools, so only the user's own click sets it up.
    const answer = await ctx.confirm({
      kind: 'approve',
      title: `Set up a routine: ${a.task}`,
      detail: `Kairo will run this on its own, every time, while the app is open: ${a.when}. You can pause it in Settings.`,
      fields: [
        { label: 'Task', value: a.task },
        { label: 'When', value: a.when },
      ],
    });
    if (answer !== 'approved') return { content: 'The user did not approve this routine, so nothing was set up.' };
    const r = await svc.add(a.task, a.when);
    return {
      content: `Routine set: "${r.task}", ${r.when}. Next run ${new Date(r.nextAt).toString()}. The user can pause it in Settings.`,
    };
  },
};

export const routineListTool: Tool = {
  name: 'routine_list',
  description: 'List the routines the user has set, with their schedule, next run and whether they are paused.',
  parameters: { type: 'object', properties: {} },
  label: () => 'Checking routines',
  async run(_a, ctx) {
    const list = await routines(ctx).list();
    if (!list.length) return { content: 'No routines are set yet.' };
    return {
      content: list
        .map((r) => `- "${r.task}", ${r.when}${r.paused ? ' (paused)' : `, next ${new Date(r.nextAt).toString()}`}`)
        .join('\n'),
    };
  },
};

// Pauses or resumes a routine by its task name. Nothing is ever deleted here.
export const routinePauseTool: Tool = {
  name: 'routine_pause',
  description:
    'Pause a routine the user named (match by its task text), or resume it with resume=true. Routines are paused, never removed.',
  parameters: {
    type: 'object',
    properties: {
      task: { type: 'string', description: 'The routine task text, as listed by routine_list' },
      resume: { type: 'boolean' },
    },
    required: ['task'],
  },
  label: (a) => `${a.resume ? 'Resuming' : 'Pausing'} routine: ${a.task}`,
  async run(a, ctx) {
    need(isText(a.task), 'Say which routine to pause.');
    const resume = a.resume === true;
    const r = await routines(ctx).setPaused(a.task, !resume);
    return {
      content: resume
        ? `Routine "${r.task}" is running again. Next run ${new Date(r.nextAt).toString()}.`
        : `Routine "${r.task}" is paused. It will not run until the user resumes it.`,
    };
  },
};
