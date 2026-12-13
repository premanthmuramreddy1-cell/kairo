import { describe, expect, it, vi } from 'vitest';
import { createRouter, readStream, runAgent, throttle, type ChatMessage } from '@kairo/core';

const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const enc = new TextEncoder();
// An SSE body that delivers the given raw pieces one network chunk at a time.
const body = (pieces: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(enc.encode(p));
      c.close();
    },
  });
const sse = (...events: object[]) =>
  events.map((e) => `data: ${JSON.stringify(e)}\n\n`).concat('data: [DONE]\n\n');
const text = (t: string) => ({ choices: [{ delta: { content: t } }] });
const streamed = (pieces: string[]) =>
  new Response(body(pieces), { status: 200, headers: { 'content-type': 'text/event-stream' } });

describe('reading a streamed answer', () => {
  it('builds the answer piece by piece and reports the text so far each time', async () => {
    const seen: string[] = [];
    const r = await readStream(
      body(
        sse(text('Hel'), text('lo'), {
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { total_tokens: 9 },
        }),
      ),
      () => {},
      (t) => seen.push(t),
    );
    expect(r.message.content).toBe('Hello');
    expect(seen).toEqual(['Hel', 'Hello']);
    expect(r).toMatchObject({ finish: 'stop', tokens: 9 });
  });

  it('copes with an event split across network chunks, and multibyte characters split mid-byte', async () => {
    const raw = sse(text('héllo ✓')).join('');
    const bytes = enc.encode(raw);
    const cut = raw.indexOf('é') + 1; // inside the two-byte é
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, cut));
        c.enqueue(bytes.slice(cut));
        c.close();
      },
    });
    const chunks = vi.fn();
    const r = await readStream(stream, chunks, () => {});
    expect(r.message.content).toBe('héllo ✓');
    expect(chunks).toHaveBeenCalledTimes(2);
  });

  it('joins tool calls whose name and arguments arrive in pieces', async () => {
    const r = await readStream(
      body(
        sse(
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'a', function: { name: 'web_', arguments: '{"q":' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { name: 'search', arguments: '"cats"}' } }],
                },
              },
            ],
          },
        ),
      ),
      () => {},
      () => {},
    );
    expect(r.message.tool_calls).toEqual([
      { id: 'a', type: 'function', function: { name: 'web_search', arguments: '{"q":"cats"}' } },
    ]);
    expect(r.message.content).toBeNull();
  });

  it('keeps two whole tool calls apart when the provider sends no index (Gemini)', async () => {
    const call = (id: string, q: string) => ({
      choices: [
        {
          delta: {
            tool_calls: [
              { id, type: 'function', function: { name: 'web_search', arguments: `{"q":"${q}"}` } },
            ],
          },
        },
      ],
    });
    const r = await readStream(
      body(sse(call('x', 'a'), call('y', 'b'))),
      () => {},
      () => {},
    );
    expect(r.message.tool_calls?.map((c) => [c.id, c.function.arguments])).toEqual([
      ['x', '{"q":"a"}'],
      ['y', '{"q":"b"}'],
    ]);
  });

  it('fails on an error the provider sends inside the stream', async () => {
    await expect(
      readStream(
        body(sse(text('par'), { error: { message: 'overloaded' } })),
        () => {},
        () => {},
      ),
    ).rejects.toThrow('overloaded');
  });
});

