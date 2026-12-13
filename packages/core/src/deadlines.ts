import type { Reminder } from './radar.js';
import type { TaskKind, WaItem } from './whatsapp.js';

// What is coming up, from every place Kairo knows about, for the panel on the right.
export interface Deadline {
  id: string;
  title: string;
  at: number; // ms; an all-day item is local midnight of its day
  allDay: boolean;
  source: 'whatsapp' | 'calendar' | 'reminder';
  detail?: string; // WhatsApp chat, calendar place
  message?: string; // WhatsApp only: the message itself
  url?: string; // calendar event link
  kind?: TaskKind; // WhatsApp only: what the message asks for
  work?: number; // days of work it needs
  startBy?: number; // ms, local midnight: when to begin so it is done in time (only when there is work)
  files?: { name: string; path: string }[]; // the PDF or picture sent with it
}
// The parts of a Google Calendar event this reads.
export interface CalendarEvent {
  id?: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  status?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
}

export const DEADLINE_DAYS = 30;

const localDay = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).getTime();
};
const startOfDay = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
// Local midnight `n` calendar days before `ms` (a day is 23 or 25 hours across a clock change).
const daysBefore = (ms: number, n: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime();
};
// Days of work when the sorter gave none.
const WORK: Record<TaskKind, number> = { submission: 2, exam: 3, payment: 0, meeting: 0, event: 0, other: 1 };
const FILE_WINDOW = 6 * 3_600_000; // a file sent up to 6 hours before "submit by…" belongs to it

// Today (even if the hour has passed) up to DEADLINE_DAYS ahead, soonest first.
export function gatherDeadlines(input: {
  whatsapp: WaItem[];
  events: CalendarEvent[];
  reminders: Reminder[];
  now: number;
}): Deadline[] {
  const from = startOfDay(input.now);
  const to = from + (DEADLINE_DAYS + 1) * 86_400_000;
  const out: Deadline[] = [];
  const seen = new Set<string>();
  const withFiles = input.whatsapp.filter((m) => m.file);
  // The file in the message itself, then files the same person sent in that chat shortly before it.
  const filesFor = (m: WaItem) =>
    withFiles
      .filter((f) => f === m || (f.chat === m.chat && f.from === m.from && f.at <= m.at && f.at >= m.at - FILE_WINDOW))
      .sort((a, b) => b.at - a.at)
      .slice(0, 3)
      .map((f) => ({ name: f.file!.name, path: f.file!.path }));
  // The inbox is newest first, so an edit (id ":edit") is met before its original and decides,
  // even when the edit removed the date ("exam cancelled").
  for (const m of input.whatsapp) {
    const base = m.id.replace(/:edit$/, '');
    if (seen.has(base)) continue;
    seen.add(base);
    if (!m.important || !m.due) continue;
    const allDay = !m.due.includes('T');
    const at = allDay ? localDay(m.due) : new Date(m.due).getTime();
    const work = m.work ?? (m.kind ? WORK[m.kind] : 0);
    const files = filesFor(m);
    out.push({
      id: `wa:${base}`,
      title: m.why?.trim() || m.text.slice(0, 80),
      at,
      allDay,
      source: 'whatsapp',
      detail: m.chat,
      message: m.text.slice(0, 1_000),
      ...(m.kind ? { kind: m.kind } : {}),
      ...(work > 0 ? { work, startBy: Math.max(from, daysBefore(at, work)) } : {}),
      ...(files.length ? { files } : {}),
    });
  }
  for (const e of input.events) {
    if (e.status === 'cancelled' || !(e.start?.date || e.start?.dateTime)) continue;
    let allDay = !e.start.dateTime;
    let at = allDay ? localDay(e.start.date!) : new Date(e.start.dateTime!).getTime();
    let detail = e.location || undefined;
    // Started before today but still running (a 3-day fest, an overnight event): shown under Today.
    const end = e.end?.dateTime ? new Date(e.end.dateTime).getTime() : e.end?.date ? localDay(e.end.date) : NaN;
    if (at < from && end > from) {
      const last = new Date(e.end?.date ? end - 86_400_000 : end);
      const until = `Until ${last.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
      at = from;
      allDay = true;
      detail = detail ? `${until} · ${detail}` : until;
    }
    out.push({
      id: `cal:${e.id ?? e.htmlLink ?? e.summary}`,
      title: e.summary?.trim() || '(No title)',
      at,
      allDay,
      source: 'calendar',
      detail,
      url: e.htmlLink?.startsWith('https://') ? e.htmlLink : undefined,
    });
  }
  for (const r of input.reminders)
    out.push({ id: `rem:${r.id}`, title: r.text, at: r.at, allDay: false, source: 'reminder' });
  return out
    .filter((d) => Number.isFinite(d.at) && d.at >= from && d.at < to)
    .sort((a, b) => a.at - b.at || a.title.localeCompare(b.title));
}

// The to-do order: what needs work, soonest start first; on a tie, the nearer deadline.
// Dated items with no work (a payment, a class) are left to the calendar list.
export function planTasks(items: Deadline[]): Deadline[] {
  return items
    .filter((d) => d.startBy !== undefined)
    .sort((a, b) => a.startBy! - b.startBy! || a.at - b.at || (b.work ?? 0) - (a.work ?? 0));
}
