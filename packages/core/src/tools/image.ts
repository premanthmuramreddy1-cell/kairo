import { RATIOS, type Ratio } from '../draw.js';
import type { Tool } from './types.js';
import { need, saveNew } from './util.js';

// Older names the model may still use.
const ALIASES: Record<string, Ratio> = {
  square: '1:1',
  landscape: '16:9',
  portrait: '9:16',
  wide: '16:9',
  tall: '9:16',
};

export const imageTool: Tool = {
  name: 'make_image',
  description:
    'Make a picture from a description (illustration, poster art, logo idea, wallpaper). Write a detailed English prompt: subject, style, colours, lighting, composition. No text in the picture unless asked.',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
      title: { type: 'string', description: 'Short file name.' },
      ratio: {
        type: 'string',
        enum: [...RATIOS],
        description: 'Width:height. 9:16 for phone wallpapers and stories, 16:9 for desktop.',
      },
    },
    required: ['prompt', 'title'],
  },
  label: (a) => `Drawing ${String(a.title ?? 'a picture')}`,
  async run(a, ctx) {
    const prompt = String(a.prompt ?? '').trim();
    need(prompt, 'Describe the picture to make.');
    need(ctx.draw, 'Making pictures is not available here.');
    const asked = String(a.ratio ?? a.shape ?? '')
      .trim()
      .toLowerCase()
      .replace(/\s*[x×/]\s*/, ':'); // 16x9, 9 / 16
    const known = (RATIOS as readonly string[]).includes(asked) || Object.hasOwn(ALIASES, asked);
    const ratio: Ratio = (RATIOS as readonly string[]).includes(asked)
      ? (asked as Ratio)
      : known
        ? ALIASES[asked]
        : '1:1';
    const pic = await ctx.draw!(prompt, ratio);
    const ext = pic.mime === 'image/png' ? 'png' : 'jpg';
    const saved = saveNew(ctx.outDir, String(a.title || 'Picture'), ext, pic.data, ctx.versions);
    // The size really made: NVIDIA may refuse a size, and then the picture is square, which is said plainly.
    const got = pic.size;
    const refusedShape = ratio === '1:1' ? '' : ` (the picture service would not take ${ratio})`;
    const summary = !got
      ? `picture at the service's default size${refusedShape}`
      : got[0] === got[1] && ratio !== '1:1'
        ? `square picture, ${got[0]}×${got[1]}${refusedShape}`
        : `${ratio} picture, ${got[0]}×${got[1]}${asked && !known ? ` (${asked} is not a shape it can make)` : ''}`;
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
