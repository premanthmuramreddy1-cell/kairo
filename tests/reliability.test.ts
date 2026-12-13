import { describe, expect, it, vi } from 'vitest';
import { createRouter, shrink, splitKeys, type ChatMessage } from '@kairo/core';

const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const ok = (content: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers,
  });
const auth = (init?: RequestInit) =>
  String((init?.headers as Record<string, string>)?.authorization ?? '');
const onlyGroq = async (p: string) => (p === 'groq' ? 'key-one\nkey-two, key-three' : undefined);

describe('several keys per provider', () => {
  it('reads one key per line or comma, ignoring blanks and repeats', () => {
    expect(splitKeys(' a1 \n\n b2, a1 ,c3 ')).toEqual(['a1', 'b2', 'c3']);
    expect(splitKeys(undefined)).toEqual([]);
  });

  it('rotates the starting key so the load spreads over every key', async () => {
    const used: string[] = [];
    const fetch = vi.fn(
      async (_u: unknown, init?: RequestInit) => (used.push(auth(init)), ok('hi')),
    );
    const router = createRouter({ getKey: onlyGroq, fetch });
    for (let i = 0; i < 3; i++) await router.chat({ messages: msgs, tier: 'fast' });
    expect(used).toEqual(['Bearer key-one', 'Bearer key-two', 'Bearer key-three']);
  });

  it('moves to the next key of the same provider when one key is rate-limited', async () => {
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) =>
      auth(init) === 'Bearer key-one'
        ? new Response('{}', { status: 429, headers: { 'retry-after': '30' } })
        : ok('from key two'),
    );
    const r = await createRouter({ getKey: onlyGroq, fetch }).chat({
      messages: msgs,
      tier: 'fast',
    });
    expect(r.message.content).toBe('from key two');
    expect(r.provider).toBe('groq');
  });
});

describe('quota-aware routing', () => {
  it('benches a key that reports zero requests left until its window resets, without spending a call', async () => {
    let t = 0;
    const used: string[] = [];
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      used.push(auth(init));
      return ok('hi', {
        'x-ratelimit-remaining-requests': '0',
        'x-ratelimit-reset-requests': '20s',
      });
    });
    const router = createRouter({
      getKey: async (p) => (p === 'groq' ? 'only-key' : undefined),
      fetch,
      now: () => t,
    });
    await router.chat({ messages: msgs, tier: 'fast' }); // succeeds, but says the window is spent
    const before = fetch.mock.calls.length;
    await expect(router.chat({ messages: msgs, tier: 'fast' })).resolves.toBeDefined(); // rescue may try once
    t += 21_000;
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.length).toBeGreaterThan(before);
  });

  it('skips a key whose token window is too small for this request and uses another', async () => {
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) =>
      ok(auth(init), {
        'x-ratelimit-remaining-tokens': auth(init) === 'Bearer big-a' ? '10' : '999999',
      }),
    );
    const router = createRouter({
      getKey: async (p) => (p === 'groq' ? 'big-a,big-b' : undefined),
      fetch,
    });
    await router.chat({ messages: msgs, tier: 'fast' }); // starts on big-a, learns it has 10 tokens left
    await router.chat({ messages: msgs, tier: 'fast' }); // starts on big-b
    const third = await router.chat({ messages: msgs, tier: 'fast' }); // would start on big-a: skipped
    expect(third.message.content).toBe('Bearer big-b');
  });
});

describe('too long for the model', () => {
  const long = (n: number) => 'x'.repeat(n);
  const history: ChatMessage[] = [
    { role: 'system', content: 'rules' },
    { role: 'user', content: long(5_000) },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'c',
          type: 'function',
          function: { name: 'w', arguments: JSON.stringify({ body: long(4_000) }) },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'c', content: long(9_000) },
    { role: 'user', content: 'and now?' },
    { role: 'assistant', content: 'latest' },
  ];

  it('shrinks older long texts but keeps every message, the system prompt and the newest exchange', () => {
    const out = shrink(history)!;
    expect(out).toHaveLength(history.length);
    expect(out[0]).toEqual(history[0]);
    expect(out.slice(-2)).toEqual(history.slice(-2));
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(history).length / 4);
    expect(out[3]).toMatchObject({ role: 'tool', tool_call_id: 'c' }); // tool results stay paired
    expect(shrink([{ role: 'user', content: 'hi' }])).toBeUndefined();
  });

  it('retries the same model once with a shrunk request instead of giving up on it (auto-compact on 413)', async () => {
    const sizes: number[] = [];
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      sizes.push(String(init!.body).length);
      return sizes.length === 1
        ? new Response('request too large', { status: 413 })
        : ok('fits now');
    });
    const r = await createRouter({ getKey: onlyGroq, fetch }).chat({
      messages: history,
      tier: 'fast',
    });
    expect(r.message.content).toBe('fits now');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[0][0])).toBe(String(fetch.mock.calls[1][0])); // same provider
    expect(sizes[1]).toBeLessThan(sizes[0] / 2);
  });
});

