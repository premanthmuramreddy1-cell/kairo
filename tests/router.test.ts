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
  it('uses the first provider when it works and reports the model', async () => {
    const fetch = vi.fn(async () => reply('hello'));
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r.provider).toBe('gemini');
    expect(r.message.content).toBe('hello');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to Groq silently when the Gemini key is revoked (401)', async () => {
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('googleapis') ? new Response('{}', { status: 401 }) : reply('from groq'),
    );
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'smart' });
    expect(r.provider).toBe('groq');
    expect(r.model).toBe('openai/gpt-oss-120b');
  });

  it('gives up on a provider that never answers and moves on', async () => {
    // Gemini hangs until aborted; the router must not wait for it forever.
    const fetch = vi.fn((url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('googleapis')
        ? new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
        : Promise.resolve(reply('from groq')),
    );
    let t = 0;
    const router = createRouter({ getKey: allKeys, fetch, timeoutMs: 20, now: () => t });
    expect((await router.chat({ messages: msgs, tier: 'fast' })).provider).toBe('groq');
    // A hang is benched longer than an ordinary failure, so the next message doesn't wait again.
    t = 61_000;
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('googleapis'))).toHaveLength(1);
    t = 301_000;
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('googleapis'))).toHaveLength(2);
  });

  it('cools a rate-limited provider down and skips it on the next call', async () => {
    let t = 0;
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('googleapis') ? new Response('{}', { status: 429 }) : reply('ok'),
    );
    const router = createRouter({ getKey: allKeys, fetch, now: () => t });
    await router.chat({ messages: msgs, tier: 'fast' });
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('googleapis'))).toHaveLength(1);
    t = 61_000; // cooldown over: Gemini gets tried again
    await router.chat({ messages: msgs, tier: 'fast' });
    expect(fetch.mock.calls.filter(([u]) => String(u).includes('googleapis'))).toHaveLength(2);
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
