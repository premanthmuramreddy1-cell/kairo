import { untrusted, type Tool } from './types.js';
import { need } from './util.js';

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
