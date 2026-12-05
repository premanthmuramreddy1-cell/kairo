import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createThreadStore, type Cipher } from '@kairo/core';
import { tempDir, testCipher } from './helpers';

// Counts decrypts, to prove list() does not re-read chats that did not change.
function counting(): Cipher & { decrypts: number } {
  const inner = testCipher();
  const c = {
    decrypts: 0,
    encrypt: (t: string) => inner.encrypt(t),
    decrypt: (b: Buffer) => (c.decrypts++, inner.decrypt(b)),
  };
  return c;
}

describe('thread list cache', () => {
  it('decrypts only changed chats, and sees renames, pins and deletes', async () => {
    const dir = tempDir();
    const cipher = counting();
    const store = createThreadStore(dir, cipher);
    const a = store.create('First chat');
    const b = store.create('Second chat');
    await store.save(a);
    await store.save(b);

    expect((await store.list()).map((t) => t.title).sort()).toEqual(['First chat', 'Second chat']);
    cipher.decrypts = 0;
    await store.list();
    expect(cipher.decrypts).toBe(0); // nothing changed, nothing decrypted

    await store.patch(a.id, (t) => ((t.title = 'Renamed'), (t.pinned = true)));
    cipher.decrypts = 0;
    const listed = await store.list();
    expect(cipher.decrypts).toBe(1); // only the changed chat
    expect(listed.find((t) => t.id === a.id)).toMatchObject({ title: 'Renamed', pinned: true });

    rmSync(join(dir, `${b.id}.enc`));
    expect((await store.list()).map((t) => t.id)).toEqual([a.id]);
  });

  it('leaves an unreadable chat out of the list instead of failing', async () => {
    const dir = tempDir();
    const store = createThreadStore(dir, testCipher());
    const a = store.create('Good');
    await store.save(a);
    writeFileSync(join(dir, '00000000-0000-0000-0000-000000000000.enc'), 'not encrypted');
    expect((await store.list()).map((t) => t.title)).toEqual(['Good']);
  });
});
