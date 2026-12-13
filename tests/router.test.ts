import { describe, expect, it, vi } from 'vitest';
import { backoffMs, compactContext, createRouter, type ChatMessage } from '@kairo/core';

const reply = (content: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers,
  });
const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const allKeys = async (p: string) => (p === 'anthropic' ? undefined : 'k'); // Claude has its own tests (claude.test.ts)

describe('router', () => {
  it('sends chat to the quickest model and reports it', async () => {
    const fetch = vi.fn(async () => reply('hello'));
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-20b' });
    expect(r.message.content).toBe('hello');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends hard tasks to a strong, fast model first, and falls back silently when its key is revoked (401)', async () => {
    const ok = await createRouter({ getKey: allKeys, fetch: vi.fn(async () => reply('x')) }).chat({
      messages: msgs,
      tier: 'smart',
    });
    expect(ok).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-120b' });
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('groq.com') ? new Response('{}', { status: 401 }) : reply('from gemini'),
    );
    const r = await createRouter({ getKey: allKeys, fetch }).chat({
      messages: msgs,
      tier: 'smart',
    });
    expect(r).toMatchObject({ provider: 'gemini', model: 'gemini-flash-latest' });
  });

  it('benches only the busy model, not the rest of its provider', async () => {
    // Gemini Flash is overloaded but Flash-Lite is fine: a hard task's failure must not block chat on Gemini.
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      JSON.parse(String(init!.body)).model === 'gemini-flash-latest'
        ? new Response('{}', { status: 503 })
        : reply('ok'),
    );
    const getKey = async (p: string) => (p === 'gemini' ? 'k' : undefined);
    const router = createRouter({ getKey, fetch });
    // The hard task falls back to Flash-Lite instead of failing, and Flash stays benched for chat too.
    expect((await router.chat({ messages: msgs, tier: 'smart' })).model).toBe(
      'gemini-flash-lite-latest',
    );
    expect((await router.chat({ messages: msgs, tier: 'fast' })).model).toBe(
      'gemini-flash-lite-latest',
    );
    expect(
      fetch.mock.calls.filter(
        ([, i]) => JSON.parse(String(i!.body)).model === 'gemini-flash-latest',
      ),
    ).toHaveLength(1);
  });

  it('gives up on a provider that never answers and moves on', async () => {
    // Groq hangs until aborted; the router must not wait for it forever.
    const fetch = vi.fn((url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('groq')
        ? new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
          )
        : Promise.resolve(reply('from gemini')),
    );
    let t = 0;
    const router = createRouter({ getKey: allKeys, fetch, timeoutMs: 20, now: () => t });
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('gemini');
    // A hang is benched longer than an ordinary failure, so the next message doesn't wait again.
    t = 61_000;
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('groq'))).toHaveLength(1);
    t = 301_000;
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('groq'))).toHaveLength(2);
  });

  it('cools a rate-limited provider down and skips it on the next call', async () => {
    let t = 0;
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('groq') ? new Response('{}', { status: 429 }) : reply('ok'),
    );
    const router = createRouter({ getKey: allKeys, fetch, now: () => t });
    await router.chat({ messages: msgs, tier: 'fast' });
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('groq'))).toHaveLength(1);
    t = 61_000; // cooldown over: Groq gets tried again
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('groq'))).toHaveLength(2);
  });

  it('skips providers without a key and treats empty replies and network errors as failures', async () => {
    const getKey = async (p: string) => (p === 'gemini' ? undefined : 'k');
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('groq')) throw new TypeError('network down');
      return new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }));
    });
    await expect(
      createRouter({ getKey, fetch }).chat({ messages: msgs, tier: 'fast' }),
    ).rejects.toThrow(/network down.*empty reply/);
  });

  it('says plainly when there are no keys at all', async () => {
    await expect(
      createRouter({ getKey: async () => undefined, fetch: vi.fn() }).chat({
        messages: msgs,
        tier: 'fast',
      }),
    ).rejects.toThrow('Add a free Gemini, Groq, OpenRouter or NVIDIA key');
  });

  it('reaches NVIDIA last, with its own endpoint and model', async () => {
    const getKey = async (p: string) => (p === 'nvidia' ? 'nvapi-test' : undefined);
    const fetch = vi.fn(async () => reply('from nvidia'));
    const r = await createRouter({ getKey, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r).toMatchObject({ provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer nvapi-test');
  });

  it('passes through the Limits Meter header when present', async () => {
    const fetch = vi.fn(async () => reply('x', { 'x-ratelimit-remaining-requests': '42' }));
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r.remaining).toBe(42);
  });
});

