import { statSync } from 'node:fs';
import { describeAttachment, inputPath, kindOf } from '../attachments.js';
import type { Tool } from './types.js';
import { isText, need } from './util.js';

export const readAttachmentTool: Tool = {
  name: 'read_attachment',
  description:
    "Read again a file the user attached to this chat, by its file name. Use it when the attachment's text is no longer in view.",
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', description: 'File name as shown in the chat' } },
    required: ['name'],
  },
  label: (a) => `Reading ${a?.name ?? 'an attachment'}`,
  async run(args, ctx) {
    need(isText(args.name), 'Give the file name of the attachment to read.');
    const path = inputPath(ctx.outDir, args.name);
    const size = statSync(path).size;
    return {
      content: await describeAttachment(path, { name: args.name, size, kind: kindOf(args.name) }, ctx.see),
    };
  },
};
