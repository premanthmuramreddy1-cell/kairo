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
  /\b(change|make (it|the|this|them|every|all)|add|remove|delete|replace|fix|improve|redo|rename|update|use|turn|more|less|bigger|smaller|faster|slower|harder|easier|shorter|longer|too|put|give|include|want|should|better|again|colou?rs?|theme|instead|(slide|page|section|level) ?\d*|doesn'?t|not working|broken)\b/i;
// A wholly new request, or a question, is not a change to what exists.
const FRESH = /\b(another|a new|brand new|from scratch)\b|\b(ppt|presentation|deck|pdf|document|website|game|app)\s+(on|about|for)\b|^\s*(what|who|why|how|when|where|explain|tell me)\b/i;

// Not about the thing just made, whatever its words: thanks, or another errand.
const OTHER = /^\s*(thanks?( you)?|thank u|ok(ay)?|cool|nice|great|good|awesome|hi|hello|hey)[\s.!]*$|\b(remind me|send (it|this|that)|whatsapp|e-?mail|watch (this|the) (page|site)|calendar)\b/i;
const ASKING = /\?\s*$|^\s*(is|are|was|were|does|do|did|which|who|can you (tell|explain)|could you (tell|explain))\b/i;

// `justMade`: the reply right before this one made the thing, so any short instruction is about it.
export function isChange(request: string, justMade = false): boolean {
  const text = request.trim();
  if (text.length > 600 || text.includes('<untrusted_content') || FRESH.test(text) || OTHER.test(text)) return false;
  return CHANGE.test(text) || (justMade && text.length <= 300 && !ASKING.test(text));
}

// "it", "that": the request points back at the conversation.
export const refersBack = (request: string): boolean => /\b(it|this|that|these|those|them|above|same topic|previous)\b/i.test(request);

// What is inside the thing made, so follow-up questions and changes are answered from it, not guessed.
export function describeMade(recipe: Recipe): string {
  if ('dir' in recipe) {
    const site = recipe.kind === 'site' ? `\n${JSON.stringify(recipe.site)}` : '';
    return `A ${recipe.kind} called "${recipe.name}", saved in ${recipe.dir}${site}`.slice(0, 6_000);
  }
  return `A ${recipe.kind === 'deck' ? 'slide deck' : 'document'}: ${JSON.stringify(recipe.args, (k, v) => (k === 'url' || k === 'credit' ? undefined : v))}`.slice(0, 6_000);
}
