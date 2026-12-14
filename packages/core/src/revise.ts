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

// "make a super mario game" right after a deck asks for a new thing, not a different deck.
const THING = '(ppt|pptx|presentation|deck|pdf|document|doc|report|spreadsheet|website|web ?site|web ?page|landing page|portfolio|site|game|app|dashboard|calculator|tracker)s?\\b';
// With or without "a": "make super mario game", "a pdf on tides". Never "make the game harder".
const NEW_THING = new RegExp(
  `\\b(make|create|build|generate|write|design|code|develop|give|want|need)\\b(\\s+(me|us))?\\s+(?!(the|this|that|these|it|its|my|our|them)\\b)([\\w'-]+\\s+){0,5}?${THING}|^\\s*((now|also|and|then)\\s+)*(a|an)\\s+([\\w'-]+\\s+){0,4}?${THING}`,
  'i',
);
const KIND_WORDS: [RegExp, Recipe['kind'][]][] = [
  [/\bgame\b/i, ['game']],
  [/\b(website|web ?site|landing page|portfolio)\b/i, ['site']],
  [/\b(ppt|pptx|presentation|deck|slideshow)\b/i, ['deck']],
  [/\b(pdf)\b/i, ['pdf']],
];
// Editing words, or "like a game", keep the request about what exists even when another kind is named.
const EDITS = /^\s*(please\s+)?(add|put|include|mention|insert|change|update|fix|remove|delete|turn|convert)\b|\b(like|as) an? |\b(it|this|the (ppt|deck|pdf|game|site|website|app))\b/i;

// Asking for something new: by its wording, or by naming a different kind of thing from the one made.
export function asksNew(request: string, made?: Recipe['kind']): boolean {
  const text = request.trim();
  if (disappointed(text)) return false; // "make a better ppt" is about the one just made
  if (NEW_THING.test(text)) return true;
  return Boolean(made) && !EDITS.test(text) && KIND_WORDS.some(([word, kinds]) => word.test(text) && !kinds.includes(made!));
}

// `justMade`: the reply right before this one made the thing, so any short instruction is about it.
export function isChange(request: string, justMade = false): boolean {
  const text = request.trim();
  if (text.length > 600 || text.includes('<untrusted_content') || FRESH.test(text) || OTHER.test(text)) return false;
  if (asksNew(text)) return false;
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

// "this is mid", "make it better", "1/10": they were let down, and a small patch will not do.
export const disappointed = (request: string): boolean =>
  /\b(better|improve\w*|redo|upgrade|worst|awful|terrible|trash|not (good|great|enough|impressive|upto|up to)|more (detail\w*|info\w*|depth|impressive|exciting)|\d{1,2} ?\/ ?10)\b|\b(this|that|it)('s| is| looks)? (so |really |very )?(bad|boring|ugly|mid|ass|basic|plain|weak)\b/i.test(request);

// A change that names one small thing is made to that thing only.
const NARROW = /\b(theme|colou?rs?|dark(er)?|light(er)?|background|font|rename|title|typo|spelling|slide ?\d+|page ?\d+|section ?\d+)\b/i;
export const wantsMore = (request: string): boolean => disappointed(request) || !NARROW.test(request);
