import {
  COOLDOWN_MS,
  ENDPOINTS,
  HANG_COOLDOWN_MS,
  MAX_BUSY_WAIT_MS,
  REQUEST_TIMEOUT_MS,
  ROUTES,
  type Provider,
  type Tier,
} from './config.js';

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
  // onWait: every model is rate-limited, so the router waits this long before one more try.
  chat(req: {
    messages: ChatMessage[];
    tools?: ToolSpec[];
    tier: Tier;
    signal?: AbortSignal;
    onWait?: (ms: number) => void;
  }): Promise<RouterReply>;
}

export class AllProvidersFailed extends Error {}

// How long the provider asks us to back off: retry-after (seconds) or Groq's reset headers ("7.66s", "2m59.5s", "120ms").
export function backoffMs(h: Headers): number | undefined {
  const secs = Number(h.get('retry-after'));
  if (h.has('retry-after') && Number.isFinite(secs)) return secs * 1000;
  const reset = [h.get('x-ratelimit-reset-requests'), h.get('x-ratelimit-reset-tokens')].map(
    (v) => {
      const m = v?.match(/^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?(?:([\d.]+)ms)?$/);
      return m && v
        ? (+(m[1] ?? 0) * 3600 + +(m[2] ?? 0) * 60 + +(m[3] ?? 0)) * 1000 + +(m[4] ?? 0)
        : NaN;
    },
  );
  const ms = Math.max(...reset.filter(Number.isFinite));
  return Number.isFinite(ms) ? ms : undefined;
}
const clamp = (ms: number) => Math.min(Math.max(ms, 5_000), HANG_COOLDOWN_MS);
// The request itself is too big for this model (not a busy model): skip it for this request only.
const TOO_BIG = /context|too large|too long|maximum.*tokens|request_too_large/i;
class Skip extends Error {}
const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), {
      once: true,
    });
  });

// Tries the tier's models in order; any failure (bad key, 429, 5xx, bad reply) cools that model down silently.
export function createRouter(opts: {
  getKey: (p: Provider) => Promise<string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): Router {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const coolingUntil: Record<string, number> = {};
  const rateLimited = new Set<string>(); // cooling because of a 429, so worth waiting for // per provider+model: one busy model doesn't bench its siblings

  return {
    async chat({ messages, tools, tier, signal, onWait }) {
      // The tier's own models first, then the other tier's, so a busy tier doesn't fail the task.
      const routes = [...ROUTES[tier], ...ROUTES[tier === 'smart' ? 'fast' : 'smart']];
      const problems: string[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) {
          const keyed = (
            await Promise.all(
              routes.map(async (r) =>
                (await opts.getKey(r.provider)) ? `${r.provider} (${r.model})` : '',
              ),
            )
          ).filter(Boolean);
          const soonest = Math.min(...keyed.filter((id) => rateLimited.has(id)).map((id) => coolingUntil[id] ?? Infinity)) - now();
          if (!(soonest > 0 && soonest <= MAX_BUSY_WAIT_MS)) break;
          onWait?.(soonest);
          await (opts.sleep ?? sleepFor)(soonest, signal);
          problems.length = 0;
        }
        for (const { provider, model } of routes) {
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
              signal: AbortSignal.any([
                AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS[tier]),
                ...(signal ? [signal] : []),
              ]),
              headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
              body: JSON.stringify({ model, messages, ...(tools?.length ? { tools } : {}) }),
            });
            if (res.ok) rateLimited.delete(id);
          else {
              const body = await res.text().catch(() => '');
              if (res.status === 413 || (res.status === 400 && TOO_BIG.test(body)))
                throw new Skip(`${id} could not take a request this long`);
              const wait = res.status === 429 ? backoffMs(res.headers) : undefined;
              if (res.status === 429) rateLimited.add(id);
            if (wait !== undefined) coolingUntil[id] = now() + clamp(wait);
              throw new Error(`${id} answered ${res.status}`);
            }
            const data = await res.json();
            const message = data?.choices?.[0]?.message as ChatMessage | undefined;
            if (!message || (!message.content && !message.tool_calls?.length)) {
              throw new Error(`${id} sent an empty reply`);
            }
            const left = Number(res.headers.get('x-ratelimit-remaining-requests'));
            return {
              message: {
                role: 'assistant',
                content: message.content ?? null,
                tool_calls: message.tool_calls,
              },
              provider,
              model,
              remaining:
                Number.isFinite(left) && res.headers.has('x-ratelimit-remaining-requests')
                  ? left
                  : undefined,
            };
          } catch (e) {
            if (signal?.aborted) throw e;
            const hung = (e as Error).name === 'TimeoutError';
            const message = hung ? `${id} did not answer in time` : (e as Error).message;
            if (!(e instanceof Skip) && (coolingUntil[id] ?? 0) <= now())
              coolingUntil[id] = now() + (hung ? HANG_COOLDOWN_MS : COOLDOWN_MS);
            console.warn(`[kairo] ${message}; trying the next model`); // dev terminal only, never the key
            problems.push(message);
          }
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
