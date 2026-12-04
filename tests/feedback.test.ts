import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildReport, createKairo, createThreadStore, redact } from '@kairo/core';
import { tempDir, testCipher } from './helpers';

describe('redact', () => {
  it.each([
    ['sk-proj-abcdefgh12345678', '[key]'],
    ['key sk-ant-api03-abcdefgh', 'key [key]'],
    ['gsk_abcdefghijklmnop', '[key]'],
    ['AIzaSyD-1234567890abcdefghijklmnop', '[key]'],
    ['nvapi-abcdefghijklmnop', '[key]'],
    ['Authorization: Bearer abc.def-ghi123456', 'Authorization: Bearer [token]'],
    ['mail jane.doe@school.edu now', 'mail [email] now'],
    ['call +91 9876543210', 'call [phone]'],
    ['call (555) 123-4567', 'call [phone]'],
    ['otp 1234567890123', 'otp [number]'],
    ['Version 0.4.1 works', 'Version 0.4.1 works'],
  ])('hides %j', (input, expected) => {
    expect(redact(input, '/Users/someone')).toBe(expected);
  });

  it('turns paths under the home folder into ~', () => {
    expect(redact('saved /Users/someone/Documents/Kairo/a.pdf', '/Users/someone')).toBe('saved ~/Documents/Kairo/a.pdf');
  });
});

describe('problem report', () => {
  it('keeps the last 50 events and the last error, and redacts the text', () => {
    const events = Array.from({ length: 60 }, (_, i) => ({ type: `step${i}`, at: i }));
    const report = buildReport({ version: '1.2.3', platform: 'darwin', events, lastError: 'key sk-abcdefgh12345678 failed', now: 0 });
    expect(report).toContain('Version: 1.2.3');
    expect(report).toContain('Last error: key [key] failed');
    expect(report).not.toMatch(/ step9$/m);
    expect(report).toMatch(/ step10$/m);
    expect(report).toMatch(/ step59$/m);
  });

  it('is built by the service without the home folder or raw keys', async () => {
    const dataDir = tempDir();
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher: testCipher(), background: false });
    const report = await kairo.problemReport();
    expect(report).toContain('Kairo problem report');
    expect(report).not.toContain(homedir());
    await kairo.close();
  });
});

describe('reply feedback', () => {
  it('saves thumbs down with a short note on the reply and reads it back', async () => {
    const dataDir = tempDir();
    const cipher = testCipher();
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher, background: false });
    const id = randomUUID();
    await createThreadStore(join(dataDir, 'threads'), cipher).save({
      id,
      title: 'Plants',
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { role: 'user', text: 'why?', at: 1 },
        { role: 'assistant', text: 'because', at: 2 },
      ],
    });

    await kairo.setFeedback(id, 2, 'down', '  too vague  ');
    const saved = await kairo.getThread(id);
    expect(saved?.messages[1].feedback).toEqual({ rating: 'down', comment: 'too vague' });
    expect(saved?.messages[0].feedback).toBeUndefined();

    await kairo.setFeedback(id, 2, 'up');
    expect((await kairo.getThread(id))?.messages[1].feedback).toEqual({ rating: 'up' });

    await expect(kairo.setFeedback(id, 99, 'up')).rejects.toThrow('not found');
    await expect(kairo.setFeedback(id, 2, 'meh')).rejects.toThrow('thumbs');
    await kairo.close();
  });

  it('keeps thumbs set during a run and keeps the run reply when feedback lands mid-run', async () => {
    const dir = join(tempDir(), 'threads');
    const store = createThreadStore(dir, testCipher());
    const id = randomUUID();
    await store.save({
      id,
      title: 'Plants',
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { role: 'user', text: 'why?', at: 1 },
        { role: 'assistant', text: 'because', at: 2 },
      ],
    });
    const runSnapshot = (await store.get(id))!; // the run loaded the thread before feedback arrived
    await Promise.all([
      store.setFeedback(id, 2, { rating: 'down', comment: 'vague' }),
      store.save({
        ...runSnapshot,
        messages: [...runSnapshot.messages, { role: 'user', text: 'more', at: 3 }, { role: 'assistant', text: 'new', at: 4 }],
      }),
    ]);
    const after = await store.get(id);
    expect(after?.messages.map((m) => m.text)).toEqual(['why?', 'because', 'more', 'new']);
    expect(after?.messages[1].feedback).toEqual({ rating: 'down', comment: 'vague' });
    expect(await store.setFeedback(id, 99, { rating: 'up' })).toBe(false);
  });
});
