import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from './keystore.js';

// Autopilot Routines: plain-language schedules that run a task through the agent while Kairo is open.
export type Schedule =
  | { kind: 'interval'; hours: number }
  | { kind: 'days'; days: number[]; hour: number; minute: number } // days: 0 = Sunday … 6 = Saturday
  | { kind: 'monthly'; day: number; hour: number; minute: number }; // day past the month's end runs on its last day

export interface Routine {
  id: string;
  task: string;
  when: string; // the user's own words, shown back to them
  schedule: Schedule;
  paused: boolean;
  nextAt: number; // ms
  lastRunAt?: number;
  threadId?: string; // every run appends to the same chat
  createdAt: number;
  failures?: number; // runs in a row that failed; paused after MAX_FAILURES
  lastError?: string;
}

const MAX_ROUTINES = 20;
const MAX_FAILURES = 3;
const MAX_TASK_CHARS = 300;
const TICK_MS = 60_000;
const DAYS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};
const ALL = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];

// Local clock time only: "7:30 pm", "9am", "noon". Returns null when the text is not a time.
function parseTime(t: string): { hour: number; minute: number } | null {
  if (t === 'noon') return { hour: 12, minute: 0 };
  if (t === 'midnight') return { hour: 0, minute: 0 };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?m\.?|p\.?m\.?)?$/.exec(t);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (minute > 59) return null;
  if (m[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[3].startsWith('p') ? 12 : 0);
  } else if (hour > 23) return null;
  return { hour, minute };
}

// Deterministic: "every Monday 8am", "every day at 7:30 pm", "every weekday 9am", "every 2 hours",
// "on the 1st of every month at 10am". Returns null for anything it does not understand.
export function parseRoutine(input: string): Schedule | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
  const every = /^every (\d{1,3}) ?(hours?|hrs?|h)$/.exec(s);
  if (every) {
    const hours = Number(every[1]);
    return hours >= 1 && hours <= 168 ? { kind: 'interval', hours } : null;
  }
  const monthly =
    /^(?:on the|every month on the) (\d{1,2})(?:st|nd|rd|th)?(?: of every month| of each month| of the month)?(?: at)? (.+)$/.exec(
      s,
    );
  if (monthly) {
    const day = Number(monthly[1]);
    const time = parseTime(monthly[2]);
    return day >= 1 && day <= 31 && time ? { kind: 'monthly', day, ...time } : null;
  }
  const weekly = /^every (.+?)(?: at)? ((?:\d|noon|midnight).*)$/.exec(s);
  if (!weekly) return null;
  const time = parseTime(weekly[2]);
  if (!time) return null;
  const days = new Set<number>();
  for (const part of weekly[1].split(/\s*(?:,|&|\band\b)\s*/).filter(Boolean)) {
    if (part === 'day') ALL.forEach((d) => days.add(d));
    else if (part === 'weekday' || part === 'weekdays') WEEKDAYS.forEach((d) => days.add(d));
    else if (part === 'weekend' || part === 'weekends') WEEKEND.forEach((d) => days.add(d));
    else if (part in DAYS) days.add(DAYS[part]);
    else return null;
  }
  return { kind: 'days', days: [...days].sort((a, b) => a - b), ...time };
}

// The first run strictly after `after`, in local time (DST and month ends handled by Date itself).
export function nextRun(s: Schedule, after: Date): Date {
  if (s.kind === 'interval') return new Date(after.getTime() + s.hours * 3_600_000);
  if (s.kind === 'days') {
    for (let i = 0; i < 8; i++) {
      const c = new Date(
        after.getFullYear(),
        after.getMonth(),
        after.getDate() + i,
        s.hour,
        s.minute,
      );
      if (c > after && s.days.includes(c.getDay())) return c;
    }
  } else {
    for (let i = 0; i < 3; i++) {
      const last = new Date(after.getFullYear(), after.getMonth() + i + 1, 0).getDate();
      const c = new Date(
        after.getFullYear(),
        after.getMonth() + i,
        Math.min(s.day, last),
        s.hour,
        s.minute,
      );
      if (c > after) return c;
    }
  }
  throw new Error('No next run found for that schedule.');
}

