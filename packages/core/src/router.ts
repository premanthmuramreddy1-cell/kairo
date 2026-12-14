import Anthropic from '@anthropic-ai/sdk';
import {
  CLAUDE_MAX_TOKENS,
  COOLDOWN_MS,
  ENDPOINTS,
  FALLBACK_TIERS,
  GROQ_FREE_TPM,
  GROQ_MIN_REPLY,
  GEMINI_MAX_TOKENS,
  HANG_COOLDOWN_MS,
  HEDGE_MS,
  SPREAD,
  MAX_BUSY_WAIT_MS,
  MAX_TOKENS,
  OLLAMA_CACHE_MS,
  OLLAMA_PROBE_MS,
  OLLAMA_URL,
  PROVIDERS,
  REQUEST_TIMEOUT_MS,
  ROUTES,
  SLOW_MS,
  THINK_LIMIT_MS,
  SLOW_THINK_MS,
  type Brain,
  type Provider,
  type Route,
  type Tier,
  NOTES_TAG,
} from './config.js';

// OpenAI-compatible chat message, the format Gemini, Groq and OpenRouter all accept.
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  // Claude's own reply blocks (thinking included), replayed unchanged on Claude's next turn; never sent elsewhere.
  native?: Anthropic.Beta.BetaContentBlockParam[];
}
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  extra_content?: { google?: { thought_signature?: string } }; // Gemini's, returned to Gemini only
}
export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}
export interface RouterReply {
  message: ChatMessage;
  provider: Brain;
  model: string;
  remaining?: number; // requests left, when the provider reports it (Limits Meter)
  truncated?: boolean; // the answer hit the length cap
}
// Limits Meter row: what one provider has used today, plus its limits when the provider reports them.
export interface ProviderUsage {
  provider: Brain;
  requests: number;
  tokens: number;
  remaining?: number;
  limit?: number;
  remainingTokens?: number;
  limitTokens?: number;
}
export interface Router {
  // onWait: every model is rate-limited, so the router waits this long before one more try.
  chat(req: {
    messages: ChatMessage[];
    tools?: ToolSpec[];
    tier: Tier;
    signal?: AbortSignal;
    onWait?: (ms: number) => void;
    avoid?: Brain; // second opinion: never ask the provider that gave the first answer
    // Streams the answer: called with the text so far; '' when a failed model's partial text must be cleared.
    onText?: (soFar: string) => void;
    // The model's reasoning so far, for the live "thinking" view (only providers that send it).
    onThought?: (soFar: string) => void;
    // A small job reserves only what it needs: per-minute limits count the whole reply allowance.
    maxTokens?: number;
    json?: boolean; // the reply must be a JSON object
    // Parallel calls pass different lanes, so they start on different providers instead of queueing on one.
    lane?: number;
    effort?: 'low' | 'medium' | 'high'; // overrides the route's own
    // A file is being written against the clock: think little, spend the time writing.
    quick?: boolean;
    // The least room the reply needs; a provider with less is asked only after the others.
    minReply?: number;
    // Mid-task: ask the provider that answered the previous step, so one task stays on one model.
    prefer?: Brain;
  }): Promise<RouterReply>;
  getUsage(): ProviderUsage[];
  // Opens the connection (DNS + TLS) to every provider with a key, so the first answer skips that wait.
  warm(): Promise<void>;
}

interface Meter extends Omit<ProviderUsage, 'provider'> {
  day: string;
  requests: number;
  tokens: number;
}
const num = (h: Headers, name: string) => {
  const n = Number(h.get(name));
  return h.has(name) && Number.isFinite(n) ? n : undefined;
};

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

