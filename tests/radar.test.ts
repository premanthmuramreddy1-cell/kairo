import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createKairo, createRadar, TOOLS, type RadarAlert } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { tempDir, testCipher, toolCtx } from './helpers';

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
  const radar = createRadar({ file, cipher, fetch, alert: (a) => alerts.push(a), now: () => t });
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

  it('fires reminders that came due while Kairo was closed', async () => {
    const { radar, alerts, file, cipher, advance, now } = setup();
    await radar.addReminder('Pay hostel fee', now() + MIN);
    advance(3 * 60 * MIN);
    const reopened = createRadar({ file, cipher, alert: (a) => alerts.push(a), now });
    await reopened.tick();
    expect(alerts.map((a) => a.body)).toEqual(['Pay hostel fee']);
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
