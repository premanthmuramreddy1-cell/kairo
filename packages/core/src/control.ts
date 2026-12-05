import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// The owner's control server: each copy of Kairo checks in with an anonymous id, and the owner can
// allow, restrict or ban it from the admin page. Off unless a control address is set.
export type AccessStatus = 'active' | 'restricted' | 'banned' | 'pending';
export interface Access {
  status: AccessStatus;
  message?: string; // shown to the user, written by the owner
  dailyLimit?: number; // restricted: messages a day
}
export interface AccessInfo extends Access {
  enabled: boolean;
  id: string;
  host?: string; // where the check-in goes, for the disclosure in Settings
}
const STATUSES: AccessStatus[] = ['active', 'restricted', 'banned', 'pending'];
// How soon an owner's change reaches this copy: a waiting or limited copy asks every minute.
const EVERY = { active: 5 * 60_000, other: 60_000 };

export function createControl(opts: {
  url?: string;
  file: string; // control.json: the anonymous id, the last answer and today's message count
  version: string;
  platform: string;
  name?: string; // a label for the owner's table, e.g. the computer's short name
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetch ?? fetch;
  type Saved = { id: string; access: Access; used: { day: string; count: number } };
  let saved: Saved;
  try {
    saved = JSON.parse(readFileSync(opts.file, 'utf8'));
    if (typeof saved.id !== 'string' || !STATUSES.includes(saved.access?.status))
      throw new Error('old');
    saved.used ??= { day: '', count: 0 };
  } catch {
    // Until the owner's server answers, a managed copy is not allowed in: a new one waits for approval (so a
    // failed first check-in, or deleting control.json while offline, never unlocks it) and a damaged file,
    // which may have held a ban, starts restricted.
    const damaged = Boolean(opts.url) && existsSync(opts.file);
    saved = {
      id: randomUUID(),
      access: { status: damaged ? 'restricted' : opts.url ? 'pending' : 'active' },
      used: { day: '', count: 0 },
    };
  }
  // Through a temp file, so a crash mid-write never leaves half a file.
  const save = () => {
    mkdirSync(dirname(opts.file), { recursive: true });
    writeFileSync(`${opts.file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    renameSync(`${opts.file}.tmp`, opts.file);
  };
  if (opts.url && !existsSync(opts.file)) save();
  const today = () => new Date(now()).toDateString();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  // The server's answer, checked; a copy that cannot reach the server keeps its last answer.
  async function check(): Promise<Access> {
    if (!opts.url) return saved.access;
    try {
      const res = await doFetch(new URL('/v1/checkin', opts.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: saved.id,
          version: opts.version,
          platform: opts.platform,
          name: opts.name,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return saved.access;
      const a = (await res.json()) as Partial<Access> | null;
      if (!a || !STATUSES.includes(a.status as AccessStatus)) return saved.access;
      saved.access = {
        status: a.status as AccessStatus,
        ...(typeof a.message === 'string' && a.message.trim()
          ? { message: a.message.trim().slice(0, 300) }
          : {}),
        ...(Number.isInteger(a.dailyLimit) && a.dailyLimit! >= 0
          ? { dailyLimit: a.dailyLimit }
          : {}),
      };
      save();
    } catch {
      // offline: the last answer stands
    }
    return saved.access;
  }

  return {
    enabled: Boolean(opts.url),
    start() {
      if (!opts.url || running) return;
      running = true;
      const next = () => {
        if (!running) return; // stopped while a check was in flight
        timer = setTimeout(() => void check().then(next), saved.access.status === 'active' ? EVERY.active : EVERY.other);
        timer.unref?.();
      };
      void check().then(next);
    },
    stop: () => {
      running = false;
      clearTimeout(timer);
    },
    check,
    info(): AccessInfo {
      return {
        ...saved.access,
        enabled: Boolean(opts.url),
        id: saved.id,
        ...(opts.url ? { host: new URL(opts.url).host } : {}),
      };
    },
    // Why a new message may not be sent (undefined when it may); counts the message when it may.
    takeMessage(): string | undefined {
      const a = saved.access;
      if (!opts.url || a.status === 'active') return;
      if (a.status === 'banned')
        return a.message || 'This copy of Kairo has been turned off by its owner.';
      if (a.status === 'pending')
        return a.message || 'This copy of Kairo is waiting for its owner to approve it.';
      if (saved.used.day !== today()) saved.used = { day: today(), count: 0 };
      if (a.dailyLimit !== undefined && saved.used.count >= a.dailyLimit)
        return (
          a.message ||
          `This copy of Kairo is limited to ${a.dailyLimit} messages a day. Try again tomorrow.`
        );
      saved.used.count++;
      save();
    },
    // A message that was counted but never sent (the chat was busy or gone) gives its slot back.
    giveBack() {
      if (!opts.url || saved.used.count <= 0 || saved.used.day !== today()) return;
      saved.used.count--;
      save();
    },
    // Anything but "active" loses the tools that act on the computer.
    restricted: () => Boolean(opts.url) && saved.access.status !== 'active',
  };
}
export type Control = ReturnType<typeof createControl>;
