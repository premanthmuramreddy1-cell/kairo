import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createKairo, type KairoEvent } from '@kairo/core';
import { modelReply, tempDir, testCipher } from './helpers';

const until = (kairo: ReturnType<typeof createKairo>, type: KairoEvent['type']) =>
  new Promise<KairoEvent>((resolve) => {
    const off = kairo.onEvent((e) => e.type === type && (off(), resolve(e)));
  });

describe('kairo service', () => {
  it('makes a deck end to end, switches to Groq when the Gemini key is revoked, and keeps the thread on disk', async () => {
    const dataDir = tempDir();
    const outRoot = tempDir();
    const cipher = testCipher();
    const deck = {
      title: 'Photosynthesis',
      slides: [
        { layout: 'title', title: 'Photosynthesis' },
        { layout: 'bullets', title: 'Basics', bullets: ['Light to sugar'] },
      ],
    };
    let groqStep = 0;
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('googleapis')) return new Response('{"error":"API key revoked"}', { status: 401 });
      return groqStep++ === 0 ? modelReply({ calls: [['make_presentation', deck]] }) : modelReply({ content: 'Your deck is ready.' });
    });
    const kairo = createKairo({ dataDir, outRoot, cipher, fetch: fetch as typeof globalThis.fetch });
    await kairo.setKey('gemini', 'revoked-key');
    await kairo.setKey('groq', 'groq-key');

    const events: KairoEvent[] = [];
    kairo.onEvent((e) => events.push(e));
    const done = until(kairo, 'done');
    const { threadId } = await kairo.send(null, 'Make a 2-slide PPT on photosynthesis');
    await done;

    expect(events.some((e) => e.type === 'error')).toBe(false); // the user never sees the Gemini failure
    expect(events.filter((e) => e.type === 'model').map((e: any) => e.provider)).toEqual(['groq', 'groq']);
    const file = events.find((e) => e.type === 'file') as Extract<KairoEvent, { type: 'file' }>;
    expect(file.file.path.startsWith(join(outRoot, 'Make a 2-slide PPT on photosynthesis'))).toBe(true);
    expect(kairo.resolveFile(file.file.path)).toBe(file.file.path);

    // "Close and reopen": a fresh service over the same folder sees the whole thread.
    const reopened = createKairo({ dataDir, outRoot, cipher, fetch: fetch as typeof globalThis.fetch });
    expect((await reopened.listThreads()).map((t) => t.id)).toEqual([threadId]);
    const thread = await reopened.getThread(threadId);
    expect(thread!.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(thread!.messages[1]).toMatchObject({ text: 'Your deck is ready.', model: 'openai/gpt-oss-120b' });
    expect(thread!.messages[1].files).toHaveLength(1);
    expect(thread!.messages[1].steps!.map((s) => s.type)).toContain('tool:end');
  });

  it('shows one plain error when no provider works, and saves it in the thread', async () => {
    const kairo = createKairo({ dataDir: tempDir(), outRoot: tempDir(), cipher: testCipher(), fetch: vi.fn() as any });
    const err = until(kairo, 'error');
    const done = until(kairo, 'done');
    const { threadId } = await kairo.send(null, 'hello');
    expect(((await err) as any).message).toContain('Add a free Gemini, Groq, OpenRouter or NVIDIA key');
    await done;
    expect((await kairo.getThread(threadId))!.messages).toHaveLength(2);
  });

  it('validates input and refuses files outside the output folder', async () => {
    const kairo = createKairo({ dataDir: tempDir(), outRoot: tempDir(), cipher: testCipher() });
    await expect(kairo.send(null, '   ')).rejects.toThrow('Type a message');
    await expect(kairo.send('../../etc/passwd', 'hi')).rejects.toThrow('Unknown thread');
    expect(() => kairo.resolveFile('/etc/passwd')).toThrow('not one Kairo made');
  });
});
