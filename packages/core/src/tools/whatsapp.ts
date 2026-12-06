import { untrusted, type Tool } from './types.js';
import { need } from './util.js';
import { planTasks } from '../deadlines.js';

// Lets the user ask "anything important on WhatsApp?". Messages are other people's words, so they go in the untrusted wrapper.
export const whatsappInboxTool: Tool = {
  name: 'whatsapp_inbox',
  description:
    "Read the user's recent WhatsApp messages that Kairo sorted as important (deadlines, exams, payments, things to reply to), newest first. Set all=true to also see the ones sorted as not important. Only works when the user linked WhatsApp in Settings.",
  parameters: {
    type: 'object',
    properties: {
      all: { type: 'boolean', description: 'Also include messages sorted as not important' },
      limit: { type: 'number', description: 'How many messages, default 20, at most 100' },
    },
  },
  label: () => 'Checking WhatsApp',
  async run(a, ctx) {
    need(ctx.whatsapp, 'WhatsApp is not available here.');
    const items = await ctx.whatsapp.inbox();
    if (!items.length)
      return {
        content:
          ctx.whatsapp.status().state === 'connected'
            ? 'No new WhatsApp messages have arrived since WhatsApp was linked.'
            : 'WhatsApp is not linked. The user can link it in Settings → Connections.',
      };
    const limit = Math.min(100, Math.max(1, Number(a.limit) || 20));
    const shown = items.filter((i) => a.all === true || i.important).slice(0, limit);
    const lines = shown.map(
      (i) =>
        `- ${new Date(i.at).toLocaleString()} · ${i.chat}${i.group ? ` (from ${i.from})` : ''} · ${
          i.important === undefined
            ? 'not sorted yet'
            : i.important
              ? `IMPORTANT: ${i.why ?? ''}`
              : 'not important'
        }\n  ${i.text.replace(/\s+/g, ' ')}`,
    );
    const skipped = items.filter((i) => i.important === false).length;
    return {
      content: `${untrusted('WhatsApp messages', lines.join('\n') || 'None of the recent messages were sorted as important.')}\n${skipped} recent messages were sorted as not important.`,
    };
  },
};

// "What do I have due?" / "what should I do first?": deadlines from WhatsApp, Google Calendar and reminders,
// and the order to start work in. Titles come from other people's messages, so they go in the untrusted wrapper.
export const comingUpTool: Tool = {
  name: 'coming_up',
  description:
    "What the user has coming up in the next 30 days: deadlines, exams and payments found in WhatsApp (with the PDF sent for them), Google Calendar events and reminders, soonest first, plus the order to start the work in (start-by dates). Use it for 'what is due', 'what should I do first', 'plan my week'.",
  parameters: { type: 'object', properties: {} },
  label: () => 'Checking what is coming up',
  async run(_a, ctx) {
    need(ctx.deadlines, 'Coming up is not available here.');
    // The whole 30 days, not the panel's first 60, so the plan never silently leaves deadlines out.
    const { items, more = 0 } = await ctx.deadlines(500);
    if (!items.length) return { content: 'Nothing is due in the next 30 days that Kairo knows of.' };
    const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    const when = (d: (typeof items)[number]) =>
      d.allDay ? day(d.at) : `${day(d.at)} ${new Date(d.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
    const files = (d: (typeof items)[number]) => (d.files?.length ? ` · file: ${d.files.map((f) => f.path).join(', ')}` : '');
    const list = items.map((d) => `- ${when(d)} · ${d.source}${d.kind ? ` (${d.kind})` : ''} · ${d.title}${d.detail ? ` · ${d.detail}` : ''}${files(d)}`);
    const plan = planTasks(items).map(
      (d, i) => `${i + 1}. start ${day(d.startBy!)} · ${d.title} · due ${when(d)} · about ${d.work} day(s) of work${files(d)}`,
    );
    return {
      content: untrusted('WhatsApp, calendar and reminders',
        `Coming up:\n${list.join('\n')}${more ? `\n…and ${more} more not listed` : ''}${plan.length ? `\n\nOrder to start the work:\n${plan.join('\n')}` : ''}`,
      ),
    };
  },
};
