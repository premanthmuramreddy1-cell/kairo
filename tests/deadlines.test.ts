import { describe, expect, it } from 'vitest';
import { gatherDeadlines, validDue, type WaItem } from '@kairo/core';
import { groupDeadlines, timeLabel } from '../packages/ui/src/deadlines.ts';

const NOW = new Date(2026, 11, 5, 12, 0).getTime(); // Sat 5 Dec 2026, noon
const wa = (id: string, due: string | undefined, extra: Partial<WaItem> = {}): WaItem => ({
  id,
  chat: 'CS Batch',
  from: 'Rep',
  group: true,
  text: 'Lab record Monday',
  at: NOW - 1000,
  important: true,
  why: 'submit lab record',
  due,
  ...extra,
});

describe('gatherDeadlines', () => {
  it('merges WhatsApp, calendar and reminders, soonest first, from the start of today', () => {
    const out = gatherDeadlines({
      now: NOW,
      whatsapp: [wa('a', '2026-12-07'), wa('b', '2026-12-05T09:00', { why: 'class moved to 9am' })],
      events: [
        {
          id: 'e1',
          summary: 'DBMS exam',
          start: { dateTime: new Date(2026, 11, 6, 10).toISOString() },
          htmlLink: 'https://calendar.google.com/e1',
          location: 'Hall B',
        },
        { id: 'e2', summary: 'Holiday', start: { date: '2026-12-25' } },
      ],
      reminders: [{ id: 'r1', text: 'Return books', at: NOW + 3600_000 }],
    });
    expect(out.map((d) => [d.source, d.title])).toEqual([
      ['whatsapp', 'class moved to 9am'], // earlier today still shows
      ['reminder', 'Return books'],
      ['calendar', 'DBMS exam'],
      ['whatsapp', 'submit lab record'],
      ['calendar', 'Holiday'],
    ]);
    expect(out[2]).toMatchObject({
      detail: 'Hall B',
      url: 'https://calendar.google.com/e1',
      allDay: false,
    });
    expect(out[3]).toMatchObject({
      allDay: true,
      detail: 'CS Batch',
      at: new Date(2026, 11, 7).getTime(),
    });
  });

  it('leaves out what is not a deadline, already past, too far ahead, or cancelled', () => {
    const out = gatherDeadlines({
      now: NOW,
      whatsapp: [
        wa('no-date', undefined),
        wa('not-important', '2026-12-08', { important: false }),
        wa('yesterday', '2026-12-04'),
        wa('far', '2027-02-01'),
      ],
      events: [
        { id: 'c', summary: 'Cancelled class', status: 'cancelled', start: { date: '2026-12-08' } },
        { id: 'n', summary: 'No start' },
      ],
      reminders: [],
    });
    expect(out).toEqual([]);
  });

  it('shows an edited WhatsApp message once, with its new date', () => {
    const out = gatherDeadlines({
      now: NOW,
      whatsapp: [
        wa('j:1:edit', '2026-12-09', { why: 'viva moved to Wednesday' }),
        wa('j:1', '2026-12-08'),
      ],
      events: [],
      reminders: [],
    });
    expect(out.map((d) => d.title)).toEqual(['viva moved to Wednesday']);
  });

  it('drops the original date when the message was edited to remove it', () => {
    const out = gatherDeadlines({
      now: NOW,
      whatsapp: [wa('j:2:edit', undefined, { important: false, text: 'Exam cancelled' }), wa('j:2', '2026-12-11')],
      events: [],
      reminders: [],
    });
    expect(out).toEqual([]);
  });

  it('keeps an all-day event that started before today but is still running', () => {
    const [d] = gatherDeadlines({
      now: NOW,
      whatsapp: [],
      events: [{ id: 'fest', summary: 'Tech fest', start: { date: '2026-12-04' }, end: { date: '2026-12-07' }, location: 'Main ground' }],
      reminders: [],
    });
    expect(d).toMatchObject({ title: 'Tech fest', allDay: true, at: new Date(2026, 11, 5).getTime() });
    expect(d.detail).toBe(`Until ${new Date(2026, 11, 6).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · Main ground`);
  });

  it('never links a calendar item to a non-https address', () => {
    const [d] = gatherDeadlines({
      now: NOW,
      whatsapp: [],
      events: [
        { id: 'x', summary: 'x', start: { date: '2026-12-06' }, htmlLink: 'javascript:alert(1)' },
      ],
      reminders: [],
    });
    expect(d.url).toBeUndefined();
  });
});

