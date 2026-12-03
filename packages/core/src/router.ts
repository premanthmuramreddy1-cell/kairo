import { COOLDOWN_MS, HANG_COOLDOWN_MS, MODELS, REQUEST_TIMEOUT_MS, PROVIDERS, type Provider, type Tier } from './config.js';

// OpenAI-compatible chat message, the format Gemini, Groq and OpenRouter all accept.
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}
export interface RouterReply {
  message: ChatMessage;
  provider: Provider;
  model: string;
  remaining?: number; // requests left, when the provider reports it (Limits Meter)
}
export interface Router {
  chat(req: { messages: ChatMessage[]; tools?: ToolSpec[]; tier: Tier; signal?: AbortSignal }): Promise<RouterReply>;
}

export class AllProvidersFailed extends Error {}

// Tries providers in order; any failure (bad key, 429, 5xx, bad reply) cools that one down silently.
export function createRouter(opts: {
  getKey: (p: Provider) => Promise<string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): Router {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const coolingUntil: Partial<Record<Provider, number>> = {};

  return {
    async chat({ messages, tools, tier, signal }) {
      const problems: string[] = [];
      for (const provider of PROVIDERS) {
        const key = await opts.getKey(provider);
        if (!key) continue;
        if ((coolingUntil[provider] ?? 0) > now()) {
          problems.push(`${provider} is cooling down`);
          continue;
        }
        const { url, [tier]: model } = MODELS[provider];
        try {
          const res = await doFetch(url, {
            method: 'POST',
            // Stop still aborts at once; a silent provider is dropped after the timeout.
            signal: AbortSignal.any([AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS), ...(signal ? [signal] : [])]),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify({ model, messages, ...(tools?.length ? { tools } : {}) }),
          });
          if (!res.ok) throw new Error(`${provider} answered ${res.status}`);
          const data = await res.json();
          const message = data?.choices?.[0]?.message as ChatMessage | undefined;
          if (!message || (!message.content && !message.tool_calls?.length)) {
            throw new Error(`${provider} sent an empty reply`);
          }
          const left = Number(res.headers.get('x-ratelimit-remaining-requests'));
          return {
            message: { role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls },
            provider,
            model,
            remaining: Number.isFinite(left) && res.headers.has('x-ratelimit-remaining-requests') ? left : undefined,
          };
        } catch (e) {
          if (signal?.aborted) throw e;
          const hung = (e as Error).name === 'TimeoutError';
          const message = hung ? `${provider} did not answer in time` : (e as Error).message;
          coolingUntil[provider] = now() + (hung ? HANG_COOLDOWN_MS : COOLDOWN_MS);
          console.warn(`[kairo] ${message}; trying the next provider`); // dev terminal only, never the key
          problems.push(message);
        }
      }
      throw new AllProvidersFailed(
        problems.length
          ? `Every model provider failed (${problems.join('; ')}). Check your keys in Settings or try again in a minute.`
          : 'No API key yet. Add a free Gemini, Groq, OpenRouter or NVIDIA key in Settings.',
      );
    },
  };
}
