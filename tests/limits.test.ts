import { describe, expect, it, vi } from 'vitest';
import { AllProvidersFailed, createRouter, type ChatMessage } from '@kairo/core';

const OLLAMA = 'http://127.0.0.1:11434';
const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const allKeys = async (p: string) => (p === 'anthropic' ? undefined : 'k'); // Claude has its own tests (claude.test.ts)
const ok = (content: string, headers: Record<string, string> = {}, usage?: object) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage }), { status: 200, headers });

// A fake network: cloud providers answer or fail, and a local Ollama server is up or down.
function fakeNetwork(cloud: 'ok' | 'fail', ollama: 'up' | 'down') {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u === `${OLLAMA}/api/tags`) {
      if (ollama === 'down') throw new TypeError('fetch failed');
      return Response.json({ models: [{ name: 'llama3.2:latest' }] });
    }
    if (u.startsWith(OLLAMA)) return ok('from this computer');
    return cloud === 'ok' ? ok('from cloud') : new Response('{}', { status: 500 });
  });
}
const isLocal = (u: unknown) => String(u).startsWith(OLLAMA);

describe('offline brain (Ollama)', () => {
  it('is not asked while a cloud model answers', async () => {
    const fetch = fakeNetwork('ok', 'up');
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r.provider).toBe('groq');
    expect(fetch.mock.calls.some(([u]) => isLocal(u))).toBe(false);
  });

  it('answers from the first installed local model only after every cloud model failed', async () => {
    const fetch = fakeNetwork('fail', 'up');
    const r = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' });
    expect(r).toMatchObject({ provider: 'ollama', model: 'llama3.2:latest' });
    expect(r.message.content).toBe('from this computer');
    const urls = fetch.mock.calls.map(([u]) => String(u));
    expect(urls.indexOf(`${OLLAMA}/v1/chat/completions`)).toBeGreaterThan(urls.indexOf('https://integrate.api.nvidia.com/v1/chat/completions'));
  });

  it('works with no cloud keys at all when Ollama is running', async () => {
    const fetch = fakeNetwork('ok', 'up');
    const r = await createRouter({ getKey: async () => undefined, fetch }).chat({ messages: msgs, tier: 'smart' });
    expect(r.provider).toBe('ollama');
  });

  it('gives the usual error when cloud fails and Ollama is not running', async () => {
    const fetch = fakeNetwork('fail', 'down');
    const err = await createRouter({ getKey: allKeys, fetch }).chat({ messages: msgs, tier: 'fast' }).catch((e) => e);
    expect(err).toBeInstanceOf(AllProvidersFailed);
    expect(fetch.mock.calls.some(([u]) => String(u) === `${OLLAMA}/v1/chat/completions`)).toBe(false);
  });
});

describe('local model choice', () => {
  const tags = (names: string[]) =>
    vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u === `${OLLAMA}/api/tags`) return Response.json({ models: names.map((name) => ({ name })) });
      if (isLocal(u)) return ok('from this computer');
      return new Response('{}', { status: 500 });
    });
  const localUsed = async (names: string[], ollamaModel?: () => string | undefined) => {
    const r = await createRouter({ getKey: async () => undefined, fetch: tags(names), ollamaModel }).chat({ messages: msgs, tier: 'fast' });
    return r.model;
  };

  it('skips embedding models when picking the default local model', async () => {
    expect(await localUsed(['nomic-embed-text:latest', 'llama3.2:latest'])).toBe('llama3.2:latest');
  });

  it('uses the model the user configured when it is installed', async () => {
    expect(await localUsed(['llama3.2:latest', 'qwen2.5:7b'], () => 'qwen2.5:7b')).toBe('qwen2.5:7b');
  });

  it('falls back to the default when the configured model is not installed', async () => {
    expect(await localUsed(['llama3.2:latest'], () => 'mistral:7b')).toBe('llama3.2:latest');
  });
});

describe('limits meter', () => {
  it('spreads requests over the free providers, counting each and parsing its rate-limit headers', async () => {
    const fetch = vi.fn(async () =>
      ok('x', { 'x-ratelimit-remaining-requests': '42', 'x-ratelimit-limit-requests': '60' }, { total_tokens: 120 }),
    );
    const router = createRouter({ getKey: allKeys, fetch });
    await router.chat({ messages: msgs, tier: 'fast' });
    await router.chat({ messages: msgs, tier: 'fast' });
    const row = { requests: 1, tokens: 120, remaining: 42, limit: 60 };
    expect(router.getUsage()).toEqual([
      expect.objectContaining({ provider: 'gemini', ...row }),
      expect.objectContaining({ provider: 'groq', ...row }),
    ]);
  });

  it('shows no rows before any request and lists Ollama only once it was used', async () => {
    const router = createRouter({ getKey: async () => undefined, fetch: fakeNetwork('ok', 'down') });
    expect(router.getUsage()).toEqual([]);
    const up = createRouter({ getKey: async () => undefined, fetch: fakeNetwork('ok', 'up') });
    await up.chat({ messages: msgs, tier: 'fast' });
    expect(up.getUsage()).toEqual([expect.objectContaining({ provider: 'ollama', requests: 1 })]);
  });
});