// One side of a race between two models: cancel drops it, onByte reports that its answer has started.
type Race = { cancel: AbortSignal; onByte: () => void };
// One way to ask: a provider, a model on it, and (for cloud providers) one of the user's keys for it.
type Candidate = {
  provider: Brain;
  model: string;
  effort?: Route['effort'];
  key?: string;
  id: string;
};
// A Settings box may hold several keys (one per line, or comma separated): each is its own quota.
export function splitKeys(raw: string | undefined): string[] {
  return [...new Set((raw ?? '').split(/[\s,]+/).filter(Boolean))];
}
// Names a key in logs and problems without revealing it.
const keyLabel = (key: string) => `…${key.slice(-4)}`;
// Rough size of a request (about 4 characters a token), to skip keys whose token window is nearly spent.
export function estimateTokens(messages: ChatMessage[], tools?: ToolSpec[]): number {
  return Math.ceil(
    (JSON.stringify(messages).length + (tools ? JSON.stringify(tools).length : 0)) / 4,
  );
}
// The request was too long for the model: keep every message (tool calls must stay paired with their
// results) but cut older long texts hard. Returns undefined when nothing could be cut.
export function shrink(messages: ChatMessage[]): ChatMessage[] | undefined {
  const keep = 2; // the newest exchange stays whole
  const cut = (t: string, max: number) =>
    t.length > max ? `${t.slice(0, max)}\n…[trimmed to fit the model]` : t;
  let changed = false;
  const out = messages.map((m, i) => {
    const notes = typeof m.content === 'string' && m.content.startsWith(NOTES_TAG);
    if (i === 0 || (i >= messages.length - keep && !notes)) return m;
    const max = m.role === 'tool' ? 300 : notes ? 3_000 : 1_500;
    const content = typeof m.content === 'string' ? cut(m.content, max) : m.content;
    const tool_calls = m.tool_calls?.map((c) => {
      if (c.function.arguments.length <= 600) return c;
      changed = true;
      try {
        const args = JSON.parse(c.function.arguments);
        for (const k of Object.keys(args))
          if (typeof args[k] === 'string') args[k] = cut(args[k], 300);
        return { ...c, function: { ...c.function, arguments: JSON.stringify(args) } };
      } catch {
        return { ...c, function: { ...c.function, arguments: '{}' } };
      }
    });
    if (content !== m.content) changed = true;
    return { ...m, content, ...(tool_calls ? { tool_calls } : {}) };
  });
  return changed ? out : undefined;
}

