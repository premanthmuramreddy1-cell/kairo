import { describe, expect, it, vi } from 'vitest';
import { classifyWith, findDue, redactNumbers } from '@kairo/core';

const sent = new Date(2026, 11, 14, 10, 0).getTime(); // Monday 14 December 2026

describe('finding a date on this computer', () => {
  it.each([
    ['submit the DBMS project by 18 Dec', '2026-12-18', 'submission'],
    ['Mid sem exam on January 5th', '2027-01-05', 'exam'],
    ['fee last date is 20th, fine after', '2026-12-20', 'payment'],
    ['class tomorrow at 9:30 am', '2026-12-15T09:30', 'meeting'],
    ['hackathon registration closes Friday 5pm', '2026-12-18T17:00', 'submission'],
    ['viva 16/12/2026', '2026-12-16', 'exam'],
  ])('reads "%s"', (text, due, kind) => expect(findDue(text, sent)).toEqual({ due, kind }));

  it.each(['happy birthday tomorrow!', 'did you submit it?', 'exam went well', 'call me', 'the report on 31 Feb'])(
    'finds nothing in "%s"',
    (text) => expect(findDue(text, sent)).toBeUndefined(),
  );
});

describe('what leaves the computer', () => {
  it('never sends codes or passwords, and removes phone numbers', async () => {
    const chat = vi.fn(async (_system: string, _user: string) => '[{"id":"b","important":false,"why":"x"}]');
    const item = (id: string, text: string) => ({ id, chat: 'Ravi (+919876543210)', from: 'Ravi (+919876543210)', group: false, text, at: sent });
    const out = await classifyWith(chat)([item('a', 'Your OTP is 482913'), item('b', 'ring me on +91 98765 43210')]);
    const payload = chat.mock.calls[0][1];
    expect(payload).not.toContain('482913');
    expect(payload).not.toMatch(/98765|9876543210/);
    expect(out.map((v) => v.id).sort()).toEqual(['a', 'b']);
    expect(redactNumbers('pay 500 by 2026')).toBe('pay 500 by 2026');
  });
});
