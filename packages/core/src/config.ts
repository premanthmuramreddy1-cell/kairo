// Rename the product here and nowhere else.
export const APP_NAME = 'Kairo';

// Model providers Kairo can hold a key for, in fallback order.
export const PROVIDERS = ['gemini', 'groq', 'openrouter'] as const;
export type Provider = (typeof PROVIDERS)[number];
export type Tier = 'fast' | 'smart';

// All model names live here so they can change without code changes.
// Checked Dec 2026: Groq retired Llama (Aug 2026) for gpt-oss; Gemini exposes -latest aliases.
// Free-tier lists move often: re-check before each beta release.
export const MODELS: Record<Provider, { url: string; fast: string; smart: string }> = {
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    fast: 'gemini-flash-latest',
    smart: 'gemini-flash-latest',
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    fast: 'openai/gpt-oss-20b',
    smart: 'openai/gpt-oss-120b',
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    fast: 'openai/gpt-oss-20b:free',
    smart: 'openai/gpt-oss-120b:free',
  },
};

export const AGENT_LIMITS = { maxSteps: 24, historyMessages: 16, toolResultChars: 12_000 };
export const COOLDOWN_MS = 60_000;
