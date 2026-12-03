import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from './keystore.js';
import { htmlToText, isPublicHttpUrl } from './tools/web.js';

// Deadline Radar: reminders and watched pages, kept encrypted on this device and checked in the background.
export interface Reminder {
  id: string;
  text: string;
  at: number; // when to remind (ms)
}
export interface Watch {
  id: string;
  url: string;
  label: string;
  everyMin: number;
  lastChecked?: number;
  hash?: string;
  text?: string; // last page text, to say what is new
  changedAt?: number;
}
export interface RadarAlert {
  kind: 'reminder' | 'watch';
  title: string;
  body: string;
  url?: string;
}
interface Data {
  reminders: Reminder[];
  watches: Watch[];
}

export const MIN_WATCH_MIN = 15; // be polite to the sites we watch
const MAX_WATCHES = 20;
const MAX_REMINDERS = 200;
const TICK_MS = 30_000;
const UA = { 'user-agent': 'Mozilla/5.0 (Kairo desktop assistant)' };

export function createRadar(opts: {
  file: string;
  cipher: Cipher;
  fetch?: typeof fetch;
  alert: (a: RadarAlert) => void;
  now?: () => number;
}) {
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetch ?? fetch;
  let cache: Promise<Data> | undefined;
  const load = () =>
    (cache ??= existsSync(opts.file)
      ? opts.cipher.decrypt(readFileSync(opts.file)).then((t) => JSON.parse(t) as Data)
      : Promise.resolve({ reminders: [], watches: [] }));
  // One write at a time, so a tick and a new reminder never overwrite each other.
  let saving = Promise.resolve();
  const save = (d: Data) =>
    (saving = saving.then(async () => {
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, await opts.cipher.encrypt(JSON.stringify(d)), { mode: 0o600 });
    }));

  async function check(w: Watch) {
    let text: string;
    try {
      const res = await doFetch(w.url, { headers: UA, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return;
      text = htmlToText(await res.text()).slice(0, 20_000);
    } catch {
      return; // offline or slow: try again next round
    } finally {
      w.lastChecked = now();
    }
    const hash = createHash('sha256').update(text).digest('hex');
    if (w.hash && w.hash !== hash) {
      const before = new Set((w.text ?? '').split('\n'));
      const added = text
        .split('\n')
        .filter((l) => l.trim().length > 3 && !before.has(l))
        .slice(0, 2);
      opts.alert({
        kind: 'watch',
        title: `${w.label} changed`,
        body: added.length
          ? `New: ${added.join(' · ').slice(0, 200)}`
          : 'Something on the page changed. Have a look.',
        url: w.url,
      });
      w.changedAt = now();
    }
    w.hash = hash;
    w.text = text;
  }

  let running: Promise<void> | undefined;
  // Fires due reminders (also ones missed while Kairo was closed) and checks watches that are due.
  async function tick() {
    const d = await load();
    const due = d.reminders.filter((r) => r.at <= now());
    for (const r of due) opts.alert({ kind: 'reminder', title: 'Reminder', body: r.text });
    d.reminders = d.reminders.filter((r) => r.at > now());
    const stale = d.watches.filter(
      (w) => !w.lastChecked || now() - w.lastChecked >= w.everyMin * 60_000,
    );
    await Promise.all(stale.map(check));
    if (due.length || stale.length) await save(d);
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    tick: () => (running ??= tick().finally(() => (running = undefined))),
    start() {
      void this.tick();
      timer ??= setInterval(() => void this.tick(), TICK_MS);
      timer.unref?.(); // never keeps a test or a quitting app alive
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    async list() {
      const d = await load();
      return {
        reminders: [...d.reminders].sort((a, b) => a.at - b.at),
        watches: d.watches.map(({ text: _t, hash: _h, ...w }) => w),
      };
    },
    async addReminder(text: string, at: number) {
      if (!text.trim()) throw new Error('Say what to remind you about.');
      if (!Number.isFinite(at))
        throw new Error('Give the reminder time as a date and time, like 2026-12-04T09:00.');
      if (at <= now()) throw new Error('That time has already passed. Pick a time in the future.');
      const d = await load();
      if (d.reminders.length >= MAX_REMINDERS)
        throw new Error('You have too many reminders. Remove some in Settings first.');
      const r = { id: randomUUID(), text: text.trim().slice(0, 300), at };
      d.reminders.push(r);
      await save(d);
      return r;
    },
    async addWatch(url: string, label: string, everyMin = 60) {
      if (!isPublicHttpUrl(url))
        throw new Error('Kairo can only watch public web pages (http or https).');
      const d = await load();
      if (d.watches.some((w) => w.url === url))
        throw new Error('Kairo is already watching that page.');
      if (d.watches.length >= MAX_WATCHES)
        throw new Error(
          `Kairo watches at most ${MAX_WATCHES} pages. Remove one in Settings first.`,
        );
      const w: Watch = {
        id: randomUUID(),
        url,
        label: (label.trim() || new URL(url).hostname).slice(0, 80),
        everyMin: Math.max(MIN_WATCH_MIN, Math.round(everyMin) || 60),
      };
      await check(w); // the first look is the baseline; only later changes alert
      if (!w.hash)
        throw new Error("Couldn't open that page right now. Check the address and try again.");
      d.watches.push(w);
      await save(d);
      return w;
    },
    async remove(id: unknown) {
      const d = await load();
      const before = d.reminders.length + d.watches.length;
      d.reminders = d.reminders.filter((r) => r.id !== id);
      d.watches = d.watches.filter((w) => w.id !== id);
      if (d.reminders.length + d.watches.length === before)
        throw new Error('That reminder or watch is already gone.');
      await save(d);
    },
  };
}
export type Radar = ReturnType<typeof createRadar>;
