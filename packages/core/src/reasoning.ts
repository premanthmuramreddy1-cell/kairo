// Sums, word problems and logic puzzles: questions that are wrong unless the working is actually done.
const EXPRESSION = /\d\s*(?:[-+*/^×÷=]|\*\*)\s*\d|\d\s*%\s*of\b|\d\s*!/i;
const CALCULATING =
  /\b(calculate|compute|solve|evaluate|simplify|average|mean of|median|ratio|proportion|percent(age)?|interest|profit|loss|discount|speed|distance|area|volume|perimeter|total|sum|difference|product|remainder|divisible|prime|lcm|hcf|gcd|probability|odds|factorial|square root|sqrt|derivative|integral|equation|how (much|many|old|long|far|fast|tall)|what is left|cost|price|km\/?h|mph)\b/i;
const PUZZLING =
  /\b(riddle|puzzle|brain ?teaser|logic(al)? (question|problem|puzzle|reasoning)|syllogism|who is (lying|telling the truth|the (liar|culprit|thief))|what comes next|next (number|term)|how many (ways|paths|arrangements)|number of (ways|paths|arrangements)|permutations?|combinations?|sudoku|n[- ]queens|shortest path)\b|\bif all \w+ are\b/i;
// "Find the minimum number of moves and prove it": checked by searching small cases with code.
const PROOF = /\b(prove|proof|rigorous(ly)?|show that|(minimum|maximum|smallest|largest|least|fewest) (possible )?(number|value|moves?|steps?|operations?))\b/i;
const MAKING = /\b(ppt|pptx|presentation|slides?|deck|pdf|document|report|essay|website|web ?page|app|game)\b/i;

export type Working = 'calculate' | 'reason';

export function needsWorking(request: string): Working | undefined {
  const text = request.trim();
  if (!text || text.length > 6_000 || text.includes('<untrusted_content') || MAKING.test(text)) return undefined;
  const numbers = text.match(/\d+(?:[.,]\d+)*/g)?.length ?? 0;
  if (EXPRESSION.test(text) || (numbers > 0 && CALCULATING.test(text)) || (numbers > 1 && /\?\s*$/.test(text))) return 'calculate';
  if (PROOF.test(text) && numbers) return 'calculate';
  return PUZZLING.test(text) ? (numbers ? 'calculate' : 'reason') : undefined;
}

export const WORKING_RULES = `

This question needs careful working. It may be a trap: the thing asked for may be impossible or a premise may be false. Before constructing anything, test that the goal can be reached at all: ask what the very last move would need to look like, look for an invariant, and search small cases exhaustively with run_code. If it cannot be done, say so plainly and prove that; never invent a construction. Restate to yourself exactly what is given and what is asked, including units. For any arithmetic use the calculate tool (or run_code with python for searching, counting or many steps) and use its output; never calculate in your head. For logic, go through the cases and test your answer against every condition before giving it. Reply with the answer first, then the working in a few short steps.`;
