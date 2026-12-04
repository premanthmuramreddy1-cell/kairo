import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createRoutines, Deferred, nextRun, parseRoutine, TOOLS, type Schedule } from '@kairo/core';
import { tempDir, testCipher, toolCtx } from './helpers';

// Local-time helper so the expectations do not depend on the machine's time zone.
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

describe('Autopilot Routines: parseRoutine', () => {
  it.each([
    ['every Monday 8am', { kind: 'days', days: [1], hour: 8, minute: 0 }],
    ['every day at 7:30 pm', { kind: 'days', days: [0, 1, 2, 3, 4, 5, 6], hour: 19, minute: 30 }],
    ['every weekday 9am', { kind: 'days', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 }],
    ['every weekend 10:15 am', { kind: 'days', days: [0, 6], hour: 10, minute: 15 }],
    ['Every Mon, Wed and Fri at 6pm.', { kind: 'days', days: [1, 3, 5], hour: 18, minute: 0 }],
    ['every 2 hours', { kind: 'interval', hours: 2 }],
    ['every 1 hour', { kind: 'interval', hours: 1 }],
    ['on the 1st of every month at 10am', { kind: 'monthly', day: 1, hour: 10, minute: 0 }],
    ['every month on the 15th at 9:05 pm', { kind: 'monthly', day: 15, hour: 21, minute: 5 }],
    ['every day at noon', { kind: 'days', days: [0, 1, 2, 3, 4, 5, 6], hour: 12, minute: 0 }],
    ['every sunday 12am', { kind: 'days', days: [0], hour: 0, minute: 0 }],
  ])('reads "%s"', (phrase, schedule) => {
    expect(parseRoutine(phrase)).toEqual(schedule);
  });

  it.each([
    'sometimes',
    'every Funday 8am',
    'every Monday',
    'every 0 hours',
    'every 200 hours',
    'every day at 25:00',
    'every day at 13pm',
    'on the 32nd of every month at 10am',
    'every day at 7:61 pm',
    '',
  ])('does not guess at "%s"', (phrase) => {
    expect(parseRoutine(phrase)).toBeNull();
  });
});

describe('Autopilot Routines: nextRun', () => {
  it("moves a Monday routine to next week once this week's slot has passed", () => {
    const s = parseRoutine('every Monday 8am')!;
    // 2026-12-07 is a Monday.
    expect(nextRun(s, at(2026, 12, 7, 7, 59))).toEqual(at(2026, 12, 7, 8, 0));
    expect(nextRun(s, at(2026, 12, 7, 8, 0))).toEqual(at(2026, 12, 14, 8, 0));
    expect(nextRun(s, at(2026, 12, 6, 23, 0))).toEqual(at(2026, 12, 7, 8, 0));
  });

  it('runs a weekday routine on Friday night and skips to Monday', () => {
    const s = parseRoutine('every weekday 9am')!;
    // 2026-12-04 is a Friday.
    expect(nextRun(s, at(2026, 12, 4, 10, 0))).toEqual(at(2026, 12, 7, 9, 0));
  });

  it('keeps a Jan 31 monthly routine on the last day in short months and returns to 31 after', () => {
    const s = parseRoutine('on the 31st of every month at 10am')!;
    expect(nextRun(s, at(2027, 1, 31, 10, 0))).toEqual(at(2027, 2, 28, 10, 0));
    expect(nextRun(s, at(2027, 2, 28, 10, 0))).toEqual(at(2027, 3, 31, 10, 0));
    // Leap year: February 2028 has 29 days.
    expect(nextRun(s, at(2028, 1, 31, 10, 0))).toEqual(at(2028, 2, 29, 10, 0));
  });

  it('crosses the year end for a monthly routine', () => {
    const s: Schedule = { kind: 'monthly', day: 1, hour: 10, minute: 0 };
    expect(nextRun(s, at(2026, 12, 1, 10, 0))).toEqual(at(2027, 1, 1, 10, 0));
  });

  it('counts every 2 hours as elapsed time', () => {
    const s = parseRoutine('every 2 hours')!;
    expect(nextRun(s, at(2026, 12, 4, 23, 30))).toEqual(at(2026, 12, 5, 1, 30));
  });
});

