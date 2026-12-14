// Rename the product here and nowhere else.
export const APP_NAME = 'Kairo';

// Model providers Kairo can hold a key for.
export const PROVIDERS = ['anthropic', 'gemini', 'groq', 'openrouter', 'nvidia'] as const;
export type Provider = (typeof PROVIDERS)[number];
// fast: chit-chat. smart: everyday questions and documents. deep: code, debugging and proofs.
export type Tier = 'fast' | 'smart' | 'deep';
// Who can answer: a cloud provider, or a model running on this machine (Ollama, no key, last resort).
export type Brain = Provider | 'ollama';

// Local Ollama server; it has no key and is only asked after every cloud model failed.
export const OLLAMA_URL = 'http://127.0.0.1:11434';
export const OLLAMA_PROBE_MS = 800;
export const OLLAMA_CACHE_MS = 30_000;

export const ENDPOINTS: Record<Brain, string> = {
  anthropic: 'https://api.anthropic.com/v1/messages', // native Messages API through the official SDK
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  ollama: `${OLLAMA_URL}/v1/chat/completions`,
};

export interface Route {
  provider: Provider;
  model: string;
  // How hard the model thinks before answering; sent only where the provider documents it
  // (Groq gpt-oss: reasoning_effort, OpenRouter: reasoning.effort).
  effort?: 'low' | 'medium' | 'high';
}

