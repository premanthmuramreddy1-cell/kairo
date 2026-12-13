// Finds a due date in a message on this computer: no model, no network, nothing leaves the machine.
import type { TaskKind } from './whatsapp.js';

const KINDS: [TaskKind, RegExp][] = [
  ['exam', /\b(exam|test|quiz|viva|midterm|mid[- ]?sem|end[- ]?sem|practical)\b/i],
  ['payment', /\b(fee|fees|payment|pay|rent|bill|dues)\b/i],
  ['submission', /\b(submit|submission|assignment|deadline|due|record|report|project|apply|application|register|registration|upload|last date)\b/i],
  ['meeting', /\b(meeting|meet|class|call|seminar|interview|orientation|session)\b/i],
  ['event', /\b(event|fest|hackathon|trip|holiday|workshop|competition)\b/i],
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const pad = (n: number) => String(n).padStart(2, '0');

function day(text: string, sent: Date): Date | undefined {
  const t = text.toLowerCase();
  const at = (y: number, m: number, d: number) => {
    const date = new Date(y, m, d);
    return date.getMonth() === m && date.getDate() === d ? date : undefined;
  };
  // A named day with no year is the next one: "5 Jan" said in December means next January.
  const soon = (m: number, d: number, year?: number) => {
    if (year) return at(year < 100 ? 2000 + year : year, m, d);
    const here = at(sent.getFullYear(), m, d);
    return here && here.getTime() < sent.getTime() - 2 * 86_400_000 ? at(sent.getFullYear() + 1, m, d) : here;
  };
  let m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH}\\b,?\\s*(\\d{4})?`));
  if (m) return soon(MONTHS.indexOf(m[2].slice(0, 3)), Number(m[1]), m[3] ? Number(m[3]) : undefined);
  m = t.match(new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b,?\\s*(\\d{4})?`));
  if (m) return soon(MONTHS.indexOf(m[1].slice(0, 3)), Number(m[2]), m[3] ? Number(m[3]) : undefined);
  m = t.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/) ?? t.match(/\b(?:on|by|before|date|due)\s*:?\s*(\d{1,2})[/](\d{1,2})\b/);
  if (m && Number(m[2]) <= 12) return soon(Number(m[2]) - 1, Number(m[1]), m[3] ? Number(m[3]) : undefined);
  const plus = (n: number) => new Date(sent.getFullYear(), sent.getMonth(), sent.getDate() + n);
  if (/\bday after tomorrow\b/.test(t)) return plus(2);
  if (/\b(tomorrow|tmrw|tmr)\b/.test(t)) return plus(1);
  if (/\b(today|tonight)\b/.test(t)) return plus(0);
  m = t.match(new RegExp(`\\b(next\\s+)?(${DAYS.join('|')})\\b`));
  if (m) {
    const ahead = (DAYS.indexOf(m[2]) - sent.getDay() + 7) % 7 || 7;
    return plus(ahead);
  }
  m = t.match(/\b(?:on|by|before|last date(?: is)?|due(?: on)?)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/);
  if (m) {
    const n = Number(m[1]);
    return n >= sent.getDate() ? at(sent.getFullYear(), sent.getMonth(), n) : at(sent.getFullYear(), sent.getMonth() + 1, n);
  }
}

function time(text: string): string {
  const m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i) ?? text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (!m) return '';
  let hour = Number(m[1]);
  if (m[3]) hour = (hour % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  return hour < 24 ? `T${pad(hour)}:${pad(Number(m[2] ?? 0))}` : '';
}

// The date a message sets for something to be done or attended, in the same form the sorter uses.
export function findDue(text: string, sentAt: number): { due: string; kind: TaskKind } | undefined {
  const kind = KINDS.find(([, words]) => words.test(text))?.[0];
  if (!kind) return;
  const sent = new Date(sentAt);
  const date = day(text, sent);
  if (!date) return;
  const gap = (date.getTime() - sentAt) / 86_400_000;
  if (gap < -1.5 || gap > 366) return;
  return { due: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}${time(text)}`, kind };
}
