import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createKairo, createRadar, TOOLS, type RadarAlert } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { tempDir, testCipher, toolCtx } from './helpers';

// Watches resolve the host before every check; tests answer with a public address instead of the real DNS.
const dnsLookup = vi.hoisted(() => vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]));
vi.mock('node:dns/promises', () => ({ lookup: dnsLookup }));

const MIN = 60_000;
const page = (lines: string[]) =>
  new Response(`<html><body>${lines.map((l) => `<p>${l}</p>`).join('')}</body></html>`);

function setup(pages: string[][] = []) {
  let t = Date.parse('2026-12-03T10:00:00');
  const alerts: RadarAlert[] = [];
  let fetched = 0;
  const fetch = (async () =>
    page(pages[Math.min(fetched++, pages.length - 1)] ?? [])) as unknown as typeof globalThis.fetch;
  const file = join(tempDir(), 'radar.enc');
  const cipher = testCipher();
  const radar = createRadar({
    file,
    cipher,
    fetch,
    alert: (a) => (alerts.push(a), true),
    now: () => t,
  });
  return {
    radar,
    alerts,
    file,
    cipher,
    advance: (ms: number) => (t += ms),
    fetches: () => fetched,
    now: () => t,
  };
}

describe('Deadline Radar', () => {
  it('fires a reminder once it is due, and keeps it encrypted until then', async () => {
    const { radar, alerts, file, advance, now } = setup();
    await radar.addReminder('DBMS exam form closes', now() + 30 * MIN);
    expect(readFileSync(file).toString()).not.toContain('DBMS');
    await radar.tick();
    expect(alerts).toEqual([]);
    advance(31 * MIN);
    await radar.tick();
    expect(alerts).toEqual([
      { kind: 'reminder', title: 'Reminder', body: 'DBMS exam form closes' },
    ]);
    await radar.tick();
    expect(alerts).toHaveLength(1); // only once
    expect((await radar.list()).reminders).toEqual([]);
  });

  it('survives a damaged radar.enc: no throw, one plain alert, file left untouched', async () => {
    const { radar, alerts, file } = setup();
    writeFileSync(file, Buffer.from('damaged, not encrypted'));
    await expect(radar.tick()).resolves.toBeUndefined();
    await radar.tick();
    expect(alerts).toEqual([
      {
        kind: 'reminder',
        title: 'Deadline Radar',
        body: 'Deadline Radar could not read its saved list. Your file was left as it is.',
      },
    ]);
    expect(readFileSync(file).toString()).toBe('damaged, not encrypted');
  });

  it('keeps a due reminder pending until an alert is actually delivered', async () => {
    const { radar, file, cipher, advance, now } = setup();
    await radar.addReminder('Renew library card', now() + MIN);
    advance(2 * MIN);
    const offline: RadarAlert[] = [];
    const closed = createRadar({
      file,
      cipher,
      alert: (a) => {
        offline.push(a);
        return false; // no UI listening yet
      },
      now,
    });
    await closed.tick();
    expect(offline).toHaveLength(1);
    expect((await closed.list()).reminders.map((r) => r.text)).toEqual(['Renew library card']);
    const online: RadarAlert[] = [];
    const reopened = createRadar({
      file,
      cipher,
      alert: (a) => {
        online.push(a);
        return true; // a listener received it
      },
      now,
    });
    await reopened.tick();
    expect(online.map((a) => a.body)).toEqual(['Renew library card']);
    expect((await reopened.list()).reminders).toEqual([]);
  });

  it('fires reminders that came due while Kairo was closed', async () => {
    const { radar, alerts, file, cipher, advance, now } = setup();
    await radar.addReminder('Pay hostel fee', now() + MIN);
    advance(3 * 60 * MIN);
    const reopened = createRadar({ file, cipher, alert: (a) => (alerts.push(a), true), now });
    await reopened.tick();
    expect(alerts.map((a) => a.body)).toEqual(['Pay hostel fee']);
  });

  it('keeps a reminder when the alert has no listener (service wiring returns false)', async () => {
    const { file, cipher, advance, now } = setup();
    const noListeners = createRadar({ file, cipher, alert: () => false, now });
    await noListeners.addReminder('Pay hostel fee', now() + MIN);
    advance(2 * MIN);
    await noListeners.tick();
    expect((await noListeners.list()).reminders).toHaveLength(1);
    const listening: RadarAlert[] = [];
    const ui = createRadar({ file, cipher, alert: (a) => (listening.push(a), true), now });
    await ui.tick();
    await ui.tick();
    expect(listening.map((a) => a.body)).toEqual(['Pay hostel fee']); // once
    expect((await ui.list()).reminders).toEqual([]);
  });

  it('a throwing alert neither drops nor duplicates the other due reminders', async () => {
    const { file, cipher, advance, now } = setup();
    const writer = createRadar({ file, cipher, alert: () => false, now });
    await writer.addReminder('First', now() + MIN);
    await writer.addReminder('Second', now() + MIN);
    advance(2 * MIN);
    const seen: string[] = [];
    const flaky = createRadar({
      file,
      cipher,
      alert: (a) => {
        if (a.body === 'First') throw new Error('listener broke');
        seen.push(a.body);
        return true;
      },
      now,
    });
    await flaky.tick();
    expect(seen).toEqual(['Second']);
    expect((await flaky.list()).reminders.map((r) => r.text)).toEqual(['First']);
    await flaky.tick();
    expect(seen).toEqual(['Second']); // Second was removed, not re-delivered
  });

  it('a page change found while no UI is open still alerts later', async () => {
    const before = ['JEE Main 2027'];
    const after = [...before, 'Admit cards released for Session 1'];
    const { file, cipher, advance, now } = setup([before, before, after]);
    const first = createRadar({
      file,
      cipher,
      fetch: (async () => page(before)) as unknown as typeof globalThis.fetch,
      alert: () => false,
      now,
    });
    await first.addWatch('https://jeemain.nta.ac.in/notices', 'JEE notices', 15);
    advance(15 * MIN);
    const changed = (async () => page(after)) as unknown as typeof globalThis.fetch;
    const missed = createRadar({ file, cipher, fetch: changed, alert: () => false, now });
    await missed.tick();
    const online: RadarAlert[] = [];
    const ui = createRadar({
      file,
      cipher,
      fetch: changed,
      alert: (a) => (online.push(a), true),
      now,
    });
    advance(15 * MIN);
    await ui.tick();
    expect(online.map((a) => a.body)).toEqual(['New: Admit cards released for Session 1']);
    await ui.tick();
    expect(online).toHaveLength(1); // delivered once
  });

  it('an undelivered watch alert waits and goes out on the next tick without fetching again', async () => {
    const before = ['JEE Main 2027'];
    const after = [...before, 'Admit cards released for Session 1'];
    const { file, cipher, advance, now } = setup();
    let calls = 0;
    const fetch = (async () =>
      page(++calls === 1 ? before : after)) as unknown as typeof globalThis.fetch;
    const quiet = createRadar({ file, cipher, fetch, alert: () => false, now });
    await quiet.addWatch('https://jeemain.nta.ac.in/notices', 'JEE notices', 15);
    advance(15 * MIN);
    await quiet.tick(); // the change is found, nobody hears it
    expect(calls).toBe(2);
    const online: RadarAlert[] = [];
    const ui = createRadar({ file, cipher, fetch, alert: (a) => (online.push(a), true), now });
    await ui.tick();
    expect(calls).toBe(2); // delivered from the saved alert, no refetch
    expect(online.map((a) => a.body)).toEqual(['New: Admit cards released for Session 1']);
    await ui.tick();
    expect(online).toHaveLength(1);
  });
  it('a watch removed while its page is loading never alerts', async () => {
    const before = ['JEE Main 2027'];
    const { file, cipher, advance, now } = setup();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetch = (async () => {
      if (++calls === 1) return page(before);
      await gate;
      return page([...before, 'New thing on the page']);
    }) as unknown as typeof globalThis.fetch;
    const alerts: RadarAlert[] = [];
    const radar = createRadar({ file, cipher, fetch, alert: (a) => (alerts.push(a), true), now });
    const w = await radar.addWatch('https://jeemain.nta.ac.in/notices', 'JEE notices', 15);
    advance(15 * MIN);
    const inFlight = radar.tick();
    await vi.waitFor(() => expect(calls).toBe(2));
    await radar.remove(w.id);
    release();
    await inFlight;
    expect(alerts).toEqual([]);
    expect((await radar.list()).watches).toEqual([]);
  });
  it('refuses reminders in the past or without a time, in plain words', async () => {
    const { radar, now } = setup();
    await expect(radar.addReminder('x', now() - MIN)).rejects.toThrow('already passed');
    await expect(radar.addReminder('x', NaN)).rejects.toThrow('date and time');
    await expect(radar.addReminder(' ', now() + MIN)).rejects.toThrow('what to remind');
  });

  it('alerts when a watched page changes, says what is new, and stays quiet otherwise', async () => {
    const before = ['JEE Main 2027', 'Session 1 dates announced'];
    const after = [...before, 'Admit cards released for Session 1'];
    const { radar, alerts, advance, fetches } = setup([before, before, after]);
    const w = await radar.addWatch('https://jeemain.nta.ac.in/notices', 'JEE notices', 5);
    expect(w.everyMin).toBe(15); // never more often than every 15 minutes
    expect(fetches()).toBe(1); // baseline read, no alert
    await radar.tick();
    expect(fetches()).toBe(1); // not due yet
    advance(15 * MIN);
    await radar.tick(); // same page
    expect(alerts).toEqual([]);
    advance(15 * MIN);
    await radar.tick(); // changed
    expect(alerts).toEqual([
      {
        kind: 'watch',
        title: 'JEE notices changed',
        body: 'New: Admit cards released for Session 1',
        url: 'https://jeemain.nta.ac.in/notices',
      },
    ]);
  });

  it('only watches public pages, once each', async () => {
    const { radar } = setup([['a']]);
    await expect(radar.addWatch('http://localhost:3000', 'x')).rejects.toThrow('public web pages');
    await expect(radar.addWatch('file:///etc/passwd', 'x')).rejects.toThrow('public web pages');
    await radar.addWatch('https://example.org/', 'Example');
    await expect(radar.addWatch('https://example.org/', 'Again')).rejects.toThrow(
      'already watching',
    );
    const { watches } = await radar.list();
    expect(watches).toHaveLength(1);
    expect(watches[0]).not.toHaveProperty('text'); // the UI gets no page copies
    await radar.remove(watches[0].id);
    await expect(radar.remove(watches[0].id)).rejects.toThrow('already gone');
  });

  it('set_reminder reads a local date-time the model gives', async () => {
    const { radar, now } = setup();
    const { ctx } = toolCtx({ radar });
    const when = new Date(now() + 24 * 60 * MIN);
    const local = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}T09:00`;
    const r = await TOOLS.find((t) => t.name === 'set_reminder')!.run(
      { text: 'Submit OS assignment', when: local },
      ctx,
    );
    expect(r.content).toContain('Reminder set');
    const [rem] = (await radar.list()).reminders;
    expect(new Date(rem.at).getHours()).toBe(9);
  });

  it('set_reminder refuses a bare date, which JavaScript would read as UTC midnight', async () => {
    const { radar } = setup();
    const { ctx } = toolCtx({ radar });
    const tool = TOOLS.find((t) => t.name === 'set_reminder')!;
    await expect(tool.run({ text: 'Exam', when: '2026-12-10' }, ctx)).rejects.toThrow(
      'Give the time too',
    );
    expect((await radar.list()).reminders).toEqual([]);
  });

  it('set_reminder takes "in N minutes" without date arithmetic by the model', async () => {
    const { radar } = setup();
    const { ctx } = toolCtx({ radar });
    const tool = TOOLS.find((t) => t.name === 'set_reminder')!;
    const before = Date.now();
    await tool.run({ text: 'Tea', in_minutes: 5 }, ctx);
    const [rem] = (await radar.list()).reminders;
    expect(rem.at - before).toBeGreaterThanOrEqual(5 * MIN);
    expect(rem.at - before).toBeLessThan(5 * MIN + 2_000);
    await expect(tool.run({ text: 'Bad', in_minutes: 0 }, ctx)).rejects.toThrow('above 0');
    await expect(tool.run({ text: 'Bad', in_minutes: 1e15 }, ctx)).rejects.toThrow('at most a year');
    await expect(tool.run({ text: 'Bad' }, ctx)).rejects.toThrow('in_minutes');
  });

  it('a started radar delivers a due reminder within about 5 seconds, not 30', async () => {
    vi.useFakeTimers();
    try {
      let t = Date.parse('2026-12-03T10:00:00');
      const alerts: RadarAlert[] = [];
      const radar = createRadar({
        file: join(tempDir(), 'radar.enc'),
        cipher: testCipher(),
        alert: (a) => (alerts.push(a), true),
        now: () => t,
      });
      await radar.addReminder('Call home', t + 10_000);
      radar.start();
      await radar.tick(); // the first check, at start, finds nothing due yet
      expect(alerts).toEqual([]);
      t += 11_000; // just past due
      await vi.advanceTimersByTimeAsync(5_000);
      expect(alerts.map((a) => a.body)).toEqual(['Call home']);
      radar.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('web shell lists and removes radar entries with the token', async () => {
    const app = buildServer(
      't0ken',
      createKairo({
        dataDir: tempDir(),
        outRoot: tempDir(),
        cipher: testCipher(),
        background: false,
      }),
    );
    const auth = { 'x-kairo-token': 't0ken' };
    expect((await app.inject({ url: '/api/radar' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/radar', headers: auth })).json()).toEqual({
      reminders: [],
      watches: [],
    });
    const gone = await app.inject({
      method: 'POST',
      url: '/api/radar/nope/remove',
      headers: auth,
      payload: {},
    });
    expect(gone.json()).toEqual({ error: 'That reminder or watch is already gone.' });
  });
});

describe('radar: damaged file and erase during a check', () => {
  it('list returns empty lists when radar.enc cannot be read, so export and stats still work', async () => {
    const file = join(tempDir(), 'radar.enc');
    writeFileSync(file, 'damaged');
    const radar = createRadar({ file, cipher: testCipher(), alert: () => true });
    await expect(radar.list()).resolves.toEqual({ reminders: [], watches: [] });
  });

  it('a page check still running during erase does not write its watch back to disk', async () => {
    let t = Date.parse('2026-12-03T10:00:00');
    let calls = 0;
    let respond!: (r: Response) => void;
    const fetch = (async () =>
      ++calls === 1
        ? page(['one'])
        : new Promise<Response>((ok) => (respond = ok))) as unknown as typeof globalThis.fetch;
    const file = join(tempDir(), 'radar.enc');
    const cipher = testCipher();
    const radar = createRadar({ file, cipher, fetch, alert: () => true, now: () => t });
    await radar.addWatch('https://example.com/fees', 'Fees');
    t += 61 * MIN;
    const running = radar.tick();
    await vi.waitFor(() => expect(respond).toBeDefined());
    const erased = radar.clear();
    respond(page(['changed']));
    await Promise.all([running, erased]);
    const reopened = createRadar({ file, cipher, alert: () => true });
    expect((await reopened.list()).watches).toEqual([]);
  });
});

describe('radar: watched pages stay on the public internet', () => {
  it('does not follow a watched page that redirects to a private address', async () => {
    let t = Date.parse('2026-12-03T10:00:00');
    const seen: string[] = [];
    const meta = 'http://169.254.169.254/latest/meta-data';
    // Like a real fetch: unless told not to, it follows the redirect itself.
    const fetch = (async (url: string, init?: RequestInit) => {
      seen.push(String(url));
      if (seen.length === 1) return page(['one']);
      if (init?.redirect !== 'manual') return (seen.push(meta), page(['secret']));
      return new Response('', { status: 302, headers: { location: meta } });
    }) as unknown as typeof globalThis.fetch;
    const alerts: RadarAlert[] = [];
    const radar = createRadar({ file: join(tempDir(), 'radar.enc'), cipher: testCipher(), fetch, alert: (a) => (alerts.push(a), true), now: () => t });
    await radar.addWatch('https://example.com/fees', 'Fees');
    t += 61 * 60_000;
    await radar.tick();
    expect(seen).not.toContain(meta);
    expect(alerts).toEqual([]);
  });
});
