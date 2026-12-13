// "Make the enemies faster", "change slide 3": the thing already made is changed in place, from the recipe
// saved beside it, instead of being guessed at again from the chat.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Recipe =
  | { kind: 'deck' | 'pdf' | 'word'; args: Record<string, unknown> }
  | { kind: 'game' | 'app'; name: string; dir: string }
  | { kind: 'site'; name: string; dir: string; site: Record<string, unknown> };

const FILE = '.kairo-recipe.json';

export function saveRecipe(outDir: string, recipe: Recipe): void {
  try {
    writeFileSync(join(outDir, FILE), JSON.stringify(recipe));
  } catch {
    // without it a follow-up simply takes the usual path
  }
}

export function loadRecipe(outDir: string): Recipe | undefined {
  try {
    const recipe = JSON.parse(readFileSync(join(outDir, FILE), 'utf8')) as Recipe;
    return 'dir' in recipe && !existsSync(recipe.dir) ? undefined : recipe;
  } catch {
    return undefined;
  }
}

const CHANGE =
  /\b(change|make (it|the|this|them|every|all)|add|remove|delete|replace|fix|improve|redo|rename|update|use|turn|more|less|bigger|smaller|faster|slower|harder|easier|shorter|longer|colou?rs?|theme|instead|(slide|page|section|level) ?\d*|doesn'?t|not working|broken)\b/i;
// A wholly new request, or a question, is not a change to what exists.
const FRESH = /\b(another|a new|brand new|from scratch)\b|\b(ppt|presentation|deck|pdf|document|website|game|app)\s+(on|about|for)\b|^\s*(what|who|why|how|when|where|explain|tell me)\b/i;

export function isChange(request: string): boolean {
  const text = request.trim();
  return text.length <= 600 && !text.includes('<untrusted_content') && !FRESH.test(text) && CHANGE.test(text);
}
