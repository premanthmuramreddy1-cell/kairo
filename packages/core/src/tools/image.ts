import type { Tool } from './types.js';
import { need, saveNew } from './util.js';

const SHAPES = ['square', 'landscape', 'portrait'] as const;

export const imageTool: Tool = {
  name: 'make_image',
  description:
    'Make a picture from a description (illustration, poster art, logo idea, wallpaper). Write a detailed English prompt: subject, style, colours, lighting, composition. No text in the picture unless asked.',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
      title: { type: 'string', description: 'Short file name.' },
      shape: { type: 'string', enum: [...SHAPES] },
    },
    required: ['prompt', 'title'],
  },
  label: (a) => `Drawing ${String(a.title ?? 'a picture')}`,
  async run(a, ctx) {
    const prompt = String(a.prompt ?? '').trim();
    need(prompt, 'Describe the picture to make.');
    need(ctx.draw, 'Making pictures is not available here.');
    const shape = SHAPES.includes(a.shape) ? a.shape : 'square';
    const pic = await ctx.draw!(prompt, shape);
    const ext = pic.mime === 'image/png' ? 'png' : 'jpg';
    const saved = saveNew(ctx.outDir, String(a.title || 'Picture'), ext, pic.data, ctx.versions);
    const summary = `${shape} picture`;
    // shortcut: the picture travels inside the card (~100-300 KB) so the chat shows it without a file read;
    // switch to a file URL if chats start holding many pictures.
    return {
      content: `Saved ${saved.name} (${summary}). The user sees it in the chat; do not describe it at length.`,
      file: {
        ...saved,
        kind: 'image',
        summary,
        image: `data:${pic.mime};base64,${pic.data.toString('base64')}`,
      },
    };
  },
};