describe('Autopilot Routines: store and due runs', () => {
  const setup = (start: number) => {
    let clock = start;
    const runs: { task: string; threadId?: string }[] = [];
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      now: () => clock,
      run: async (task, threadId) => {
        runs.push({ task, threadId });
        return threadId ?? 'chat-1';
      },
    });
    return { routines, runs, set: (t: number) => (clock = t) };
  };

  it('stores routines encrypted and rejects an unknown time with a plain hint', async () => {
    const file = join(tempDir(), 'routines.enc');
    const routines = createRoutines({ file, cipher: testCipher(), run: async () => 'c' });
    await routines.add('Check my exam notices', 'every Monday 8am');
    expect(readFileSync(file).toString()).not.toContain('exam notices');
    await expect(routines.add('Check notices', 'whenever')).rejects.toThrow(/every Monday 8am/);
  });

  it('runs a due routine once in the same chat, then schedules the next slot', async () => {
    const start = at(2026, 12, 4, 7, 0).getTime();
    const { routines, runs, set } = setup(start);
    const r = await routines.add('Summarise my notes', 'every day at 8am');
    expect(r.nextAt).toBe(at(2026, 12, 4, 8, 0).getTime());

    await routines.tick();
    expect(runs).toHaveLength(0); // not due yet

    set(at(2026, 12, 4, 8, 0).getTime());
    await routines.tick();
    expect(runs).toEqual([{ task: 'Summarise my notes', threadId: undefined }]);
    const [after] = await routines.list();
    expect(after.threadId).toBe('chat-1');
    expect(after.nextAt).toBe(at(2026, 12, 5, 8, 0).getTime());

    await routines.tick();
    expect(runs).toHaveLength(1); // the same slot never runs twice
  });

  it('runs once after a long closed period, not once per missed slot', async () => {
    const { routines, runs, set } = setup(at(2026, 12, 1, 9, 0).getTime());
    await routines.add('Water reminder check', 'every 2 hours');
    set(at(2026, 12, 4, 9, 0).getTime()); // Kairo was closed for three days
    await routines.tick();
    expect(runs).toHaveLength(1);
    const [r] = await routines.list();
    expect(r.nextAt).toBe(at(2026, 12, 4, 11, 0).getTime());
  });

  it('does not run a paused routine, and resume waits for the next slot instead of a backlog', async () => {
    const { routines, runs, set } = setup(at(2026, 12, 4, 7, 0).getTime());
    await routines.add('Gym plan', 'every day at 8am');
    await routines.setPaused('Gym plan', true);
    set(at(2026, 12, 4, 9, 0).getTime());
    await routines.tick();
    expect(runs).toHaveLength(0);

    await routines.setPaused('Gym plan', false);
    const [r] = await routines.list();
    expect(r.nextAt).toBe(at(2026, 12, 5, 8, 0).getTime());
    expect(r.paused).toBe(false);
  });

  it('keeps a failed run pending so the next tick tries again', async () => {
    let clock = at(2026, 12, 4, 7, 0).getTime();
    let fail = true;
    const runs: string[] = [];
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      now: () => clock,
      run: async (task) => {
        if (fail) throw new Error('Still working in this chat.');
        runs.push(task);
        return 'chat-2';
      },
    });
    await routines.add('Draft weekly plan', 'every day at 8am');
    clock = at(2026, 12, 4, 8, 0).getTime();
    await routines.tick();
    expect(runs).toHaveLength(0);
    fail = false;
    await routines.tick();
    expect(runs).toEqual(['Draft weekly plan']);
  });
});

describe('Autopilot Routines: chat tools', () => {
  const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

  it('adds, lists and pauses routines through the agent tools, never deleting them', async () => {
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      run: async () => 'c',
    });
    const { ctx } = toolCtx({ routines, confirm: async () => 'approved' });
    const added = await tool('routine_add').run(
      { task: 'Check JEE notices', when: 'every weekday 9am' },
      ctx,
    );
    expect(added.content).toContain('Routine set');
    const listed = await tool('routine_list').run({}, ctx);
    expect(listed.content).toContain('Check JEE notices');
    const paused = await tool('routine_pause').run({ task: 'Check JEE notices' }, ctx);
    expect(paused.content).toContain('paused');
    expect((await tool('routine_list').run({}, ctx)).content).toContain('(paused)');
    await tool('routine_pause').run({ task: 'Check JEE notices', resume: true }, ctx);
    expect((await tool('routine_list').run({}, ctx)).content).not.toContain('(paused)');
  });

  it('refuses a routine time it cannot read instead of guessing', async () => {
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      run: async () => 'c',
    });
    await expect(
      tool('routine_add').run(
        { task: 'Anything', when: 'sometime soon' },
        toolCtx({ routines, confirm: async () => 'approved' }).ctx,
      ),
    ).rejects.toThrow(/did not understand/);
  });

  it('asks the user before setting up a routine and stores nothing when declined', async () => {
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      run: async () => 'c',
    });
    const asked: string[] = [];
    const { ctx } = toolCtx({
      routines,
      confirm: async (req) => {
        asked.push(req.detail);
        return 'declined';
      },
    });
    const out = await tool('routine_add').run(
      { task: 'Forward my mail', when: 'every day at 9am' },
      ctx,
    );
    expect(out.content).toContain('did not approve');
    expect(asked[0]).toContain('every day at 9am');
    expect(await routines.list()).toEqual([]);
  });
});

