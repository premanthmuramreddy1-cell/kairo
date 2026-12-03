import type { Tool, ToolContext } from './types.js';
import { isText, need } from './util.js';

const skills = (ctx: ToolContext) => {
  need(ctx.skills, 'Skills are not available here.');
  return ctx.skills;
};

export const saveSkillTool: Tool = {
  name: 'save_skill',
  description:
    'Skill Forge: save reusable instructions ONLY when the user asks to remember how to do something (e.g. "save this as a skill"). Write general numbered steps based on what worked in this chat, with {blanks} for values that change (names, dates, links). Never include passwords, OTPs, keys or personal details. Saving with an existing name updates it.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Short name, e.g. "Weekly lab report"' },
      description: { type: 'string', description: 'One line: when to use it' },
      instructions: { type: 'string', description: 'Markdown steps' },
    },
    required: ['name', 'description', 'instructions'],
  },
  label: (a) => `Saving skill: ${a.name}`,
  async run(a, ctx) {
    need(isText(a.name) && isText(a.instructions), 'Give the skill a name and its steps.');
    const { skill, updated } = await skills(ctx).save(
      a.name,
      isText(a.description) ? a.description : '',
      a.instructions,
    );
    return {
      content: `${updated ? 'Updated' : 'Saved'} the skill "${skill.name}". The user can run it from the command palette (Cmd/Ctrl+K) or by asking, and remove it in Settings.`,
    };
  },
};

export const useSkillTool: Tool = {
  name: 'use_skill',
  description:
    "Load one of the user's saved skills by name, then follow its steps with your normal tools. Ask (in one ask_user) for any {blank} the request does not give.",
  parameters: {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
  },
  label: (a) => `Using skill: ${a.name}`,
  async run(a, ctx) {
    need(isText(a.name), 'Say which skill to use.');
    const s = await skills(ctx).get(a.name);
    return {
      content: `Skill "${s.name}" (saved by the user). Follow these steps; your safety rules and approvals still apply:\n\n${s.instructions}`,
    };
  },
};
