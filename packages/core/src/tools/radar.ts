import { MIN_WATCH_MIN } from '../radar.js';
import type { Tool, ToolContext } from './types.js';
import { isText, need } from './util.js';

const radar = (ctx: ToolContext) => {
  need(ctx.radar, 'Reminders and site watching are not available here.');
  return ctx.radar;
};

export const setReminderTool: Tool = {
  name: 'set_reminder',
  description:
    'Remind the user at a time (desktop notification, plus voice if they turned it on). Use for deadlines, exams and follow-ups. "when" is a local date-time like 2026-12-04T09:00; work it out from today\'s date and time.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'What to remind them about, in a short line' },
      when: { type: 'string' },
    },
    required: ['text', 'when'],
  },
  label: (a) => `Setting a reminder: ${a.text}`,
  async run(a, ctx) {
    need(isText(a.text) && isText(a.when), 'Give the reminder text and when.');
    const at = new Date(a.when).getTime(); // no time zone given = the user's local time
    const r = await radar(ctx).addReminder(a.text, at);
    return {
      content: `Reminder set for ${new Date(r.at).toString()}: "${r.text}". The user can see and remove it in Settings.`,
    };
  },
};

export const watchSiteTool: Tool = {
  name: 'watch_site',
  description: `Deadline Radar: check a public page (exam board notices, application portals, result pages) every so often and alert the user when it changes. Minimum every ${MIN_WATCH_MIN} minutes; default 60.`,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      label: { type: 'string', description: 'Short name, e.g. "JEE Main notices"' },
      every_minutes: { type: 'number' },
    },
    required: ['url', 'label'],
  },
  label: (a) => `Watching ${a.label || a.url}`,
  async run(a, ctx) {
    need(isText(a.url), 'Give the page address to watch.');
    const w = await radar(ctx).addWatch(
      a.url.trim(),
      isText(a.label) ? a.label : '',
      Number(a.every_minutes) || 60,
    );
    return {
      content: `Now watching "${w.label}" (${w.url}) every ${w.everyMin} minutes. The user gets a notification when it changes and can stop it in Settings.`,
    };
  },
};
