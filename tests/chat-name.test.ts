import { describe, expect, it, vi } from 'vitest';
import { createKairo, type KairoEvent } from '@kairo/core';
import { modelReply, tempDir, testCipher } from './helpers';

describe('a chat that makes something', () => {
  it('takes the name of what it made', async () => {
    const replies: Parameters<typeof modelReply>[0][] = [{ calls: [['make_document', { title: 'Tides Explained', sections: [{ heading: 'Moon', paragraphs: ['The Moon pulls the sea.'] }] }]] }, { content: 'Done.' }];
    const fetch = vi.fn(async () => modelReply(replies.shift() ?? { content: 'Done.' }));
    const kairo = createKairo({ dataDir: tempDir(), outRoot: tempDir(), cipher: testCipher(), background: false, fetch: fetch as unknown as typeof globalThis.fetch });
    await kairo.setKey('groq', 'groq-key');
    const done = new Promise<void>((resolve) => {
      const off = kairo.onEvent((e: KairoEvent) => e.type === 'done' && (off(), resolve()));
    });
    const { threadId } = await kairo.send(null, 'write me a word document about how tides work please', false, []);
    await done;
    expect((await kairo.getThread(threadId))!.title).toBe('Tides Explained');
  });
});
