import { describe, expect, it } from 'vitest';
import type { Router } from '@kairo/core';
import { compose, filled } from '../packages/core/src/studio';

const reply = (content: unknown) => ({ message: { role: 'assistant' as const, content: JSON.stringify(content) }, provider: 'groq' as const, model: 'm' });

describe('slides with nothing in them', () => {
  it('are told apart from finished ones', () => {
    expect(filled({ title: 'T', layout: 'cards', brief: 'Show use cases' })).toBe(false);
    expect(filled({ title: 'T', layout: 'cards', cards: [{ heading: 'A' }, { heading: 'B' }] })).toBe(false);
    expect(filled({ title: 'T', layout: 'bullets', bullets: ['one point', 'another point'] })).toBe(true);
    expect(filled({ heading: 'H', paragraphs: ['A real paragraph.'] })).toBe(true);
  });
  it('are written again when a model only echoes the outline', async () => {
    const parts = Array.from({ length: 3 }, (_, i) => ({ title: `S${i}`, layout: 'bullets', brief: 'prove it' }));
    let writes = 0;
    const router = {
      chat: async ({ messages }: Parameters<Router['chat']>[0]) => {
        const system = String(messages[0].content);
        if (system.includes('presentation director')) return reply({ title: 'Tides', slides: parts });
        if (system.includes('leading expert')) return reply({ angles: [] });
        writes++;
        // The first answer hands the outline back; the next one does the work.
        return reply({ slides: writes === 1 ? parts : parts.map((p) => ({ title: p.title, layout: 'bullets', bullets: ['a full point', 'and a second one'] })) });
      },
    } as unknown as Router;
    const deck = await compose({ kind: 'deck', request: 'tides', router, notes: Promise.resolve(undefined), emit: () => {} });
    expect(writes).toBe(2);
    expect(deck!.slides.slice(1).map((s: { bullets: string[] }) => s.bullets.length)).toEqual([2, 2, 2]);
  });
});