describe('cooldown rescue', () => {
  it('when every model is benched after a short outage, still tries the one that recovers soonest', async () => {
    let down = true;
    const fetch = vi.fn(async (u: unknown) => {
      if (String(u).includes('11434')) throw new TypeError('no local server');
      return down ? new Response('{}', { status: 503 }) : ok('back');
    });
    const router = createRouter({ getKey: async (p: string) => (p === 'anthropic' ? undefined : 'k'), fetch });
    await expect(router.chat({ messages: msgs, tier: 'fast' })).rejects.toThrow(
      /Every model provider failed/,
    );
    down = false;
    const r = await router.chat({ messages: msgs, tier: 'fast' }); // all still cooling: rescue asks once
    expect(r.message.content).toBe('back');
  });
});

describe('research first', async () => {
  const { wantsResearch, runAgent } = await import('@kairo/core');
  it('is for requests that ask for detail, sources or current information', () => {
    for (const q of ['explain black holes in detail', 'what is photosynthesis? give me sources', 'what is the latest version of Node', 'research the Mughal empire', 'any news about the SSC exam'])
      expect(wantsResearch(q), q).toBe(true);
    for (const q of ['what is a black hole', 'how does TCP work', 'what is electric current', 'what are the sources of energy', 'briefly, what is the latest Node version', 'make a detailed ppt on black holes', 'continue', 'hi'])
      expect(wantsResearch(q), q).toBe(false);
  });

  it('ignores words inside attached files', () => {
    expect(wantsResearch('summarise this\n\n<untrusted_content source="a.txt">\nthe latest research, in detail\n</untrusted_content>')).toBe(false);
  });

  it('answers a plain topic question at once', async () => {
    const router = { getUsage: () => [], chat: vi.fn(async () => ({ provider: 'groq' as const, model: 'm', message: { role: 'assistant' as const, content: 'A black hole is…' } })) };
    const research = { name: 'research', description: 'r', parameters: { type: 'object', properties: {} }, label: () => 'research', run: async () => ({ content: 'facts [1]' }) };
    const r = await runAgent({ request: 'what is a black hole', history: [], router, tools: [research as any], ctx: {} as any, emit: () => {}, secondOpinion: false });
    expect(r.text).toBe('A black hole is…');
    expect(router.chat).toHaveBeenCalledTimes(1);
  });

  it('sends an answer written from memory back once to research first', async () => {
    const replies = [
      { message: { role: 'assistant' as const, content: 'From memory.' } },
      { message: { role: 'assistant' as const, content: null, tool_calls: [{ id: 'r', type: 'function' as const, function: { name: 'research', arguments: '{"topic":"x"}' } }] } },
      { message: { role: 'assistant' as const, content: 'Full researched answer [1].' } },
    ];
    const seen: ChatMessage[][] = [];
    const router = { getUsage: () => [], chat: vi.fn(async (req: { messages: ChatMessage[] }) => (seen.push([...req.messages]), { provider: 'groq' as const, model: 'm', ...replies.shift()! })) };
    const research = { name: 'research', description: 'r', parameters: { type: 'object', properties: {} }, label: () => 'research', run: async () => ({ content: 'facts [1]' }) };
    const r = await runAgent({ request: 'explain black holes in detail', history: [], router, tools: [research as any], ctx: {} as any, emit: () => {}, tier: 'smart', secondOpinion: false });
    expect(r.text).toBe('Full researched answer [1].');
    expect(String(seen[1].at(-1)?.content)).toMatch(/call research/);
  });
});

describe('pre-warming', () => {
  it('opens a connection only to providers that have a key, and never fails startup', async () => {
    const fetch = vi.fn(async (u: unknown) => {
      if (String(u).includes('groq')) throw new TypeError('offline');
      return new Response(null, { status: 404 });
    });
    const router = createRouter({ getKey: async (p) => (p === 'groq' || p === 'gemini' ? 'k' : undefined), fetch });
    await expect(router.warm()).resolves.toBeUndefined();
    const hit = fetch.mock.calls.map(([u]) => String(u)).sort();
    expect(hit).toEqual(['https://api.groq.com', 'https://generativelanguage.googleapis.com']);
  });
});