type Reply = ChatMessage & { reasoning?: string; reasoning_content?: string };
// Reads an OpenAI-style SSE stream into one message. onChunk fires on every network chunk (keeps the idle timer
// alive); onDelta fires once the model itself is answering (not for keep-alive comments or errors).
export async function readStream(
  body: ReadableStream<Uint8Array>,
  onChunk: () => void,
  onText: (soFar: string) => void,
  onDelta?: () => void,
  onThought?: (soFar: string) => void,
  onOutput?: () => void, // the answer itself has started: text or a tool call, not thinking
): Promise<{ message: Reply; finish?: string; tokens: number }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const calls: ToolCall[] = [];
  let buf = '';
  let content = '';
  let reasoning = '';
  let finish: string | undefined;
  let tokens = 0;
  const line = (raw: string) => {
    const text = raw.trim();
    if (!text.startsWith('data:')) return;
    const data = text.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (j.error) throw new Error(String(j.error.message ?? 'stream error').slice(0, 200));
    tokens = Number(j.usage?.total_tokens) || tokens;
    const choice = j.choices?.[0];
    if (!choice) return;
    onDelta?.();
    finish = choice.finish_reason ?? finish;
    const d = choice.delta ?? {};
    if (typeof d.reasoning === 'string') reasoning += d.reasoning;
    if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
    if (d.content || d.tool_calls) onOutput?.();
    if (d.reasoning || d.reasoning_content) onThought?.(reasoning);
    if (typeof d.content === 'string' && d.content) {
      content += d.content;
      onText(content);
    }
    for (const tc of d.tool_calls ?? []) {
      // Gemini may send whole calls without an index, so a new id always opens a new slot.
      let k = typeof tc.index === 'number' ? tc.index : calls.length;
      if (tc.id && calls[k]?.id && calls[k].id !== tc.id) k = calls.length;
      const c = (calls[k] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (tc.id) c.id = tc.id;
      if (tc.function?.name) c.function.name += tc.function.name;
      if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      if (tc.extra_content) c.extra_content = tc.extra_content;
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    onChunk();
    buf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      line(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  }
  line(buf);
  const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` }));
  return {
    message: {
      role: 'assistant',
      content: content || null,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      ...(reasoning ? { reasoning } : {}),
    },
    finish,
    tokens,
  };
}

// Kairo's OpenAI-style history in Claude's Messages format. Tool results become tool_result blocks, and all
// results of one step travel in a single user message (the API rule for parallel tool use).
export function toClaude(messages: ChatMessage[], keepThinking = true) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content ?? '').join('\n\n');
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  const push = (role: 'user' | 'assistant', blocks: Anthropic.Beta.BetaContentBlockParam[]) => {
    const last = out.at(-1);
    if (last && last.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content ?? '' }]);
    } else if (m.role === 'assistant') {
      const native = m.native?.filter((b) => keepThinking || (b.type !== 'thinking' && b.type !== 'redacted_thinking'));
      if (native?.length) push('assistant', native);
      else {
        const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const c of m.tool_calls ?? []) {
          let input: unknown = {};
          try {
            input = JSON.parse(c.function.arguments || '{}');
          } catch {
            input = {}; // the agent already told the model these arguments were not valid JSON
          }
          blocks.push({ type: 'tool_use', id: c.id, name: c.function.name, input });
        }
        if (blocks.length) push('assistant', blocks);
      }
    } else if (m.content) push('user', [{ type: 'text', text: m.content }]);
  }
  return { system, messages: out };
}
// Calls made by another model carry no Gemini signature; Google documents this stand-in for them.
const NO_SIGNATURE = 'skip_thought_signature_validator';
function forProvider(m: Omit<ChatMessage, 'native'>, provider: Brain): Omit<ChatMessage, 'native'> {
  if (!m.tool_calls?.length) return m;
  return {
    ...m,
    tool_calls: m.tool_calls.map(({ extra_content, ...call }) =>
      provider === 'gemini' ? { ...call, extra_content: extra_content ?? { google: { thought_signature: NO_SIGNATURE } } } : call,
    ),
  };
}
const THINKING_REJECTED = /thinking/i;
const BAD_KEY = /api[ _-]?key (not valid|expired|invalid)|invalid[ _]api[ _]?key/i;
const rejectedNote = (provider: Brain, key: string) =>
  `Your ${provider} key ${keyLabel(key)} was rejected (wrong or expired): replace it in Settings`;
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
  thinkMs?: number; // how long a model may think before its answer starts (tests shorten it)
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  ollamaModel?: () => string | undefined; // local model the user picked in Settings; read on every fallback
  onAttempt?: (note: string) => void; // how long each model took and why one was passed over
}): Router {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const coolingUntil: Record<string, number> = {};
  const slowUntil: Record<string, number> = {}; // lost a race to a backup: asked last for a while
  const rateLimited = new Set<string>(); // cooling because of a 429, so worth waiting for // per provider+model: one busy model doesn't bench its siblings
  const meters: Partial<Record<Brain, Meter>> = {};
  const today = () => new Date(now()).toDateString();
  const meter = (p: Brain): Meter => {
    if (meters[p]?.day !== today()) meters[p] = { day: today(), requests: 0, tokens: 0 };
    return meters[p]!;
  };
  const count = (p: Brain, h: Headers) => {
    const m = meter(p);
    m.requests++;
    m.remaining = num(h, 'x-ratelimit-remaining-requests') ?? m.remaining;
    m.limit = num(h, 'x-ratelimit-limit-requests') ?? m.limit;
    m.remainingTokens = num(h, 'x-ratelimit-remaining-tokens') ?? m.remainingTokens;
    m.limitTokens = num(h, 'x-ratelimit-limit-tokens') ?? m.limitTokens;
  };

  // Ollama is only probed once every cloud model in the list has failed; the answer is cached briefly.
  let probe: { at: number; models: string[] } | undefined;
  const localModels = async (): Promise<string[]> => {
    if (probe && now() - probe.at < OLLAMA_CACHE_MS) return probe.models;
    let models: string[] = [];
    try {
      const res = await doFetch(`${OLLAMA_URL}/api/tags`, {
        signal: AbortSignal.timeout(OLLAMA_PROBE_MS),
      });
      if (res.ok) models = ((await res.json()).models ?? []).map((m: { name: string }) => m.name);
    } catch {
      // no local server running: nothing to fall back to
    }
    probe = { at: now(), models };
    return models;
  };
  async function* candidates(
    list: Candidate[],
    later: () => Candidate[], // read after the list: cloud models to try before the local one
    signal?: AbortSignal,
    avoid?: Brain,
  ) {
    yield* list;
    yield* later();
    const installed = await localModels();
    // Embedding models answer no chat; shortcut: name-based check, upgrade to Ollama's model details if a chat model is named oddly.
    const chat = installed.filter((m) => !/embed/i.test(m));
    const picked = opts.ollamaModel?.();
    const model = picked && installed.includes(picked) ? picked : chat[0];
    if (model && installed.length && !signal?.aborted && avoid !== 'ollama')
      yield { provider: 'ollama', model, id: `ollama (${model})` } satisfies Candidate;
  }
  // Every key of a provider is its own candidate (several keys = several free quotas). The starting key
  // rotates per request so the load spreads instead of draining the first key.
  const turn: Partial<Record<Provider, number>> = {};
  const expand = async (routes: Route[]): Promise<Candidate[]> => {
    const keys = new Map<Provider, string[]>();
    for (const p of new Set(routes.map((r) => r.provider))) {
      const all = splitKeys(await opts.getKey(p as Provider));
      const start = all.length
        ? (turn[p as Provider] = ((turn[p as Provider] ?? -1) + 1) % all.length)
        : 0;
      keys.set(p as Provider, [...all.slice(start), ...all.slice(0, start)]);
    }
    return routes.flatMap((r) => {
      const list = keys.get(r.provider as Provider) ?? [];
      return list.map((key) => ({
        ...r,
        key,
        id:
          list.length > 1
            ? `${r.provider} key ${keyLabel(key)} (${r.model})`
            : `${r.provider} (${r.model})`,
      }));
    });
  };
  // Remaining tokens per provider key+model, from the rate-limit headers, until that window resets.
  const quota: Record<string, { tokens: number; until: number }> = {};
  const tokenLimit: Record<string, number> = {}; // per key+model, as the provider last reported it
  const rejected = new Set<string>(); // keys a provider refused outright
  // New requests take turns between the quickest free providers, so one limit does not drain while
  // another sits unused. Each entry is when that provider last answered.
  const served: Partial<Record<Brain, number>> = {};
  let answers = 0;
  const spread = (list: Candidate[], routes: Route[], tier: Tier, prefer?: Brain, lane = 0): Candidate[] => {
    const peer = (c: Candidate) =>
      SPREAD.includes(c.provider) &&
      ROUTES[tier].some((r) => r.provider === c.provider && r.model === c.model);
    const rank = (c: Candidate) => (c.provider === prefer ? -1 : (served[c.provider] ?? 0));
    const sorted = list.filter(peer).sort((a, b) => rank(a) - rank(b));
    const turns = sorted.length ? lane % sorted.length : 0;
    const peers = [...sorted.slice(turns), ...sorted.slice(0, turns)];
    let i = 0;
    return list.map((c) => (peer(c) ? peers[i++] : c));
  };
  const noteQuota = (id: string, h: Headers) => {
    const limit = num(h, 'x-ratelimit-limit-tokens');
    if (limit !== undefined) tokenLimit[id] = limit;
    const tokens = num(h, 'x-ratelimit-remaining-tokens');
    const requests = num(h, 'x-ratelimit-remaining-requests');
    const reset = backoffMs(h);
    if (tokens !== undefined) quota[id] = { tokens, until: now() + (reset ?? 60_000) };
    // No requests left in this window: bench it until the reset instead of spending a call on a 429.
    if (requests === 0 && reset !== undefined) {
      coolingUntil[id] = now() + clamp(reset);
      rateLimited.add(id);
    }
  };

  // One Claude turn through the official SDK: streamed (so long answers never hit an HTTP timeout),
  // adaptive thinking, effort per tier, prompt caching, and server-side refusal fallback on Opus.
  const askClaude = async (
    c: Candidate,
    body: ChatMessage[],
    alive: () => void,
    idleSignal: AbortSignal,
    req: {
      tools?: ToolSpec[];
      signal?: AbortSignal;
      show?: (t: string) => void;
      think?: (t: string) => void;
    },
  ): Promise<RouterReply> => {
    const client = new Anthropic({ apiKey: c.key, fetch: doFetch, maxRetries: 0 });
    const { system, messages: turns } = toClaude(body);
    const tier: Tier = /haiku/.test(c.model) ? 'fast' : 'smart';
    const stream = client.beta.messages.stream(
      {
        model: c.model,
        max_tokens: CLAUDE_MAX_TOKENS[tier],
        ...(system ? { system } : {}),
        messages: turns,
        ...(req.tools?.length
          ? { tools: req.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters as Anthropic.Beta.BetaTool.InputSchema })) }
          : {}),
        thinking: { type: 'adaptive', ...(req.think ? { display: 'summarized' as const } : {}) },
        output_config: { effort: c.effort ?? 'medium' },
        cache_control: { type: 'ephemeral' }, // later steps of the same task reuse the cached prefix
        ...(/opus/.test(c.model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      },
      { signal: AbortSignal.any([idleSignal, ...(req.signal ? [req.signal] : [])]) },
    );
    stream.on('streamEvent', alive);
    if (req.show) stream.on('text', (_delta, soFar) => req.show!(soFar));
    if (req.think) stream.on('thinking', (_delta, soFar) => req.think!(soFar));
    const final = await stream.finalMessage();
    meter('anthropic').requests++;
    meter('anthropic').tokens += (final.usage.input_tokens ?? 0) + (final.usage.output_tokens ?? 0);
    if (final.stop_reason === 'refusal') throw new Skip(`${c.id} declined this request`);
    const text = final.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    const cut = final.stop_reason === 'max_tokens';
    // A tool call cut off by the length cap may carry half its input: never run it.
    const tool_calls = cut
      ? undefined
      : final.content.flatMap((b) =>
          b.type === 'tool_use'
            ? [{ id: b.id, type: 'function' as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }]
            : [],
        );
    if (!text && !tool_calls?.length) throw new Skip(`${c.id} sent an empty reply`);
    return {
      message: {
        role: 'assistant',
        content: text || null,
        ...(tool_calls?.length ? { tool_calls, native: final.content as Anthropic.Beta.BetaContentBlockParam[] } : {}),
      },
      provider: 'anthropic',
      model: c.model,
      ...(cut ? { truncated: true } : {}),
    };
  };

  return {
    async warm() {
      const origins = new Set<string>();
      for (const p of PROVIDERS) if (splitKeys(await opts.getKey(p)).length) origins.add(new URL(ENDPOINTS[p]).origin);
      await Promise.all(
        [...origins].map((o) =>
          doFetch(o, { method: 'HEAD', signal: AbortSignal.timeout(5_000) })
            .then((r) => r.body?.cancel())
            .catch(() => {}), // warming is best effort; a real request still works without it
        ),
      );
    },
    getUsage() {
      return (['ollama', ...PROVIDERS] as Brain[]).flatMap((p) => {
        const m = meters[p]?.day === today() ? meters[p] : undefined;
        if (!m || (p === 'ollama' && !m.requests)) return [];
        return [
          {
            provider: p,
            requests: m.requests,
            tokens: m.tokens,
            remaining: m.remaining,
            limit: m.limit,
            remainingTokens: m.remainingTokens,
            limitTokens: m.limitTokens,
          },
        ];
      });
    },
    async chat({ messages, tools, tier, signal, onWait, avoid, onText, onThought, prefer, minReply = 0, quick, lane = 0, effort: asked_effort, maxTokens, json }) {
      let shown = false; // partial text reached the UI; a fallback must clear it first
      const show = onText && ((t: string) => ((shown = t !== ''), onText(t)));
      // The tier's own models first, then the other tier's, so a busy tier doesn't fail the task.
      const routes = [tier, ...FALLBACK_TIERS[tier]]
        .flatMap((t) => ROUTES[t])
        // One model is asked once, with the effort of the first tier that lists it.
        .filter((r, i, all) => all.findIndex((x) => x.provider === r.provider && x.model === r.model) === i)
        .filter((r) => r.provider !== avoid);
      if (!routes.length) throw new AllProvidersFailed('no other provider to ask');
      const problems: string[] = [];
      const size = estimateTokens(messages, tools);
      // Groq counts the reply allowance against its per-minute limit, so it is sized to what is left.
      const cap = Math.min(MAX_TOKENS[tier], maxTokens ?? Infinity);
      const need = (provider: Brain) => size + (provider === 'groq' ? Math.min(GROQ_MIN_REPLY, cap) : cap);
      // Too big for Groq's limit: asked only after everyone else, in case its real limit is higher.
      const cramped: Candidate[] = [];
      let lastResort = false;
      // Benched only by a cooldown this round: the cooldown rescue may still try the soonest one.
      const benched: Candidate[] = [];
      let asked = 0;
      let options = 0; // how many model-and-key pairs this request can go to

      // Why a model should not be asked right now, if anything.
      const blocked = ({ id, provider, key }: Candidate): string | undefined => {
        if (key && rejected.has(`${provider}:${key}`)) return rejectedNote(provider, key);
        if ((coolingUntil[id] ?? 0) > now()) return `${id} is cooling down`;
        // Quota-aware: a key that just said it has too few tokens left is skipped until its window resets.
        const q = quota[id];
        if (q && q.until > now() && q.tokens < need(provider)) return `${id} is near its token limit`;
        return undefined;
      };
      const ask = async (
        c: Candidate,
        ignoreCooldown = false,
        race?: Race,
      ): Promise<RouterReply | undefined> => {
        const { provider, model, key, id } = c;
        const effort = asked_effort ?? c.effort;
        const dead = key !== undefined && rejected.has(`${provider}:${key}`);
        const why = ignoreCooldown && !dead ? undefined : blocked(c);
        if (why) {
          problems.push(why);
          if (!dead) benched.push(c); // a rejected key never recovers by waiting
          return;
        }
        // How long a reply Groq has room for; too little, and it is skipped without spending a request.
        let allowance = cap;
        if (provider === 'groq') {
          const q = quota[id];
          const limit = q && q.until > now() ? q.tokens : (tokenLimit[id] ?? GROQ_FREE_TPM);
          const room = limit - size - 200;
          const wanted = Math.min(Math.max(GROQ_MIN_REPLY, minReply), allowance);
          if (room >= wanted) allowance = Math.min(allowance, room);
          else if (!lastResort) {
            cramped.push(c);
            return;
          } else if (room >= 1_000) allowance = Math.min(allowance, room); // a shorter reply beats a refusal
        }
        // A cancelled racer must never write over the winner's text.
        const stream = show && ((t: string) => void (race?.cancel.aborted || show(t)));
        const think = onThought && ((t: string) => void (race?.cancel.aborted || onThought(t)));
        asked++;
        let body = messages;
        // One shrink-and-retry on the same model when the request is too long for it.
        for (let round = 0; round < 2; round++) {
          if (shown) stream!('');
          think?.('');
          // Stop still aborts at once. A silent provider is dropped after the timeout; while streaming,
          // every chunk restarts it, so a long answer that keeps flowing is never cut off.
          const idle = new AbortController();
          let timer: ReturnType<typeof setTimeout> | undefined;
          const arm = () => {
            clearTimeout(timer);
            timer = setTimeout(
              () => idle.abort(new DOMException(`${id} went silent`, 'TimeoutError')),
              // A model writing a whole file may send nothing until it is done; the task's own limit bounds it.
              opts.timeoutMs ?? (quick ? REQUEST_TIMEOUT_MS.deep : REQUEST_TIMEOUT_MS[tier]),
            );
          };
          arm();
          const started = now();
          // Only the first model asked, and only when there is another: one that thinks and thinks without
          // starting its answer is dropped, so the reply does not wait minutes for nothing.
          const overthink = new AbortController();
          const patience =
            stream && provider !== 'anthropic' && asked === 1 && options > 1
              ? setTimeout(() => overthink.abort(new Skip(`${id} thought too long`)), opts.thinkMs ?? THINK_LIMIT_MS)
              : undefined;
          const stop = AbortSignal.any([idle.signal, overthink.signal, ...(race ? [race.cancel] : [])]);
          if (provider === 'anthropic') {
            try {
              const alive = () => (arm(), race?.onByte());
              return await askClaude({ ...c, effort }, body, alive, stop, { tools, signal, show: stream, think });
            } catch (e) {
              if (signal?.aborted) throw e;
              if (race?.cancel.aborted) return; // lost the race: not a failure
              if (e instanceof Anthropic.APIError) {
                const text = e.message;
                if (e.status === 413 || (e.status === 400 && TOO_BIG.test(text))) {
                  const smaller = round === 0 ? shrink(body) : undefined;
                  if (smaller) {
                    body = smaller;
                    continue;
                  }
                  e = new Skip(`${id} could not take a request this long`);
                } else if (e.status === 400 && THINKING_REJECTED.test(text) && round === 0) {
                  // An edited history can fail the thinking check: replay once without the thinking blocks.
                  body = body.map((m) => (m.native ? { ...m, native: m.native.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking') } : m));
                  continue;
                } else {
                  if (e.status === 401 && key) {
                    rejected.add(`${provider}:${key}`);
                    problems.push(rejectedNote(provider, key));
                    return;
                  }
                  if (e.status === 429) {
                    rateLimited.add(id);
                    const wait = e.headers ? backoffMs(e.headers as Headers) : undefined;
                    if (wait !== undefined) coolingUntil[id] = now() + clamp(wait);
                  }
                  e = new Error(`${id} answered ${e.status ?? 'with an error'}`);
                }
              }
              const hung = (e as Error).name === 'TimeoutError' || e instanceof Anthropic.APIConnectionTimeoutError;
              const message = hung ? `${id} did not answer in time` : (e as Error).message;
              if (!(e instanceof Skip) && (coolingUntil[id] ?? 0) <= now())
                coolingUntil[id] = now() + (hung ? HANG_COOLDOWN_MS : COOLDOWN_MS);
              console.warn(`[kairo] ${message}; trying the next model`); // dev terminal only, never the key
              problems.push(message);
              return;
            } finally {
              clearTimeout(timer);
            }
          }
          try {
            const res = await doFetch(ENDPOINTS[provider], {
              method: 'POST',
              signal: AbortSignal.any([stop, ...(signal ? [signal] : [])]),
              headers: {
                'content-type': 'application/json',
                ...(key ? { authorization: `Bearer ${key}` } : {}),
              },
              body: JSON.stringify({
                model,
                messages: body.map(({ native: _, ...m }) => forProvider(m, provider)),
                ...(tools?.length ? { tools } : {}),
                // Gemini takes much longer replies, so detailed files are not cut off at the cap.
                max_tokens: provider === 'gemini' && tier !== 'fast' && !maxTokens ? GEMINI_MAX_TOKENS : allowance,
                ...(json && (provider === 'groq' || provider === 'gemini') ? { response_format: { type: 'json_object' } } : {}),
                ...(effort && provider === 'groq' ? { reasoning_effort: effort } : {}),
                ...(effort && provider === 'openrouter' ? { reasoning: { effort } } : {}),
                ...((tier === 'fast' || asked_effort) && provider === 'gemini' ? { reasoning_effort: asked_effort ?? 'low' } : {}),
                ...(stream ? { stream: true } : {}),
              }),
            });
            count(provider, res.headers);
            if (res.ok) rateLimited.delete(id);
            noteQuota(id, res.headers);
            if (!res.ok) {
              const text = await res.text().catch(() => '');
              if (res.status === 413 || (res.status === 400 && TOO_BIG.test(text))) {
                const smaller = round === 0 ? shrink(body) : undefined;
                if (smaller) {
                  body = smaller;
                  continue;
                }
                throw new Skip(`${id} could not take a request this long`);
              }
              // A wrong or expired key stays wrong: skip every model on it until the key changes.
              if (key && (res.status === 401 || (res.status === 400 && BAD_KEY.test(text)))) {
                rejected.add(`${provider}:${key}`);
                console.warn(`[kairo] ${rejectedNote(provider, key)}`);
                problems.push(rejectedNote(provider, key));
                return;
              }
              const wait = res.status === 429 ? backoffMs(res.headers) : undefined;
              if (res.status === 429) rateLimited.add(id);
              if (wait !== undefined) coolingUntil[id] = now() + clamp(wait);
              // A 400 is our request's fault: keep the reason for the timing log.
              throw new Error(`${id} answered ${res.status}${res.status === 400 ? `: ${text.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`);
            }
            let message: Reply | undefined;
            let finish: string | undefined;
            // A provider that ignores stream: true answers plain JSON; read either.
            if (stream && res.body && /event-stream/i.test(res.headers.get('content-type') ?? '')) {
              const s = await readStream(res.body, arm, stream, json ? undefined : race?.onByte, think, () => (clearTimeout(patience), json && race?.onByte()));
              meter(provider).tokens += s.tokens;
              ({ message, finish } = s);
            } else {
              const data = await res.json();
              meter(provider).tokens += Number(data?.usage?.total_tokens) || 0;
              message = data?.choices?.[0]?.message;
              finish = data?.choices?.[0]?.finish_reason;
            }
            if (!message || (!message.content && !message.tool_calls?.length)) {
              // A thinking model that spent its whole budget on reasoning is fine; just ask the next one.
              if (message?.reasoning || message?.reasoning_content || finish === 'length')
                throw new Skip(`${id} ran out of room while thinking`);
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
              ...(finish === 'length' ? { truncated: true } : {}),
              remaining:
                Number.isFinite(left) && res.headers.has('x-ratelimit-remaining-requests')
                  ? left
                  : undefined,
            };
          } catch (e) {
            if (signal?.aborted) throw e;
            if (race?.cancel.aborted) return; // lost the race: not a failure
            const hung = (e as Error).name === 'TimeoutError';
            const slowThinker = overthink.signal.aborted;
            const message = slowThinker ? `${id} thought too long` : hung ? `${id} did not answer in time` : (e as Error).message;
            // Thinking away the whole reply wastes a minute or more: asked last for a while.
            const wasted = message.includes('ran out of room while thinking') && now() - started > SLOW_THINK_MS;
            if (slowThinker || wasted) slowUntil[id] = now() + SLOW_MS;
            if (!slowThinker && !(e instanceof Skip) && (coolingUntil[id] ?? 0) <= now())
              coolingUntil[id] = now() + (hung ? HANG_COOLDOWN_MS : COOLDOWN_MS);
            console.warn(`[kairo] ${message}; trying the next model`); // dev terminal only, never the key
            problems.push(message);
            return;
          } finally {
            clearTimeout(timer);
            clearTimeout(patience);
          }
        }
      };

      // Asks c. If its answer has not started after HEDGE_MS, asks backup() as well and keeps whichever
      // starts first. Only streamed replies are raced: background calls just take their turn.
      const hedged = (c: Candidate, backup: () => Candidate | undefined) => {
        if (!show) return ask(c);
        const sides = [new AbortController(), new AbortController()];
        let winner: number | undefined;
        const win = (side: number) => {
          if (winner !== undefined) return;
          winner = side;
          sides[1 - side].abort();
          if (side === 1) slowUntil[c.id] = now() + SLOW_MS;
        };
        return new Promise<RouterReply | undefined>((resolve, reject) => {
          let open = 0;
          let timer: ReturnType<typeof setTimeout> | undefined = undefined;
          const run = (x: Candidate, side: number) => {
            open++;
            ask(x, false, { cancel: sides[side].signal, onByte: () => win(side) }).then(
              (reply) => {
                open--;
                if (reply) win(side);
                else if (open) return; // the other side may still answer
                clearTimeout(timer);
                resolve(reply);
              },
              (e) => (clearTimeout(timer), reject(e)),
            );
          };
          run(c, 0);
          timer = setTimeout(() => {
            const next = winner === undefined ? backup() : undefined;
            if (next) run(next, 1);
          }, HEDGE_MS[tier]);
        });
      };
      // Models that recently lost a race go to the back of the line.
      const ordered = async () => {
        const list = spread(await expand(routes), routes, tier, prefer, lane);
        const slow = (c: Candidate) => Number((slowUntil[c.id] ?? 0) > now());
        return list.sort((a, b) => slow(a) - slow(b));
      };

      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt) {
          const keyed = (await expand(routes)).map((c) => c.id);
          const soonest =
            Math.min(
              ...keyed
                .filter((id) => rateLimited.has(id))
                .map((id) => coolingUntil[id] ?? Infinity),
            ) - now();
          if (!(soonest > 0 && soonest <= MAX_BUSY_WAIT_MS)) break;
          onWait?.(soonest);
          await (opts.sleep ?? sleepFor)(soonest, signal);
          problems.length = 0;
          benched.length = 0;
        }
        const list = await ordered();
        options = list.length;
        const tooBig = () => ((lastResort = true), cramped.splice(0));
        lastResort = false;
        for await (const c of candidates(list, tooBig, signal, avoid)) {
          const at = list.indexOf(c); // -1 for the local model, which has no backup
          const backup = () =>
            at < 0 ? undefined : list.slice(at + 1).find((x) => x.provider !== c.provider && !blocked(x));
          const began = now();
          const reply = await hedged(c, backup);
          opts.onAttempt?.(`${c.provider} ${c.model} ${reply ? 'answered' : (problems.at(-1) ?? 'gave nothing')} after ${((now() - began) / 1000).toFixed(1)}s (${tier})`);
          if (reply) {
            served[reply.provider] = ++answers;
            return reply;
          }
        }
      }
      // Cooldown rescue: nothing was even tried because every model was benched (a short outage, a
      // stale quota reading). One try on the model that recovers soonest beats failing the task.
      if (!asked && benched.length && !signal?.aborted) {
        const c = [...benched].sort(
          (x, y) => (coolingUntil[x.id] ?? 0) - (coolingUntil[y.id] ?? 0),
        )[0];
        const reply = await ask(c, true);
        if (reply) return reply;
      }
      throw new AllProvidersFailed(
        problems.length
          ? `Every model provider failed (${problems.join('; ')}). Check your keys in Settings or try again in a minute.`
          : 'No API key yet. Add a free Gemini, Groq, OpenRouter or NVIDIA key in Settings.',
      );
    },
  };
}
