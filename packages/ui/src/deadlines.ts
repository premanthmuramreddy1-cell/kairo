import type { Deadline } from '@kairo/core';

const DAY = 86_400_000;
const startOfDay = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

// "Today", "Tomorrow", then "Mon 8 Dec"; the panel lists each day under its own heading.
export function dayLabel(at: number, now: number) {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return new Date(at).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function timeLabel(d: Pick<Deadline, 'at' | 'allDay'>) {
  return d.allDay
    ? 'All day'
    : new Date(d.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// Items come soonest first; consecutive items on one day share a heading.
export function groupDeadlines(items: Deadline[], now: number) {
  const groups: { label: string; items: (Deadline & { passed: boolean })[] }[] = [];
  for (const d of items) {
    const label = dayLabel(d.at, now);
    if (groups.at(-1)?.label !== label) groups.push({ label, items: [] });
    groups.at(-1)!.items.push({ ...d, passed: !d.allDay && d.at < now });
  }
  return groups;
}

// "Start today" when the start day has come (or passed), else the day to begin.
export function startLabel(startBy: number, now: number) {
  const days = Math.round((startOfDay(startBy) - startOfDay(now)) / DAY);
  if (days <= 0) return 'Start today';
  if (days === 1) return 'Start tomorrow';
  return `Start ${dayLabel(startBy, now)}`;
}

// What Kairo is asked when the user taps "Make a plan": the tasks in order, with dates and files.
export function planPrompt(tasks: Deadline[], now: number) {
  const lines = tasks.map(
    (d, i) =>
      `${i + 1}. ${d.title} — due ${dayLabel(d.at, now)}${d.allDay ? '' : ` ${timeLabel(d)}`}, about ${d.work} day${d.work === 1 ? '' : 's'} of work, ${startLabel(d.startBy!, now).toLowerCase()}` +
      (d.files?.length ? ` (file: ${d.files.map((f) => f.name).join(', ')})` : ''),
  );
  return (
    'Make me a day-by-day plan to finish these on time. Put the most urgent first, split big ones into steps, ' +
    'and tell me what to do today:\n' +
    lines.join('\n')
  );
}

export const SOURCE_LABEL: Record<Deadline['source'], string> = {
  whatsapp: 'WhatsApp',
  calendar: 'Calendar',
  reminder: 'Reminder',
};
