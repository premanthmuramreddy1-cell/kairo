// Next-word suggestions for the composer: a small word n-gram model, local and instant (no model call
// per keystroke). It learns from what this user sends and starts from phrases people often ask Kairo.
const STORE_KEY = 'kairo-predict-v1';
const MAX_LEARNED = 400; // messages kept for learning
const SEED = [
  'explain how this works step by step',
  'explain the difference between',
  'make a presentation on',
  'make a pdf report on',
  'make a document about',
  'make a spreadsheet to track',
  'build a website for',
  'build a game where the player',
  'write a python script that',
  'what is the difference between',
  'what is the best way to',
  'how does it work',
  'how do i fix this error',
  'help me study for my exam',
  'summarize this in simple words',
  'give me a detailed explanation of',
  'tell me everything about',
  'fill this form for me',
  'remind me to',
  'research the latest news about',
  'compare the pros and cons of',
  'can you help me with',
];

const words = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];

export interface Model {
  uni: Map<string, number>;
  bi: Map<string, Map<string, number>>;
  tri: Map<string, Map<string, number>>;
}

export function buildModel(sentences: string[]): Model {
  const m: Model = { uni: new Map(), bi: new Map(), tri: new Map() };
  const bump = (map: Map<string, Map<string, number>>, k: string, w: string) => {
    const row = map.get(k) ?? new Map<string, number>();
    row.set(w, (row.get(w) ?? 0) + 1);
    map.set(k, row);
  };
  for (const s of sentences) {
    const ws = words(s);
    ws.forEach((w, i) => {
      m.uni.set(w, (m.uni.get(w) ?? 0) + 1);
      if (i >= 1) bump(m.bi, ws[i - 1], w);
      if (i >= 2) bump(m.tri, `${ws[i - 2]} ${ws[i - 1]}`, w);
    });
  }
  return m;
}

const best = (row: Map<string, number> | undefined, prefix = '') => {
  let pick = '';
  let top = 0;
  for (const [w, n] of row ?? [])
    if (w.startsWith(prefix) && w !== prefix && n > top) [pick, top] = [w, n];
  return pick;
};

// The text to show after the caret, or '' when there is no confident guess.
export function suggest(m: Model, text: string): string {
  if (!text.trim() || text.length > 300 || /\n/.test(text)) return '';
  const endsWord = !/\s$/.test(text);
  const ws = words(text);
  if (!ws.length) return '';
  if (endsWord) {
    const prefix = ws[ws.length - 1];
    if (prefix.length < 2 || !/[a-z0-9']$/i.test(text)) return '';
    const before = ws.slice(0, -1);
    const word =
      (before.length >= 2 && best(m.tri.get(`${before.at(-2)} ${before.at(-1)}`), prefix)) ||
      (before.length >= 1 && best(m.bi.get(before.at(-1)!), prefix)) ||
      best(m.uni, prefix);
    return word ? word.slice(prefix.length) : '';
  }
  const next =
    (ws.length >= 2 && best(m.tri.get(`${ws.at(-2)} ${ws.at(-1)}`))) || best(m.bi.get(ws.at(-1)!));
  return next;
}

function learned(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [];
  } catch {
    return []; // a damaged store just means starting from the seed phrases
  }
}

let cached: Model | undefined;
export function model(): Model {
  return (cached ??= buildModel([...SEED, ...learned()]));
}

// Called with each message the user sends; long pastes and secrets-looking strings are not kept.
export function learn(text: string) {
  const t = text.trim();
  if (!t || t.length > 400 || /\b(sk|gsk|nvapi|AIza)[-_A-Za-z0-9]{12,}/.test(t)) return;
  const list = [...learned(), t].slice(-MAX_LEARNED);
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
  } catch {
    return; // storage full or blocked: suggestions still work from what is already learned
  }
  cached = undefined;
}
