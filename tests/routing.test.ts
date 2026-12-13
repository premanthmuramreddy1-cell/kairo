import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRouter, pickTier, runAgent, type ChatMessage, type Router } from '@kairo/core';

const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const keys = async (p: string) =>
  p === 'groq' || p === 'gemini' || p === 'nvidia' ? 'k' : undefined;
const nameOf = (url: unknown) =>
  String(url).includes('groq')
    ? 'groq'
    : String(url).includes('nvidia')
      ? 'nvidia'
      : String(url).includes('google')
        ? 'gemini'
        : 'local';

// A streamed reply whose chunks arrive on a schedule; aborting the request breaks the stream.
function sse(signal: AbortSignal, plan: [atMs: number, chunk: string][]) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const timers = plan.map(([at, chunk], i) =>
        setTimeout(() => {
          c.enqueue(new TextEncoder().encode(chunk));
          if (i === plan.length - 1) c.close();
        }, at),
      );
      signal.addEventListener('abort', () => {
        timers.forEach(clearTimeout);
        c.error(signal.reason);
      });
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}
const delta = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
const hang = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason)),
  );

type Behaviour = (signal: AbortSignal) => Response | Promise<Response>;
function fake(by: Record<string, Behaviour>) {
  const aborted: string[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const who = nameOf(url);
    if (who === 'local') return new Response('', { status: 404 });
    init!.signal!.addEventListener('abort', () => aborted.push(who));
    return by[who](init!.signal!);
  });
  const asked = () => fetch.mock.calls.map(([u]) => nameOf(u)).filter((w) => w !== 'local');
  return { fetch, aborted, asked };
}

describe('racing a slow model', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const ask = async (router: Router, onText = vi.fn(), signal?: AbortSignal) => {
    const done = router.chat({ messages: msgs, tier: 'fast', onText, signal });
    done.catch(() => {});
    await vi.advanceTimersByTimeAsync(10_000);
    return done;
  };

  it('asks a second provider when the first has not started, and asks the slow one last next time', async () => {
    const f = fake({
      groq: hang,
      gemini: (s) => sse(s, [[100, delta('from gemini')]]),
      nvidia: hang,
    });
    const router = createRouter({ getKey: keys, fetch: f.fetch });
    expect((await ask(router)).provider).toBe('gemini');
    expect(f.aborted).toEqual(['groq']);
    f.fetch.mockClear();
    expect((await ask(router)).provider).toBe('gemini');
    expect(f.asked()).toEqual(['gemini']);
  });

  it('does not race a model that has started answering, however long it takes to finish', async () => {
    const f = fake({
      groq: (s) =>
        sse(s, [
          [100, delta('a')],
          [8_000, delta('b')],
        ]),
      gemini: hang,
      nvidia: hang,
    });
    const r = await ask(createRouter({ getKey: keys, fetch: f.fetch }));
    expect(r.message.content).toBe('ab');
    expect(f.asked()).toEqual(['groq']);
  });

  it('does not count keep-alive comments as an answer', async () => {
    const f = fake({
      groq: (s) =>
        sse(s, [
          [100, ': processing\n\n'],
          [9_000, delta('late')],
        ]),
      gemini: (s) => sse(s, [[100, delta('quick')]]),
      nvidia: hang,
    });
    expect((await ask(createRouter({ getKey: keys, fetch: f.fetch }))).message.content).toBe(
      'quick',
    );
  });

  it('shows only the winner’s words', async () => {
    const onText = vi.fn();
    const f = fake({
      groq: (s) => sse(s, [[3_000, delta('slow')]]),
      gemini: (s) => sse(s, [[100, delta('quick')]]),
      nvidia: hang,
    });
    await ask(createRouter({ getKey: keys, fetch: f.fetch }), onText);
    expect(onText.mock.calls.map(([t]) => t)).toEqual(['quick']);
  });

  it('keeps the first model when the backup fails', async () => {
    const f = fake({
      groq: (s) => sse(s, [[3_000, delta('slow but fine')]]),
      gemini: () => new Response('{}', { status: 503 }),
      nvidia: hang,
    });
    expect((await ask(createRouter({ getKey: keys, fetch: f.fetch }))).provider).toBe('groq');
    expect(f.asked()).toEqual(['groq', 'gemini']);
  });

  it('moves on to a third model when both racers fail', async () => {
    const f = fake({
      groq: () =>
        new Promise<Response>((r) => setTimeout(r, 3_000, new Response('{}', { status: 500 }))),
      gemini: () => new Response('{}', { status: 503 }),
      nvidia: (s) => sse(s, [[100, delta('third')]]),
    });
    expect((await ask(createRouter({ getKey: keys, fetch: f.fetch }))).provider).toBe('nvidia');
  });

  it('never races background calls, which nobody is watching', async () => {
    const reply = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    const f = fake({
      groq: () => new Promise((r) => setTimeout(r, 9_000, reply())),
      gemini: hang,
      nvidia: hang,
    });
    const done = createRouter({ getKey: keys, fetch: f.fetch }).chat({
      messages: msgs,
      tier: 'fast',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await done).provider).toBe('groq');
    expect(f.asked()).toEqual(['groq']);
  });

  it('cancels both racers when the user presses Stop', async () => {
    const f = fake({ groq: hang, gemini: hang, nvidia: hang });
    const stop = new AbortController();
    const done = createRouter({ getKey: keys, fetch: f.fetch }).chat({
      messages: msgs,
      tier: 'fast',
      onText: vi.fn(),
      signal: stop.signal,
    });
    const failed = expect(done).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(2_000);
    stop.abort(new Error('Stopped'));
    await failed;
    expect(f.aborted.sort()).toEqual(['gemini', 'groq']);
  });
});

describe('the deep tier', () => {
  it('takes code, debugging and proofs, and leaves documents and questions on smart', () => {
    for (const q of [
      'Build a snake game',
      'debug my login page',
      'prove that root 2 is irrational',
      'fix this bug in my code',
    ])
      expect(pickTier(q), q).toBe('deep');
    for (const q of [
      'what is photosynthesis?',
      'Make a 6-slide PPT on photosynthesis',
      'make notes for my test',
      'Fill a form',
    ])
      expect(pickTier(q), q).toBe('smart');
  });

  it('moves a task to the deep tier once the model starts writing code', async () => {
    const tiers: string[] = [];
    const replies = [
      {
        content: null,
        tool_calls: [
          {
            id: '1',
            type: 'function' as const,
            function: { name: 'write_project', arguments: '{}' },
          },
        ],
      },
      { content: 'Done.' },
    ];
    const router: Router = {
      getUsage: () => [],
      warm: async () => {},
      chat: async (req) => (
        tiers.push(req.tier),
        { message: { role: 'assistant', ...replies.shift()! }, provider: 'groq', model: 'm' }
      ),
    };
    const tool = {
      name: 'write_project',
      description: 'w',
      parameters: { type: 'object', properties: {} },
      label: () => 'w',
      run: async () => ({ content: 'ok' }),
    };
    await runAgent({
      request: 'put my notes into a folder',
      history: [],
      router,
      tools: [tool as any],
      ctx: {} as any,
      emit: () => {},
      secondOpinion: false,
    });
    expect(tiers).toEqual(['smart', 'deep']);
  });
});
