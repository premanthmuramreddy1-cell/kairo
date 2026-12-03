import type { Tool } from './types.js';
import { need, textList } from './util.js';

// shortcut: ends the turn and the user's next message carries the answers; upgrade to an
// in-run round trip when forms (Phase 3) need answers mid-task.
export const askUserTool: Tool = {
  name: 'ask_user',
  description: 'Ask the user every missing question at once. Ends your turn; their reply has the answers.',
  parameters: {
    type: 'object',
    properties: { questions: { type: 'array', items: { type: 'string' } } },
    required: ['questions'],
  },
  label: (a) => `Asking ${textList(a.questions).length} question(s)`,
  async run(args, ctx) {
    const questions = textList(args.questions).slice(0, 10);
    need(questions.length, 'questions must be a non-empty list');
    ctx.emit({ type: 'ask', questions });
    return { content: `Quick questions before I start:\n${questions.map((q) => `- ${q}`).join('\n')}`, endTurn: true };
  },
};
