import { describe, expect, it, vi } from 'vitest';
import { recompose } from '../packages/core/src/studio';
import { disappointed, wantsMore } from '../packages/core/src/revise';
import type { Router } from '@kairo/core';

const slide = (title: string) => ({ layout: 'bullets', title, bullets: ['old point one', 'old point two'] });
const args = { title: 'Tides', theme: 'ocean', slides: [{ layout: 'title', title: 'Tides' }, slide('Moon'), slide('Sun')] };
const reply = (content: unknown) => ({ message: { role: 'assistant', content: JSON.stringify(content) }, provider: 'groq', model: 'm' });

describe('asked to do better', () => {
  it('knows disappointment from a small tweak', () => {
    for (const s of ['this is mid', 'make it better', '1/10', 'add more detail']) expect(disappointed(s), s).toBe(true);
    expect(wantsMore('make it dark')).toBe(false);
    expect(wantsMore('put more about spring tides')).toBe(true);
  });
  it('rebuilds every part and keeps the old one where the new is thinner', async () => {
    const richer = { layout: 'bullets', title: 'Moon', bullets: ['a much fuller point about the pull of the Moon', 'and another with the mechanism explained'] };
    const chat = vi.fn(async () => reply({ slides: [richer, { layout: 'bullets', title: 'S', bullets: [] }] }));
    const out = await recompose({ kind: 'deck', args, request: 'this is mid', router: { chat } as unknown as Router, emit: () => {} });
    expect(out!.slides[0]).toEqual(args.slides[0]);
    expect(out!.slides[1].bullets[0]).toContain('much fuller');
    expect(out!.slides[2]).toEqual(args.slides[2]);
  });
});

describe('when no model answers a rebuild', () => {
  it('gives up after one quick try instead of three long ones', async () => {
    const chat = vi.fn(async () => {
      throw new Error('limit');
    });
    const out = await recompose({ kind: 'deck', args, request: 'this is mid', router: { chat } as unknown as Router, emit: () => {} });
    expect(out).toBeUndefined();
    // two writers-worth of tries for the one group, then a single whole-file attempt
    expect(chat).toHaveBeenCalledTimes(3);
  });
});