describe('Autopilot Routines: hardening', () => {
  it('reads "a.m." and "p.m." written with full stops', () => {
    expect(parseRoutine('every day at 9 a.m.')).toEqual({
      kind: 'days',
      days: [0, 1, 2, 3, 4, 5, 6],
      hour: 9,
      minute: 0,
    });
    expect(parseRoutine('every weekday at 7:30 p.m.')).toEqual({
      kind: 'days',
      days: [1, 2, 3, 4, 5],
      hour: 19,
      minute: 30,
    });
  });

  it('keeps a routine added while a run is in flight', async () => {
    const file = join(tempDir(), 'routines.enc');
    const cipher = testCipher();
    let clock = at(2026, 12, 4, 7, 0).getTime();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const routines = createRoutines({
      file,
      cipher,
      now: () => clock,
      run: async () => (await gate, 'chat-3'),
    });
    await routines.add('Old task', 'every day at 8am');
    clock = at(2026, 12, 4, 8, 0).getTime();
    const running = routines.tick();
    await routines.add('New task', 'every 2 hours');
    release();
    await running;
    const reloaded = createRoutines({ file, cipher, now: () => clock, run: async () => 'x' });
    expect((await reloaded.list()).map((r) => r.task).sort()).toEqual(['New task', 'Old task']);
  });

  it('keeps saving after one failed write', async () => {
    const cipher = testCipher();
    let failNext = true;
    const flaky = {
      encrypt: async (text: string) => {
        if (failNext) {
          failNext = false;
          throw new Error('EACCES');
        }
        return cipher.encrypt(text);
      },
      decrypt: cipher.decrypt.bind(cipher),
    } as typeof cipher;
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: flaky,
      run: async () => 'c',
    });
    await expect(routines.add('First', 'every day at 8am')).rejects.toThrow('EACCES');
    await expect(routines.add('Second', 'every day at 8am')).resolves.toMatchObject({
      task: 'Second',
    });
  });

  it('a busy chat retries on the next tick and never pauses the routine', async () => {
    const file = join(tempDir(), 'routines.enc');
    const cipher = testCipher();
    let clock = at(2026, 12, 4, 7, 0).getTime();
    let busy = true;
    const notify = vi.fn();
    const routines = createRoutines({
      file,
      cipher,
      now: () => clock,
      notify,
      run: async () => {
        if (busy) throw new Deferred('Still working in this chat.');
        return 'chat-9';
      },
    });
    await routines.add('Check mail', 'every day at 8am');
    clock = at(2026, 12, 4, 8, 0).getTime();
    for (let i = 0; i < 5; i++) {
      await routines.tick();
      clock += 60_000;
    }
    const [r] = await routines.list();
    expect(r.paused).toBeFalsy();
    expect(r.failures ?? 0).toBe(0);
    expect(notify).not.toHaveBeenCalled();
    busy = false;
    await routines.tick();
    expect((await routines.list())[0].threadId).toBe('chat-9');
  });

  it('a failed read is not cached, so a later call can succeed', async () => {
    const file = join(tempDir(), 'routines.enc');
    const good = testCipher();
    await createRoutines({ file, cipher: good, run: async () => 'c' }).add(
      'Seed',
      'every day at 8am',
    );
    let failRead = true;
    const flaky = {
      encrypt: good.encrypt.bind(good),
      decrypt: async (b: Buffer) => {
        if (failRead) {
          failRead = false;
          throw new Error('keystore locked');
        }
        return good.decrypt(b);
      },
    } as typeof good;
    const later = createRoutines({ file, cipher: flaky, run: async () => 'c' });
    await expect(later.list()).rejects.toThrow('keystore locked');
    expect((await later.list()).map((r) => r.task)).toEqual(['Seed']);
  });

  it('a corrupt routines file does not raise an unhandled rejection from the timer', async () => {
    const file = join(tempDir(), 'routines.enc');
    writeFileSync(file, 'not encrypted');
    const routines = createRoutines({ file, cipher: testCipher(), run: async () => 'c' });
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      routines.start();
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      routines.stop();
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  it('pauses a routine after three failed runs in a row and records why', async () => {
    let clock = at(2026, 12, 4, 7, 0).getTime();
    const notes: string[] = [];
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      now: () => clock,
      notify: (title, body) => notes.push(`${title}: ${body}`),
      run: async () => {
        throw new Error('No API key set.');
      },
    });
    await routines.add('Draft weekly plan', 'every day at 8am');
    clock = at(2026, 12, 4, 8, 0).getTime();
    await routines.tick();
    await routines.tick();
    expect((await routines.list())[0]).toMatchObject({
      paused: false,
      lastError: 'No API key set.',
    });
    await routines.tick();
    const [r] = await routines.list();
    expect(r.paused).toBe(true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Draft weekly plan');
  });
});