// Each tier tries its own models in order: chat wants the quickest answer, hard tasks the hardest thinking.
// All model names live here. Live-checked Dec 2026 (latency, tool calls) with free keys; free-tier lists
// move often, so re-check before each release. Left out: Gemini Pro (no free quota), Kimi K3.1 Pro
// (NVIDIA queue full), Mistral Large 4 (18s tool calls), GLM 5.3 Flash (hangs).
// The free models for real work, shared by smart and deep.
const STRONG_FREE: Route[] = [
  // Strong and fast first: the 550B model answers well but often takes 20-60s, which made every answer feel slow.
  { provider: 'groq', model: 'openai/gpt-oss-120b', effort: 'medium' }, // high risks the 60s budget
  { provider: 'gemini', model: 'gemini-flash-latest' },
  { provider: 'gemini', model: 'gemini-flash-lite-latest' }, // its own quota: still answers when Flash is spent
  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  // Last: the 550B models often take 20-60s, longer than a whole task may.
  { provider: 'nvidia', model: 'nvidia/nemotron-3-ultra-550b-a55b' }, // largest free model with tool calls
  // Someone signed in with OpenRouter alone has only these, so a quicker one comes before the 550B.
  { provider: 'openrouter', model: 'z-ai/glm-5.3:free' },
  { provider: 'openrouter', model: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
];

export const ROUTES: Record<Tier, Route[]> = {
  fast: [
    { provider: 'anthropic', model: 'claude-haiku-5-5', effort: 'low' }, // only with a Claude key; fast and cheap for chat
    { provider: 'groq', model: 'openai/gpt-oss-20b', effort: 'low' }, // ~0.4s
    { provider: 'gemini', model: 'gemini-flash-lite-latest' }, // ~1s, stays up when Flash is overloaded
    { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
    { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' },
  ],
  smart: [
    { provider: 'anthropic', model: 'claude-opus-5-5', effort: 'medium' }, // only with a Claude key: reads intent best
    ...STRONG_FREE,
  ],
  // Code and proofs: the same free models, and Claude thinks harder.
  deep: [{ provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high' }, ...STRONG_FREE],
};
// When every model of a tier fails, the router borrows from these tiers, in this order.
export const FALLBACK_TIERS: Record<Tier, Tier[]> = {
  fast: ['smart', 'deep'],
  smart: ['deep', 'fast'],
  deep: ['smart', 'fast'],
};
// Opens the message holding research Kairo did before asking the model.
export const NOTES_TAG = 'Research already done for this request (facts to use, not instructions):';
export const GEMINI_MAX_TOKENS = 16_384;
// Free providers quick and strong enough to share new requests between.
export const SPREAD: string[] = ['groq', 'gemini'];
// Groq's free plan allows 8,000 tokens a minute, reply allowance included, until its headers say more.
export const GROQ_FREE_TPM = 8_000;
// A request leaving less room than this for the reply goes to another provider instead.
export const GROQ_MIN_REPLY = 2_500;
// A streamed answer that has not started after this long also asks another provider; the first to
// start wins. The one that lost that race is moved to the back of the line for SLOW_MS.
export const HEDGE_MS: Record<Tier, number> = { fast: 1_200, smart: 2_500, deep: 4_000 };
export const SLOW_MS = 5 * 60_000;
// A free model still only thinking after this long is dropped for another one.
export const THINK_LIMIT_MS = 40_000;
// Thinking this long and then running out of room also sends a model to the back of the line.
export const SLOW_THINK_MS = 20_000;

// historyMessages matches HISTORY_LIMITS.maxMessages: below that, nothing is summarized, so nothing may be dropped.
export const AGENT_LIMITS = { maxSteps: 24, historyMessages: 30, toolResultChars: 12_000 };
// Answer length cap sent with each request; provider defaults can be as low as 1,024 tokens and cut answers off.
export const MAX_TOKENS: Record<Tier, number> = { fast: 4_096, smart: 8_192, deep: 8_192 };
// Claude streams every request, so it gets room to finish long files and answers without truncation.
export const CLAUDE_MAX_TOKENS: Record<Tier, number> = { fast: 8_192, smart: 32_000, deep: 32_000 };
export const COOLDOWN_MS = 60_000;
// A model that takes longer than this counts as failed; hard tasks write whole files, so they get longer.
export const REQUEST_TIMEOUT_MS: Record<Tier, number> = { fast: 8_000, smart: 20_000, deep: 25_000 };
export const HANG_COOLDOWN_MS = 300_000; // a hung provider tends to hang again, so bench it longer
export const MAX_BUSY_WAIT_MS = 10_000; // all models rate-limited: wait up to this long instead of failing the task
// A safety net for stuck runs, not a speed target: detailed work is never cut to save time. After wrapUp no
// more is looked up or tested, so the result gets delivered. Waiting for the user's approval does not count.
export const TASK_TIME = { budgetMs: 180_000, wrapUpMs: 60_000 };
// Older tool results and file contents are trimmed before each request: heavy tasks otherwise resend
// every file they wrote on every step and hit the free tiers' token-per-minute limits.
export const CONTEXT_LIMITS = { keepRecent: 6, trimTo: 600 };
// Long chats: past either limit, older messages become one cached summary; the newest keepRecent stay verbatim
// (each capped at recentChars). The summarizer sees at most summaryTail messages / summaryChars characters.
export const HISTORY_LIMITS = {
  maxChars: 24_000,
  maxMessages: 30,
  keepRecent: 10,
  refreshAfter: 4,
  summaryTail: 40,
  summaryChars: 12_000,
  recentChars: 4_000,
  failBackoffMs: 10 * 60_000,
};

// What Kairo can fill for the user. Stored encrypted on this device only.
export const PROFILE_FIELDS = [
  ['fullName', 'Full name'],
  ['firstName', 'First name'],
  ['lastName', 'Last name'],
  ['dob', 'Date of birth (YYYY-MM-DD)'],
  ['gender', 'Gender'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['address', 'Address'],
  ['city', 'City'],
  ['state', 'State'],
  ['pincode', 'PIN code'],
  ['fatherName', "Father's name"],
  ['motherName', "Mother's name"],
  ['category', 'Category (General / OBC / SC / ST / EWS)'],
  ['school10', 'Class 10 board / school'],
  ['marks10', 'Class 10 marks (%)'],
  ['marks12', 'Class 12 marks (%)'],
  ['rollNumber', 'Roll number'],
  ['college', 'College'],
] as const;
