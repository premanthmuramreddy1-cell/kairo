import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createControl, createKairo } from '@kairo/core';
import { buildControlServer } from '../apps/control/src/server.ts';
import { tempDir, testCipher } from './helpers';

const TOKEN = 'owner-token-that-is-long-enough-123';
const servers: ReturnType<typeof buildControlServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

// The control server, reached through fastify's inject instead of the network.
function server(now = () => 1_800_000_000_000) {
  const app = buildControlServer({ file: join(tempDir(), 'devices.json'), adminToken: TOKEN, now });
  servers.push(app);
  const fetchVia = (async (url: URL | string, init?: RequestInit) => {
    const u = new URL(String(url));
    const res = await app.inject({
      method: (init?.method ?? 'GET') as 'GET',
      url: u.pathname,
      headers: init?.headers as Record<string, string>,
      payload: init?.body as string,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const admin = (method: string, url: string, body?: object, token = TOKEN) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload: body,
    });
  return { app, fetchVia, admin };
}
const client = (s: ReturnType<typeof server>, dir = tempDir()) =>
  createControl({
    url: 'https://control.example',
    file: join(dir, 'control.json'),
    version: '1.2.0',
    platform: 'darwin',
    name: 'Asha<MBP>',
    fetch: s.fetchVia,
  });

describe('Kairo control', () => {
  it('counts copies that check in, with a clean name, and allows them by default', async () => {
    const s = server();
    const c = client(s);
    expect(await c.check()).toEqual({ status: 'active' });
    await client(s).check();
    const list = (await s.admin('GET', '/admin/api/devices')).json();
    expect(list.counts).toMatchObject({ total: 2, today: 2, active: 2 });
    expect(list.devices[0]).toMatchObject({
      name: 'AshaMBP',
      platform: 'darwin',
      version: '1.2.0',
      checkins: 1,
    });
    expect(c.takeMessage()).toBeUndefined();
  });

  it('keeps new copies waiting when approval is on, until the owner approves', async () => {
    const s = server();
    expect((await s.admin('PUT', '/admin/api/settings', { approval: true })).statusCode).toBe(200);
    const c = client(s);
    expect((await c.check()).status).toBe('pending');
    expect(c.takeMessage()).toMatch(/waiting for its owner to approve/);
    await s.admin('PATCH', `/admin/api/devices/${c.info().id}`, { status: 'active' });
    expect((await c.check()).status).toBe('active');
    expect(c.takeMessage()).toBeUndefined();
  });

  it("a ban stops chats in the app with the owner's message, and lasts while offline", async () => {
    const s = server();
    const dataDir = tempDir();
    const pre = client(s, dataDir);
    await pre.check();
    await s.admin('PATCH', `/admin/api/devices/${pre.info().id}`, {
      status: 'banned',
      message: 'Licence ended. Contact Ravi.',
    });
    const kairo = createKairo({
      dataDir,
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: s.fetchVia,
      control: { url: 'https://control.example' },
    });
    expect(await kairo.access()).toMatchObject({
      enabled: true,
      status: 'banned',
      host: 'control.example',
    });
    await expect(kairo.send(null, 'hello')).rejects.toThrow('Licence ended. Contact Ravi.');
    await kairo.close();
    const offline = createControl({
      url: 'https://control.example',
      file: join(dataDir, 'control.json'),
      version: '1',
      platform: 'x',
      fetch: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    });
    expect((await offline.check()).status).toBe('banned');
  });

  it('a restriction allows the daily number of messages, then blocks until tomorrow', async () => {
    let t = new Date(2026, 11, 5, 10).getTime();
    const s = server(() => t);
    const c = createControl({
      url: 'https://control.example',
      file: join(tempDir(), 'control.json'),
      version: '1',
      platform: 'x',
      fetch: s.fetchVia,
      now: () => t,
    });
    await c.check();
    const patched = await s.admin('PATCH', `/admin/api/devices/${c.info().id}`, {
      status: 'restricted',
      dailyLimit: 2,
    });
    expect(patched.statusCode).toBe(200);
    expect(await c.check()).toEqual({ status: 'restricted', dailyLimit: 2 });
    expect(c.restricted()).toBe(true);
    expect([c.takeMessage(), c.takeMessage()]).toEqual([undefined, undefined]);
    expect(c.takeMessage()).toMatch(/limited to 2 messages a day/);
    t += 86_400_000;
    expect(c.takeMessage()).toBeUndefined();
  });

  it('refuses the admin API without the token, and slows down guessing', async () => {
    const s = server();
    expect((await s.admin('GET', '/admin/api/devices', undefined, 'wrong')).statusCode).toBe(401);
    expect((await s.app.inject({ method: 'GET', url: '/admin/api/devices' })).statusCode).toBe(401);
    for (let i = 0; i < 20; i++)
      await s.admin('GET', '/admin/api/devices', undefined, `guess-${i}`);
    expect((await s.admin('GET', '/admin/api/devices')).statusCode).toBe(429);
    const page = await s.app.inject({ method: 'GET', url: '/admin' });
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    expect(() =>
      buildControlServer({ file: join(tempDir(), 'd.json'), adminToken: 'short' }),
    ).toThrow(/24 characters/);
  });

  it('rejects bad check-ins and bad owner edits, applying nothing half-way', async () => {
    const s = server();
    const bad = await s.app.inject({
      method: 'POST',
      url: '/v1/checkin',
      payload: { id: '../etc' },
    });
    expect(bad.statusCode).toBe(400);
    const c = client(s);
    await c.check();
    const id = c.info().id;
    expect((await s.admin('PATCH', `/admin/api/devices/${id}`, { status: 'god' })).statusCode).toBe(
      400,
    );
    expect(
      (await s.admin('PATCH', `/admin/api/devices/${id}`, { status: 'restricted', dailyLimit: -1 }))
        .statusCode,
    ).toBe(400);
    expect((await s.admin('GET', '/admin/api/devices')).json().devices[0].status).toBe('active');
  });

  it('a fresh copy that cannot reach the owner waits for approval instead of starting allowed', async () => {
    const c = createControl({
      url: 'https://control.example',
      file: join(tempDir(), 'control.json'),
      version: '1',
      platform: 'x',
      fetch: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    });
    expect((await c.check()).status).toBe('pending');
    expect(c.takeMessage()).toMatch(/waiting for its owner to approve/);
    expect(c.restricted()).toBe(true);
  });

  it('is off, and never blocks, without a control address', () => {
    const c = createControl({ file: join(tempDir(), 'control.json'), version: '1', platform: 'x' });
    expect(c.enabled).toBe(false);
    expect(c.takeMessage()).toBeUndefined();
    expect(c.restricted()).toBe(false);
  });
});

describe('Kairo control: review fixes', () => {
  it('never treats __proto__ as a device, and keeps a banned device when asked to forget it', async () => {
    const s = server();
    expect((await s.admin('PATCH', '/admin/api/devices/__proto__', { status: 'banned' })).statusCode).toBe(404);
    expect(({} as { status?: string }).status).toBeUndefined();
    const c = client(s);
    await c.check();
    const id = c.info().id;
    await s.admin('PATCH', `/admin/api/devices/${id}`, { status: 'banned' });
    expect((await s.admin('DELETE', `/admin/api/devices/${id}`)).statusCode).toBe(409);
    expect((await c.check()).status).toBe('banned');
  });

  it('a forged X-Forwarded-For does not reset the wrong-token lockout', async () => {
    const s = server();
    for (let i = 0; i < 20; i++)
      await s.app.inject({ method: 'GET', url: '/admin/api/devices', headers: { authorization: 'Bearer nope', 'x-forwarded-for': `10.0.0.${i}` } });
    const next = await s.app.inject({ method: 'GET', url: '/admin/api/devices', headers: { authorization: `Bearer ${TOKEN}`, 'x-forwarded-for': '10.9.9.9' } });
    expect(next.statusCode).toBe(429);
  });

  it('limits brand-new devices from one address', async () => {
    const s = server();
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      codes.push((await s.app.inject({ method: 'POST', url: '/v1/checkin', payload: { id } })).statusCode);
    }
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    expect(codes[30]).toBe(429);
  });

  it('gives back a counted message that was never sent, and a damaged file starts restricted', async () => {
    const s = server();
    const dir = tempDir();
    const c = client(s, dir);
    await c.check();
    await s.admin('PATCH', `/admin/api/devices/${c.info().id}`, { status: 'restricted', dailyLimit: 1 });
    await c.check();
    expect(c.takeMessage()).toBeUndefined();
    c.giveBack();
    expect(c.takeMessage()).toBeUndefined();
    expect(c.takeMessage()).toMatch(/limited to 1/);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'control.json'), '{"id": "trunc');
    const reopened = createControl({ url: 'https://control.example', file: join(dir, 'control.json'), version: '1', platform: 'x', fetch: (async () => { throw new Error('offline'); }) as typeof fetch });
    expect(reopened.info().status).toBe('restricted');
    expect(reopened.restricted()).toBe(true);
  });
});

describe('Kairo control: owner changes arrive quickly', () => {
  it('asks every minute while waiting for approval, then every 5 minutes once allowed, and stops', async () => {
    vi.useFakeTimers();
    try {
      let status = 'pending';
      const fetch = vi.fn(async () => new Response(JSON.stringify({ status })));
      const c = createControl({ url: 'http://owner.test', file: join(tempDir(), 'control.json'), version: '1', platform: 'test', fetch });
      c.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(1);
      status = 'active'; // the owner approves this copy
      await vi.advanceTimersByTimeAsync(60_000);
      expect(c.info().status).toBe('active');
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(fetch).toHaveBeenCalledTimes(2); // active: no check before 5 minutes
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetch).toHaveBeenCalledTimes(3);
      c.stop();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
