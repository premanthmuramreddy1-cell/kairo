import type { Provider } from '@kairo/core';

// Each provider's keys start their own way, so one box can take any of them, or several at once.
const SHAPES: [RegExp, Provider][] = [
  [/^sk-ant-[\w-]{20,}$/, 'anthropic'],
  [/^sk-or-[\w-]{20,}$/, 'openrouter'],
  [/^gsk_\w{20,}$/, 'groq'],
  [/^AIza[\w-]{30,}$/, 'gemini'],
  [/^nvapi-[\w-]{20,}$/, 'nvidia'],
];

export function sortKeys(pasted: string): { found: Partial<Record<Provider, string>>; unknown: number } {
  const found: Partial<Record<Provider, string>> = {};
  let unknown = 0;
  // Pieces may arrive with labels or quotes around them ("GROQ_API_KEY=gsk_…").
  for (const piece of pasted.split(/[\s,;"'`=]+/)) {
    if (piece.length < 20) continue;
    const hit = SHAPES.find(([shape]) => shape.test(piece));
    if (!hit) unknown++;
    else found[hit[1]] = found[hit[1]] ? `${found[hit[1]]}\n${piece}` : piece;
  }
  return { found, unknown };
}