describe('router streaming', () => {
  it('asks for a stream and passes the text along as it arrives', async () => {
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init!.body)).stream).toBe(true);
      return streamed(sse(text('Hi '), text('there')));
    });
    const seen: string[] = [];
    const r = await createRouter({ getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'), fetch }).chat({
      messages: msgs,
      tier: 'fast',
      onText: (t) => seen.push(t),
    });
    expect(r.message.content).toBe('Hi there');
    expect(seen).toEqual(['Hi ', 'Hi there']);
  });

  it('does not ask for a stream when nobody listens, and reads a plain JSON answer either way', async () => {
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init!.body)).stream).toBeUndefined();
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'plain' } }] });
    });
    const r = await createRouter({ getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'), fetch }).chat({
      messages: msgs,
      tier: 'fast',
    });
    expect(r.message.content).toBe('plain');
    const json = vi.fn(async () =>
      Response.json({ choices: [{ message: { role: 'assistant', content: 'ignored stream' } }] }),
    );
    const r2 = await createRouter({ getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'), fetch: json }).chat({
      messages: msgs,
      tier: 'fast',
      onText: () => {},
    });
    expect(r2.message.content).toBe('ignored stream');
  });

  it('clears the half answer of a model that broke mid-stream before the next model starts', async () => {
    let n = 0;
    const fetch = vi.fn(async () =>
      n++ === 0
        ? streamed(sse(text('half'), { error: { message: 'boom' } }))
        : streamed(sse(text('whole'))),
    );
    const seen: string[] = [];
    const r = await createRouter({ getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'), fetch }).chat({
      messages: msgs,
      tier: 'fast',
      onText: (t) => seen.push(t),
    });
    expect(r.message.content).toBe('whole');
    expect(seen).toEqual(['half', '', 'whole']);
  });

  it('keeps a long answer that keeps flowing, but drops a stream that goes silent', async () => {
    const slow = (gapMs: number, parts: number) =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(c) {
            for (let i = 0; i < parts; i++) {
              await new Promise((r) => setTimeout(r, gapMs));
              c.enqueue(enc.encode(sse(text(`${i}`))[0]));
            }
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    // 6 chunks 30ms apart = 180ms in all, well past the 100ms limit, yet never 100ms of silence.
    const flowing = await createRouter({
      getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'),
      fetch: vi.fn(async () => slow(30, 6)),
      timeoutMs: 100,
    }).chat({ messages: msgs, tier: 'fast', onText: () => {} });
    expect(flowing.message.content).toBe('012345');

    let n = 0;
    const silentFirst = vi.fn(async (_u: unknown, init?: RequestInit) => {
      if (n++) return streamed(sse(text('next model')));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(sse(text('a'))[0]));
            init!.signal!.addEventListener('abort', () => c.error(init!.signal!.reason));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    });
    const r = await createRouter({
      getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'),
      fetch: silentFirst,
      timeoutMs: 50,
    }).chat({ messages: msgs, tier: 'fast', onText: () => {} });
    expect(r.message.content).toBe('next model');
  });
});

describe('draft throttle', () => {
  it('sends the first text at once, batches the rest, and flush sends the latest', () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const t = throttle((s) => sent.push(s), 40);
      t.push('a');
      t.push('ab');
      t.push('abc');
      expect(sent).toEqual(['a']);
      vi.advanceTimersByTime(40);
      expect(sent).toEqual(['a', 'abc']);
      t.push('abcd');
      t.flush();
      expect(sent).toEqual(['a', 'abc', 'abcd']);
      expect(t.sent()).toBe(true);
      t.push(''); // a clear always goes out at once
      expect(sent.at(-1)).toBe('');
      expect(t.sent()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('agent drafts', () => {
  it('streams the answer as drafts, and clears text that came with a tool call', async () => {
    let step = 0;
    const router = {
      getUsage: () => [],
      chat: vi.fn(async (req: { onText?: (t: string) => void }) => {
        if (step++ === 0) {
          req.onText?.('Let me check');
          return {
            provider: 'groq' as const,
            model: 'm',
            message: {
              role: 'assistant' as const,
              content: 'Let me check',
              tool_calls: [
                { id: 'c', type: 'function' as const, function: { name: 'echo', arguments: '{}' } },
              ],
            },
          };
        }
        req.onText?.('The answer');
        return {
          provider: 'groq' as const,
          model: 'm',
          message: { role: 'assistant' as const, content: 'The answer' },
        };
      }),
    };
    const events: { type: string; text?: string }[] = [];
    const echo = {
      name: 'echo',
      description: 'e',
      parameters: { type: 'object', properties: {} },
      label: () => 'echo',
      run: async () => ({ content: 'ok' }),
    };
    const r = await runAgent({
      request: 'hi',
      history: [],
      router,
      tools: [echo as any],
      ctx: {} as any,
      emit: (e) => events.push(e as any),
      tier: 'fast',
    });
    expect(r.text).toBe('The answer');
    const drafts = events.filter((e) => e.type === 'draft').map((e) => e.text);
    expect(drafts).toEqual(['Let me check', '', 'The answer']);
    expect(events.at(-1)).toMatchObject({ type: 'final', text: 'The answer' });
  });
});
