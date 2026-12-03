// Rename the product here and nowhere else.
export const APP_NAME = 'Kairo';

// Model providers Kairo can hold a key for. Model names arrive with the router in Phase 1.
export const PROVIDERS = ['gemini', 'groq', 'openrouter'] as const;
export type Provider = (typeof PROVIDERS)[number];