describe('validDue', () => {
  it('keeps real dates and times and drops anything else', () => {
    expect(validDue('2026-12-07')).toBe('2026-12-07');
    expect(validDue('2026-12-07T09:30')).toBe('2026-12-07T09:30');
    for (const bad of ['2026-02-30', '2026-12-07T25:00', 'Friday', '07-12-2026', '', 42, null])
      expect(validDue(bad)).toBeUndefined();
  });
});

describe('Coming up grouping', () => {
  it('heads days Today, Tomorrow, then the date, and marks passed times today', () => {
    const items = gatherDeadlines({
      now: NOW,
      whatsapp: [
        wa('a', '2026-12-05T09:00'),
        wa('b', '2026-12-05T18:00'),
        wa('c', '2026-12-06'),
        wa('d', '2026-12-09'),
      ],
      events: [],
      reminders: [],
    });
    const groups = groupDeadlines(items, NOW);
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ['Today', 2],
      ['Tomorrow', 1],
      [
        new Date(2026, 11, 9).toLocaleDateString(undefined, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
        }),
        1,
      ],
    ]);
    expect(groups[0].items.map((d) => d.passed)).toEqual([true, false]);
    expect(groups[1].items[0].passed).toBe(false); // all-day items never show as passed
    expect(timeLabel(groups[1].items[0])).toBe('All day');
  });
});

describe('WhatsApp tasks: files and the plan', () => {
  it('attaches the PDF the same person sent just before "submit by…", and works out when to start', async () => {
    const { planTasks } = await import('@kairo/core');
    const file = { name: 'DBMS Project.pdf', path: '/out/WhatsApp/Ravi/DBMS Project.pdf', size: 10 };
    const items = gatherDeadlines({
      now: NOW,
      whatsapp: [
        wa('submit', '2026-12-12', { chat: 'Ravi', from: 'Ravi', group: false, kind: 'submission', work: 4, why: 'submit DBMS project', at: NOW - 60_000 }),
        wa('pdf', undefined, { chat: 'Ravi', from: 'Ravi', group: false, important: false, text: '[file: DBMS Project.pdf]', file, at: NOW - 120_000 }),
        wa('other', undefined, { chat: 'Ravi', from: 'Someone else', important: false, file: { ...file, name: 'x.pdf', path: '/x' }, at: NOW - 90_000 }),
        wa('old', undefined, { chat: 'Ravi', from: 'Ravi', important: false, file: { ...file, name: 'old.pdf', path: '/old' }, at: NOW - 86_400_000 }),
        wa('exam', '2026-12-08', { kind: 'exam', why: 'DBMS exam' }), // no work given: 3 days for an exam
        wa('fee', '2026-12-07', { kind: 'payment', why: 'pay fee' }), // no work: not in the plan
      ],
      events: [],
      reminders: [],
    });
    const submit = items.find((d) => d.title === 'submit DBMS project')!;
    expect(submit.files).toEqual([{ name: 'DBMS Project.pdf', path: '/out/WhatsApp/Ravi/DBMS Project.pdf' }]);
    expect(submit.startBy).toBe(new Date(2026, 11, 8).getTime());
    expect(planTasks(items).map((d) => [d.title, new Date(d.startBy!).getDate()])).toEqual([
      ['DBMS exam', 5], // 8th minus 3 days is the 5th, today
      ['submit DBMS project', 8],
    ]);
  });
});
