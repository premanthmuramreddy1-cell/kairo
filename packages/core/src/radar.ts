import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from './keystore.js';
import { fetchPublic, htmlToText, isPublicHttpUrl, readBodyCapped } from './tools/web.js';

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
  pendingAlert?: RadarAlert; // a change nobody has received yet; delivered on a later tick, not re-fetched
  updates?: WatchUpdate[]; // what was new, newest first
}
export interface WatchUpdate {
  at: number;
  summary: string;
  lines: string[];
}
export interface RadarAlert {
  kind: 'reminder' | 'watch' | 'routine';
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
const TICK_MS = 5_000; // reminders fire at most 5 s late; a tick scans the cached list (a damaged file is re-read each tick), watches keep their own pace
const UA = { 'user-agent': 'Mozilla/5.0 (Kairo desktop assistant)' };

export function createRadar(opts: {
  file: string;
  cipher: Cipher;
  fetch?: typeof fetch;
  // Return true only when someone received the alert. Anything else (false, a throw, no UI) keeps it pending.
  alert: (a: RadarAlert) => boolean;
  now?: () => number;
  // Says in a sentence or two what the new lines mean; without it the lines speak for themselves.
  summarize?: (label: string, lines: string[]) => Promise<string>;
}) {
  const now = opts.now ?? Date.now;
  const doFetch = opts.fetch ?? fetch;
  let cache: Promise<Data> | undefined;
  const read = (): Promise<Data> =>
    existsSync(opts.file)
      ? opts.cipher.decrypt(readFileSync(opts.file)).then((t) => JSON.parse(t) as Data)
      : Promise.resolve({ reminders: [], watches: [] });
  // A failed read is not cached, so the next check tries the file again.
  const load = () =>
    (cache ??= read().catch((e) => {
      cache = undefined;
      throw e;
    }));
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
      // Every hop and the address actually connected to must be public, and at most 2 MB is read.
      const res = await fetchPublic({ fetch: doFetch, signal: AbortSignal.timeout(20_000) }, w.url, UA);
      if (!res.ok) return;
      text = htmlToText((await readBodyCapped(res)).text).slice(0, 20_000);
    } catch {
      return; // offline or slow: try again next round
    } finally {
      w.lastChecked = now();
    }
    const hash = createHash('sha256').update(text).digest('hex');
    if (w.hash && w.hash !== hash) {
      // Removed while the page was loading: say nothing about a watch the user deleted.
      if (!(await load()).watches.some((x) => x.id === w.id)) return;
      const before = new Set((w.text ?? '').split('\n'));
      // Clocks, view counts and cookie notices change on every visit and are not news.
      const bare = (l: string) => l.replace(/\d+/g, '#').trim();
      const old = new Set([...before].map(bare));
      const added = text
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 3 && !old.has(bare(l)) && !/cookie|subscribe|sign in|log in/i.test(l))
        .slice(0, 8)
        .map((l) => l.slice(0, 240));
      const summary = added.length ? await opts.summarize?.(w.label, added).catch(() => '') : '';
      const shown = summary?.trim().slice(0, 400) || `New: ${added.slice(0, 3).join(' · ').slice(0, 300)}`;
      if (added.length) w.updates = [{ at: now(), summary: shown, lines: added }, ...(w.updates ?? [])].slice(0, 5);
      const alert: RadarAlert = {
        kind: 'watch',
        title: `${w.label} changed`,
        body: shown || 'Something on the page changed. Have a look.',
        url: w.url,
      };
      // Not delivered (no UI open): keep it pending and store the new page, so it is not found as a change again.
      if (safeAlert(alert)) w.changedAt = now();
      else w.pendingAlert = alert;
    }
    w.hash = hash;
    w.text = text;
  }

  // A throwing alert counts as not delivered, so one bad listener cannot abort the tick.
  const safeAlert = (a: RadarAlert) => {
    try {
      return opts.alert(a) === true;
    } catch {
      return false;
    }
  };

  let running: Promise<void> | undefined;
  let suspended = false; // the Activity panel's "stop everything": nothing fires or is fetched until resume()
  // Fires due reminders (also ones missed while Kairo was closed) and checks watches that are due.
  let unreadableAlerted = false;
  async function tick() {
    if (suspended) return;
    let d: Data;
    try {
      d = await load();
    } catch {
      // A damaged file is left as it is (no save happens without a successful read) and the app keeps running.
      if (!unreadableAlerted)
        unreadableAlerted = safeAlert({
          kind: 'reminder',
          title: 'Deadline Radar',
          body: 'Deadline Radar could not read its saved list. Your file was left as it is.',
        });
      return;
    }
    unreadableAlerted = false;
    const t = now();
    const delivered = new Set<string>();
    for (const r of d.reminders) {
      if (r.at > t) continue;
      // Only a reminder that reached a listener is removed; the rest stay pending and fire on the next tick.
      if (safeAlert({ kind: 'reminder', title: 'Reminder', body: r.text })) delivered.add(r.id);
    }
    const before = d.reminders.length;
    d.reminders = d.reminders.filter((r) => !delivered.has(r.id));
    // Undelivered changes go out first, without fetching the page again.
    const pending = d.watches.filter((w) => w.pendingAlert);
    for (const w of pending) {
      if (safeAlert(w.pendingAlert!)) {
        delete w.pendingAlert;
        w.changedAt = now();
      }
    }
    // A watch with a pending alert waits for it to be delivered before it is checked again.
    const stale = d.watches.filter(
      (w) => !w.pendingAlert && (!w.lastChecked || now() - w.lastChecked >= w.everyMin * 60_000),
    );
    await Promise.all(stale.map(check));
    if (d.reminders.length !== before || stale.length || pending.length) await save(d);
  }

  // Resolves once a tick in flight has finished (and saved), so an erase never races a late write.
  const idle = async () => {
    await running?.catch(() => {});
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  return {
    idle,
    tick: () => (running ??= tick().finally(() => (running = undefined))),
    start() {
      // A damaged radar.enc fails the check, not the app: the error is kept for list() and the next tick retries.
      this.tick().catch(() => {});
      timer ??= setInterval(() => this.tick().catch(() => {}), TICK_MS);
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
      // A damaged file lists as empty, so export and stats still work; the tick keeps the alert.
      const d = await load().catch((): Data => ({ reminders: [], watches: [] }));
      return {
        reminders: [...d.reminders].sort((a, b) => a.at - b.at),
        watches: d.watches.map(({ text: _t, hash: _h, pendingAlert: _p, ...w }) => w),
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
    async clear() {
      await idle(); // a check in flight must save before the erase, not after it
      const empty: Data = { reminders: [], watches: [] };
      cache = Promise.resolve(empty);
      await save(empty);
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