describe('heavy tasks under rate limits', () => {
  const busy = (headers: Record<string, string>) =>
    new Response('{"error":"rate limited"}', { status: 429, headers });
  const isGroq = (u: unknown) => String(u).includes('groq');

  it('reads how long a provider wants us to back off', () => {
    expect(backoffMs(new Headers({ 'retry-after': '12' }))).toBe(12_000);
    expect(backoffMs(new Headers({ 'x-ratelimit-reset-tokens': '7.66s' }))).toBe(7660);
    expect(
      backoffMs(
        new Headers({
          'x-ratelimit-reset-requests': '2m59.5s',
          'x-ratelimit-reset-tokens': '120ms',
        }),
      ),
    ).toBe(179_500);
    expect(backoffMs(new Headers())).toBeUndefined();
  });

  it('benches a rate-limited model only as long as it asks, not a flat minute', async () => {
    let t = 0;
    let groqBusy = true;
    const fetch = vi.fn(async (u: string | URL | Request) =>
      isGroq(u) && groqBusy ? busy({ 'retry-after': '6' }) : reply('ok'),
    );
    const router = createRouter({ getKey: allKeys, fetch, now: () => t });
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('gemini');
    groqBusy = false;
    t = 7_000;
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('groq');
  });

  it('skips a model that cannot take a long request without benching it', async () => {
    const fetch = vi.fn(async (u: string | URL | Request, init?: RequestInit) =>
      isGroq(u) && String(init!.body).includes('x'.repeat(200))
        ? new Response('request_too_large', { status: 413 })
        : reply('ok'),
    );
    const router = createRouter({ getKey: allKeys, fetch });
    const long: ChatMessage[] = [{ role: 'user', content: 'x'.repeat(200) }];
    expect((await router.chat({ messages: long, tier: 'fast' })).provider).toBe('gemini');
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('groq');
  });

  it('waits for the first model to free up instead of failing the task', async () => {
    let t = 0;
    let calls = 0;
    const fetch = vi.fn(async () => (++calls <= 2 ? busy({ 'retry-after': '10' }) : reply('done')));
    const onWait = vi.fn();
    const sleep = vi.fn(async (ms: number) => void (t += ms));
    const groqOnly = async (p: string) => (p === 'groq' ? 'k' : undefined);
    const router = createRouter({ getKey: groqOnly, fetch, now: () => t, sleep });
    const r = await router.chat({ messages: msgs, tier: 'fast', onWait });
    expect(r.message.content).toBe('done');
    expect(onWait).toHaveBeenCalledWith(10_000);
    // 20b busy, 120b busy, then 20b again after the wait; the 4th request is the local Ollama probe, nothing else.
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(fetch.mock.calls.filter(([u]) => isGroq(u))).toHaveLength(3);
  });

  it('still fails with a clear message when the wait would be too long', async () => {
    const sleep = vi.fn(async () => {});
    const router = createRouter({
      getKey: async (p) => (p === 'groq' ? 'k' : undefined),
      fetch: vi.fn(async () => busy({ 'retry-after': '600' })),
      sleep,
    });
    await expect(router.chat({ messages: msgs, tier: 'fast' })).rejects.toThrow('answered 429');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('trims old tool results and file contents but keeps recent ones whole', () => {
    const big = 'a'.repeat(5000);
    const messages: ChatMessage[] = [
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'build an app' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: '1',
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({ path: 'app.js', content: big }),
            },
          },
        ],
      },
      { role: 'tool', tool_call_id: '1', content: big },
      ...Array.from({ length: 6 }, (_, i): ChatMessage => ({
        role: 'tool',
        tool_call_id: `r${i}`,
        content: big,
      })),
    ];
    const before = JSON.stringify(messages).length;
    compactContext(messages);
    const args = JSON.parse(messages[2].tool_calls![0].function.arguments);
    expect(args.path).toBe('app.js');
    expect(args.content).toContain('characters trimmed');
    expect(messages[3].content!.length).toBeLessThan(800);
    expect(messages.slice(-6).every((m) => m.content === big)).toBe(true);
    expect(messages[0].content).toBe('rules');
    expect(JSON.stringify(messages).length).toBeLessThan(before * 0.85);
  });
});

describe('router: thinking and answer length', () => {
  const bodies = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.map(([u, init]) => ({ url: String(u), ...JSON.parse(String((init as RequestInit).body)) }));

  it('asks Groq gpt-oss to think harder on hard tasks, and always sends a length cap', async () => {
    const fetch = vi.fn(async () => reply('ok'));
    const groqOnly = async (p: string) => (p === 'groq' ? 'k' : undefined);
    const router = createRouter({ getKey: groqOnly, fetch });
    await router.chat({ messages: msgs, tier: 'fast' });
    await router.chat({ messages: msgs, tier: 'smart' });
    const [fast, smart] = bodies(fetch).filter((b) => b.url.includes('groq'));
    expect(fast).toMatchObject({ model: 'openai/gpt-oss-20b', reasoning_effort: 'low', max_tokens: 4096 });
    expect(smart).toMatchObject({ model: 'openai/gpt-oss-120b', reasoning_effort: 'medium' });
    // Groq's free plan counts the reply allowance against 8,000 tokens a minute, so the cap stays inside it.
    expect(smart.max_tokens).toBeGreaterThan(7_000);
    expect(smart.max_tokens).toBeLessThan(8_000);
  });

  it('sends no reasoning field to providers that do not document one', async () => {
    const fetch = vi.fn(async () => reply('ok'));
    const nvidiaOnly = async (p: string) => (p === 'nvidia' ? 'k' : undefined);
    await createRouter({ getKey: nvidiaOnly, fetch }).chat({ messages: msgs, tier: 'smart' });
    const [nvidia] = bodies(fetch);
    expect(nvidia.url).toContain('nvidia.com');
    expect(nvidia).not.toHaveProperty('reasoning_effort');
    expect(nvidia).not.toHaveProperty('reasoning');
    expect(nvidia.max_tokens).toBe(8192);
  });

  it('flags an answer cut off by the length cap', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'part' } }] }),
        ),
    );
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r).toMatchObject({ truncated: true });
    expect(r.message.content).toBe('part');
  });

  it('moves on from a model that spent its whole reply thinking, without benching it', async () => {
    let first = true;
    const fetch = vi.fn(async (u: string | URL | Request) => {
      if (String(u).includes('groq') && first) {
        first = false;
        return new Response(
          JSON.stringify({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '', reasoning: 'hmm…' } }] }),
        );
      }
      return reply('answer');
    });
    const router = createRouter({ getKey: allKeys, fetch });
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('gemini');
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('groq'); // not cooling down
  });
});
