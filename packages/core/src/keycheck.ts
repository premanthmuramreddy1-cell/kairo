// Asks each provider whether the saved key is accepted. Lists models only: no model is run, no quota spent.
import { PROVIDERS, type Provider } from './config.js';
import { splitKeys } from './router.js';

export type KeyState = 'working' | 'rejected' | 'busy' | 'unreachable';
export interface KeyCheck {
  provider: Provider;
  state: KeyState;
  note: string;
}

const PROBES: Record<Provider, { url: string; headers: (key: string) => Record<string, string> }> = {
  anthropic: { url: 'https://api.anthropic.com/v1/models', headers: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }) },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai/models', headers: (k) => ({ authorization: `Bearer ${k}` }) },
  groq: { url: 'https://api.groq.com/openai/v1/models', headers: (k) => ({ authorization: `Bearer ${k}` }) },
  openrouter: { url: 'https://openrouter.ai/api/v1/key', headers: (k) => ({ authorization: `Bearer ${k}` }) },
  // NVIDIA lists models to anyone, so a one-word chat with the smallest model is the honest check.
  nvidia: { url: 'https://integrate.api.nvidia.com/v1/chat/completions', headers: (k) => ({ authorization: `Bearer ${k}`, 'content-type': 'application/json' }) },
};
const NVIDIA_PING = JSON.stringify({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b', messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 });

export async function checkKeys(getKey: (p: Provider) => Promise<string | undefined>, fetcher: typeof fetch): Promise<KeyCheck[]> {
  const saved = await Promise.all(PROVIDERS.map(async (provider) => ({ provider, keys: splitKeys(await getKey(provider)) })));
  return Promise.all(
    saved
      .filter((p) => p.keys.length)
      .map(async ({ provider, keys }): Promise<KeyCheck> => {
        const probe = PROBES[provider];
        const states = await Promise.all(
          keys.map(async (key): Promise<KeyState> => {
            try {
              const res = await fetcher(probe.url, {
                ...(provider === 'nvidia' ? { method: 'POST', body: NVIDIA_PING } : {}),
                headers: probe.headers(key),
                signal: AbortSignal.timeout(12_000),
              });
              if (res.ok) return 'working';
              if (res.status === 429) return 'busy';
              const text = await res.text().catch(() => '');
              return res.status === 401 || res.status === 403 || /api[ _-]?key/i.test(text) ? 'rejected' : 'unreachable';
            } catch {
              return 'unreachable';
            }
          }),
        );
        const count = (s: KeyState) => states.filter((x) => x === s).length;
        const state: KeyState = count('working') ? 'working' : count('busy') ? 'busy' : count('rejected') ? 'rejected' : 'unreachable';
        const note = {
          working: keys.length > 1 ? `${count('working')} of ${keys.length} keys work` : 'Key works',
          busy: 'Key is valid but over its free limit right now',
          rejected: 'Wrong or expired key: paste a new one',
          unreachable: 'Could not reach the provider',
        }[state];
        return { provider, state, note };
      }),
  );
}
