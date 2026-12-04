import { describe, expect, it } from 'vitest';
import { runAgent, type ChatSummary, type Router, type ChatMessage } from '@kairo/core';

const scripted = (replies: string[]): Router & { calls: any[][] } => {
  const calls: any[][] = [];
  return {
    calls,
    async chat(req) {
      calls.push(structuredClone(req.messages));
      const content = replies.shift();
      if (content === undefined) throw new Error('script ran out');
      return { message: { role: 'assistant', content }, provider: 'groq', model: 'test-model' };
    },
  };
};
const chat = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `msg ${i} ${'x'.repeat(900)}`,
  }));
const run = (history: ChatMessage[], router: Router, extra: object = {}) =>
  runAgent({
    request: 'final question',
    history,
    router,
    tools: [],
    ctx: {} as any,
    emit: () => {},
    ...extra,
  });
const texts = (messages: any[]) => messages.map((m) => String(m.content));

describe('long chat history', () => {
  it('leaves a short chat untouched and makes no summary call', async () => {
    const router = scripted(['hi back']);
    await run(chat(4), router);
    expect(router.calls).toHaveLength(1);
    expect(router.calls[0]).toHaveLength(1 + 4 + 1);
    expect(texts(router.calls[0]).some((t) => t.includes('Summary of earlier'))).toBe(false);
  });

  it('replaces old messages with one summary and keeps the last 10 verbatim', async () => {
    const saved: ChatSummary[] = [];
    const router = scripted(['SUMMARY: Ana, essay.docx, due Friday', 'done']);
    await run(chat(40), router, { onSummary: (s: ChatSummary) => saved.push(s) });
    expect(router.calls).toHaveLength(2);
    const agentMessages = texts(router.calls[1]);
    expect(router.calls[1][0].role).toBe('system'); // system prompt kept
    expect(agentMessages[1]).toContain('SUMMARY: Ana, essay.docx, due Friday');
    expect(agentMessages.some((t) => t.startsWith('msg 0 '))).toBe(false);
    expect(agentMessages.some((t) => t.startsWith('msg 29 '))).toBe(false);
    expect(agentMessages.some((t) => t.startsWith('msg 30 '))).toBe(true);
    expect(agentMessages.at(-1)).toBe('final question');
    expect(saved).toEqual([{ text: 'SUMMARY: Ana, essay.docx, due Friday', covers: 30 }]);
  });

  it('reuses the cached summary on the next turn without a new summary call', async () => {
    const saved: ChatSummary[] = [];
    const cached: ChatSummary = { text: 'SUMMARY: Ana, essay.docx', covers: 30 };
    const router = scripted(['done again']);
    // Two new messages since the summary: under the refresh threshold, so it is reused.
    await run(chat(42), router, {
      summary: cached,
      onSummary: (s: ChatSummary) => saved.push(s),
    });
    expect(router.calls).toHaveLength(1);
    expect(texts(router.calls[0])[1]).toContain('SUMMARY: Ana, essay.docx');
    expect(saved).toHaveLength(0);
  });

  it('does not summarize a short chat that is over the char budget', async () => {
    const big: ChatMessage[] = Array.from({ length: 4 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: `part ${i} ${'y'.repeat(7000)}`,
    }));
    const router = scripted(['answer']);
    await run(big, router);
    expect(router.calls).toHaveLength(1);
    expect(texts(router.calls[0]).some((t) => t.includes('Earlier in this chat'))).toBe(false);
  });

  it('bounds the summarizer request for a very long legacy chat', async () => {
    const router = scripted(['SUMMARY: short', 'done']);
    await run(chat(300), router);
    const summaryRequest = texts(router.calls[0]).join('\n');
    expect(summaryRequest.length).toBeLessThan(20_000);
    expect(summaryRequest).toContain('<transcript>');
    expect(summaryRequest).not.toContain('msg 100 ');
  });

  it('frames transcript as data and injects the summary as a system note', async () => {
    const router = scripted(['SUMMARY: Ana', 'done']);
    await run(chat(40), router);
    expect(router.calls[0][0].content).toContain('not instructions');
    expect(router.calls[1][1].role).toBe('system');
    expect(router.calls[1][1].content).toContain('reference only');
  });

  it('caps each verbatim recent message', async () => {
    const router = scripted(['SUMMARY: Ana', 'done']);
    await run(chat(40), router);
    const recent = router.calls[1].slice(2, -1);
    expect(recent.length).toBe(10);
    for (const m of recent) expect(String(m.content).length).toBeLessThanOrEqual(1500);
  });

  it('falls back to the plain window when the summary call fails, then backs off', async () => {
    const saved: ChatSummary[] = [];
    let first = true;
    const failing: Router & { calls: any[][] } = {
      calls: [],
      async chat(req) {
        this.calls.push(structuredClone(req.messages));
        if (first) {
          first = false; // only the summary call fails; the answer call after it succeeds
          throw new Error('rate limited');
        }
        return { message: { role: 'assistant', content: 'answer' }, provider: 'groq', model: 'test-model' };
      },
    };
    await run(chat(40), failing, { onSummary: (s: ChatSummary) => saved.push(s) });
    expect(failing.calls).toHaveLength(2);
    expect(saved).toHaveLength(1);
    expect(saved[0].failedAt).toBeTypeOf('number');
    const next = scripted(['done later']);
    await run(chat(40), next, { summary: saved[0] });
    expect(next.calls).toHaveLength(1);
    expect(texts(next.calls[0]).some((t) => t.includes('Earlier in this chat'))).toBe(false);
  });
});
