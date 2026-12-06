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
    'Remind the user at a time (desktop notification, plus voice if they turned it on). Use for deadlines, exams and follow-ups. For "in 10 minutes" or "in 2 hours" give in_minutes; otherwise give "when" as a local date-time like 2026-12-04T09:00 (no Z, no offset), worked out from today\'s date and time.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'What to remind them about, in a short line' },
      when: { type: 'string', description: 'Local date and time, like 2026-12-04T09:00' },
      in_minutes: {
        type: 'number',
        description: 'Minutes from now, for relative times like "in 5 minutes"',
      },
    },
    required: ['text'],
  },
  label: (a) => `Setting a reminder: ${a.text}`,
  async run(a, ctx) {
    need(isText(a.text), 'Give the reminder text.');
    let at: number;
    if (typeof a.in_minutes === 'number') {
      need(
        Number.isFinite(a.in_minutes) && a.in_minutes > 0 && a.in_minutes <= 525_600,
        'in_minutes must be above 0 and at most a year (525600).',
      );
      at = Date.now() + a.in_minutes * 60_000;
    } else {
      need(isText(a.when), 'Give "when" (a local date and time) or in_minutes.');
      // A bare date parses as UTC midnight (05:30 in India, the evening before in the US), so ask for the time.
      need(!/^\d{4}-\d{2}-\d{2}$/.test(a.when.trim()), 'Give the time too, like 2026-12-04T09:00.');
      at = new Date(a.when).getTime(); // a date-time with no offset = the user's local time
    }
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
