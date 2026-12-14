import { describe, expect, it, vi } from 'vitest';
import { createRouter } from '@kairo/core';
// Sums and the clock need no model; a model that only thinks is dropped.
import { instantAnswer } from '../packages/core/src/instant';

describe('instant answers', () => {
  it('works out sums and the date on this computer', async () => {
    expect(await instantAnswer('what is 17 * 24')).toContain('**408**');
    expect(await instantAnswer('25% of 80 =')).toContain('**20**');
    expect(await instantAnswer('calculate 10/4')).toContain('2.5');
    expect(await instantAnswer('5 / 0 =')).toContain('division by zero');
    expect(await instantAnswer("what's today's date", new Date('2026-12-14T10:00:00'))).toContain('2026');
  });
  it('leaves everything else to the models', async () => {
    for (const q of ['24/7', '10-12', '12/04/2026', 'what is photosynthesis', 'we met 3 + 4 times, why?', '2026', 'hi']) {
      expect(await instantAnswer(q), q).toBeUndefined();
    }
  });
});

describe('a model that only thinks', () => {
  it('is dropped for another, and asked last afterwards', async () => {
    const asked: string[] = [];
    const sse = (chunks: string[], signal: AbortSignal, forever: boolean) =>
      new Response(
        new ReadableStream({
          start(c) {
            for (const x of chunks) c.enqueue(new TextEncoder().encode(`data: ${x}\n\n`));
            if (forever) signal.addEventListener('abort', () => c.error(signal.reason));
            else c.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).model);
      const thinking = asked.length === 1;
      const delta = thinking ? { reasoning: 'hmm' } : { content: 'done' };
      return sse([JSON.stringify({ choices: [{ delta }] })], init.signal!, thinking);
    });
    const router = createRouter({
      getKey: async (p) => (p === 'groq' || p === 'gemini' ? 'k' : undefined),
      fetch: fetch as never,
      thinkMs: 30,
    });
    const reply = await router.chat({ messages: [{ role: 'user', content: 'x' }], tier: 'smart', onText: () => {} });
    expect(reply.message.content).toBe('done');
    await router.chat({ messages: [{ role: 'user', content: 'x' }], tier: 'smart', onText: () => {} });
    expect(asked[2]).not.toBe(asked[0]);
  });
});

describe('a race between models for a background answer', () => {
  it('goes to the one that answers, not the one that only starts thinking', async () => {
    const enc = new TextEncoder();
    const line = (delta: object) => enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    let calls = 0;
    const fetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      const first = ++calls === 1;
      return new Response(
        new ReadableStream({
          start(c) {
            init.signal!.addEventListener('abort', () => { try { c.error(init.signal!.reason); } catch {} });
            // The first model is silent for a while; the backup thinks at once and never answers.
            if (first) setTimeout(() => { try { c.enqueue(line({ content: '{"ok":true}' })); c.close(); } catch {} }, 3_200);
            else c.enqueue(line({ reasoning: 'hmm' }));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const router = createRouter({ getKey: async (p) => (p === 'groq' || p === 'gemini' ? 'k' : undefined), fetch: fetch as never });
    const reply = await router.chat({ messages: [{ role: 'user', content: 'x' }], tier: 'smart', json: true, onText: () => {} });
    expect(reply.message.content).toBe('{"ok":true}');
  }, 15_000);
});
