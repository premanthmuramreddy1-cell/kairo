import { describe, expect, it, vi } from 'vitest';
import { createRadar, createWhatsApp } from '@kairo/core';
import { join } from 'node:path';
import { tempDir, testCipher } from './helpers';

// Watches resolve the host before every check: answer with a public address, not the real DNS.
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) }));

describe('earlier WhatsApp chats', () => {
  it('are searched on this computer: upcoming dates are listed and nothing goes to a model', async () => {
    const handlers: Record<string, (x: any) => unknown> = {};
    const classify = vi.fn(async () => []);
    const alerts: { body: string }[] = [];
    const wa = createWhatsApp({
      file: join(tempDir(), 'wa.enc'),
      inboxFile: join(tempDir(), 'inbox.enc'),
      cipher: testCipher(),
      classify,
      alert: (a) => (alerts.push(a), true),
      makeSocket: (async () => ({ ev: { on: (name: string, fn: (x: any) => unknown) => (handlers[name] = fn) }, end: () => {}, user: {} })) as never,
      qrImage: async () => 'qr',
    });
    await wa.link();
    const at = Math.floor(Date.now() / 1000) - 3600;
    const soon = new Date(Date.now() + 9 * 86_400_000);
    const date = `${soon.getDate()} ${soon.toLocaleString('en-US', { month: 'long' })}`;
    const msg = (id: string, text: string) => ({ key: { remoteJid: '91@s.whatsapp.net', id }, messageTimestamp: at, pushName: 'Ravi', message: { conversation: text } });
    await handlers['messaging-history.set']({ messages: [msg('1', `submit the lab record by ${date}`), msg('2', 'how are you'), msg('3', `your OTP for the exam on ${date} is 123456`)] });
    const items = await wa.inbox();
    expect(items.map((i) => i.id)).toEqual(['91@s.whatsapp.net:1']);
    expect(items[0]).toMatchObject({ important: true, kind: 'submission' });
    expect(classify).not.toHaveBeenCalled();
    expect(alerts.map((a) => a.body)).toEqual(['Found 1 upcoming date in your earlier messages']);
    wa.stop?.();
  });
});

describe('watched pages', () => {
  it('keeps what was new, with a summary, and ignores changing numbers', async () => {
    let page = '<p>Notices</p><p>Views: 100</p>';
    let t = 1_000_000;
    const alerts: { body: string }[] = [];
    const radar = createRadar({
      file: join(tempDir(), 'radar.enc'),
      cipher: testCipher(),
      fetch: vi.fn(async () => new Response(page, { headers: { 'content-type': 'text/html' } })) as never,
      alert: (a) => (alerts.push(a), true),
      now: () => t,
      summarize: async () => 'Exam results are out.',
    });
    await radar.addWatch('https://example.com/notices', 'College', 15);
    await radar.tick();
    page = '<p>Notices</p><p>Views: 250</p><p>Semester results published on 14 December</p>';
    t += 20 * 60_000;
    await radar.tick();
    const [watch] = (await radar.list()).watches;
    expect(watch.updates![0].lines).toEqual(['Semester results published on 14 December']);
    expect(alerts.at(-1)!.body).toBe('Exam results are out.');
  });
});