// The run did not start because the chat is busy or the parallel-run limit is reached: retry next tick, no failure counted.
export class Deferred extends Error {}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export function createRoutines(opts: {
  file: string;
  cipher: Cipher;
  // Runs the task in its chat (a new one when threadId is undefined); resolves to that chat's id. Throws = retry next tick.
  run(task: string, threadId?: string): Promise<string>;
  notify?(title: string, body: string): unknown;
  now?: () => number;
}) {
  const now = opts.now ?? Date.now;
  let cache: Promise<Routine[]> | undefined;
  // A failed read is not cached, so a later call can succeed once the cause clears.
  const load = () => {
    cache ??= (
      existsSync(opts.file)
        ? opts.cipher.decrypt(readFileSync(opts.file)).then((t) => JSON.parse(t) as Routine[])
        : Promise.resolve([])
    ).catch((e) => {
      cache = undefined;
      throw e;
    });
    return cache;
  };
  // Every write goes through one queue and works on the current list, so a run that finishes
  // late never overwrites a routine added meanwhile. A failed write does not block later ones.
  let queue: Promise<unknown> = Promise.resolve();
  const mutate = <T>(fn: (d: Routine[]) => T): Promise<T> => {
    const next = queue.then(async () => {
      const d = await load();
      const out = fn(d);
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, await opts.cipher.encrypt(JSON.stringify(d)), { mode: 0o600 });
      return out;
    });
    queue = next.catch(() => {});
    return next;
  };
  const find = (d: Routine[], ref: string) =>
    d.find((r) => r.id === ref) ?? d.find((r) => norm(r.task) === norm(ref));

  let running: Promise<void> | undefined;
  let suspended = false; // the Activity panel's "stop everything": no run starts until resume()
  // Runs every routine that is due. A run missed while Kairo was closed runs once, then the next slot is set from now.
  async function tick() {
    if (suspended) return;
    const t = now();
    for (const r of (await load()).filter((x) => !x.paused && x.nextAt <= t)) {
      if (!(await load()).some((x) => x.id === r.id)) continue; // erased earlier in this tick
      let threadId: string | undefined;
      let error: string | undefined;
      let deferred = false;
      try {
        threadId = await opts.run(r.task, r.threadId);
      } catch (e) {
        if (e instanceof Deferred) deferred = true;
        else error = e instanceof Error ? e.message : String(e);
      }
      let notice: [string, string] | undefined;
      await mutate((d) => {
        const cur = d.find((x) => x.id === r.id);
        if (!cur || deferred) return; // nextAt stays due, so the next tick tries again
        if (error === undefined) {
          cur.threadId = threadId;
          cur.lastRunAt = t;
          cur.nextAt = nextRun(cur.schedule, new Date(t)).getTime();
          cur.failures = 0;
          delete cur.lastError;
          notice = ['Routine ran', cur.task];
          return;
        }
        // A busy chat or a provider error: retry on the next tick, but stop after MAX_FAILURES in a row.
        cur.failures = (cur.failures ?? 0) + 1;
        cur.lastError = error;
        if (cur.failures >= MAX_FAILURES) {
          cur.paused = true;
          cur.failures = 0;
          notice = [
            'Routine paused',
            `${cur.task}: ${error}. Resume it in Settings after fixing the problem.`,
          ];
        }
      });
      if (notice) opts.notify?.(...notice);
    }
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  // A failed load (corrupt routines.enc) is reported by list() and add(); the timer must not crash the app.
  const runTick = () => (running ??= tick().finally(() => (running = undefined)));
  const tickSafe = () => runTick().catch(() => {});
  return {
    tick: runTick,
    start() {
      tickSafe();
      timer ??= setInterval(tickSafe, TICK_MS);
      timer.unref?.(); // never keeps a test or a quitting app alive
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    isRunning: () => timer !== undefined && !suspended,
    suspend() {
      suspended = true;
      this.stop();
    },
    resume() {
      suspended = false;
    },
    async list() {
      return [...(await load())].sort((a, b) => a.nextAt - b.nextAt);
    },
    // Waits for a tick that is in progress, so nothing starts after the caller returns.
    async idle() {
      await running?.catch(() => {});
    },
    // Erases every routine. Works even when routines.enc is unreadable.
    clear() {
      cache = Promise.resolve([]);
      return mutate((d) => {
        d.length = 0;
      });
    },
    async add(task: string, when: string) {
      task = task.trim().slice(0, MAX_TASK_CHARS);
      if (!task) throw new Error('Say what the routine should do.');
      const schedule = parseRoutine(when);
      if (!schedule)
        throw new Error(
          'Kairo did not understand that time. Try "every Monday 8am", "every day at 7:30 pm", "every weekday 9am", "every 2 hours" or "on the 1st of every month at 10am".',
        );
      return mutate((d) => {
        if (d.length >= MAX_ROUTINES)
          throw new Error(
            `Kairo keeps at most ${MAX_ROUTINES} routines. Pause some in Settings first.`,
          );
        const t = now();
        const r: Routine = {
          id: randomUUID(),
          task,
          when: when.trim(),
          schedule,
          paused: false,
          nextAt: nextRun(schedule, new Date(t)).getTime(),
          createdAt: t,
        };
        d.push(r);
        return r;
      });
    },
    // Pausing keeps the routine so the user can resume it later; resuming starts from the next slot, not a backlog.
    setPaused(ref: string, paused: boolean) {
      return mutate((d) => {
        const r = find(d, ref);
        if (!r) throw new Error(`There is no routine called "${ref}".`);
        r.paused = paused;
        if (!paused) {
          r.nextAt = nextRun(r.schedule, new Date(now())).getTime();
          r.failures = 0;
          delete r.lastError;
        }
        return r;
      });
    },
  };
}
export type Routines = ReturnType<typeof createRoutines>;
