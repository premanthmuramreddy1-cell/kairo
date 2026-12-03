import { COOLDOWN_MS, ENDPOINTS, HANG_COOLDOWN_MS, REQUEST_TIMEOUT_MS, ROUTES, type Provider, type Tier } from './config.js';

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

// Tries the tier's models in order; any failure (bad key, 429, 5xx, bad reply) cools that model down silently.
export function createRouter(opts: {
  getKey: (p: Provider) => Promise<string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}): Router {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const coolingUntil: Record<string, number> = {}; // per provider+model: one busy model doesn't bench its siblings

  return {
    async chat({ messages, tools, tier, signal }) {
      const problems: string[] = [];
      for (const { provider, model } of ROUTES[tier]) {
        const key = await opts.getKey(provider);
        if (!key) continue;
        const id = `${provider} (${model})`;
        if ((coolingUntil[id] ?? 0) > now()) {
          problems.push(`${id} is cooling down`);
          continue;
        }
        try {
          const res = await doFetch(ENDPOINTS[provider], {
            method: 'POST',
            // Stop still aborts at once; a silent provider is dropped after the timeout.
            signal: AbortSignal.any([AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS[tier]), ...(signal ? [signal] : [])]),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify({ model, messages, ...(tools?.length ? { tools } : {}) }),
          });
          if (!res.ok) throw new Error(`${id} answered ${res.status}`);
          const data = await res.json();
          const message = data?.choices?.[0]?.message as ChatMessage | undefined;
          if (!message || (!message.content && !message.tool_calls?.length)) {
            throw new Error(`${id} sent an empty reply`);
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
          const message = hung ? `${id} did not answer in time` : (e as Error).message;
          coolingUntil[id] = now() + (hung ? HANG_COOLDOWN_MS : COOLDOWN_MS);
          console.warn(`[kairo] ${message}; trying the next model`); // dev terminal only, never the key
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
