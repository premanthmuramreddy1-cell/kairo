import { describe, expect, it, vi } from 'vitest';
import { createRouter, type ChatMessage } from '@kairo/core';

const reply = (content: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers,
  });
const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const allKeys = async () => 'k';

describe('router', () => {
  it('sends chat to the quickest model and reports it', async () => {
    const fetch = vi.fn(async () => reply('hello'));
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-20b' });
    expect(r.message.content).toBe('hello');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends hard tasks to the strongest model, and falls back silently when its key is revoked (401)', async () => {
    const ok = await createRouter({ getKey: allKeys, fetch: vi.fn(async () => reply('x')) }).chat({ messages: msgs, tier: 'smart' });
    expect(ok).toMatchObject({ provider: 'nvidia', model: 'nvidia/nemotron-3-ultra-550b-a55b' });
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('nvidia.com') ? new Response('{}', { status: 401 }) : reply('from groq'),
    );
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'smart' });
    expect(r).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-120b' });
  });

  it('benches only the busy model, not the rest of its provider', async () => {
    // Gemini Flash is overloaded but Flash-Lite is fine: a hard task's failure must not block chat on Gemini.
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      JSON.parse(String(init!.body)).model === 'gemini-flash-latest' ? new Response('{}', { status: 503 }) : reply('ok'),
    );
    const getKey = async (p: string) => (p === 'gemini' ? 'k' : undefined);
    const router = createRouter({ getKey, fetch });
    await expect(router.chat({ messages: msgs, tier: 'smart' })).rejects.toThrow('gemini (gemini-flash-latest) answered 503');
    expect((await router.chat({ messages: msgs, tier: 'fast' })).model).toBe('gemini-flash-lite-latest');
  });

  it('gives up on a provider that never answers and moves on', async () => {
    // Groq hangs until aborted; the router must not wait for it forever.
    const fetch = vi.fn((url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('groq')
        ? new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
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
    await expect(createRouter({ getKey, fetch }).chat({ messages: msgs, tier: 'fast' })).rejects.toThrow(
      /network down.*empty reply/,
    );
  });

  it('says plainly when there are no keys at all', async () => {
    await expect(
      createRouter({ getKey: async () => undefined, fetch: vi.fn() }).chat({ messages: msgs, tier: 'fast' }),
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
