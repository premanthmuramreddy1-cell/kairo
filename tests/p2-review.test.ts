import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aesCipher, chatVersions, createKeystore, createPreviewServer, TOOLS } from '@kairo/core';
import { tempDir, toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

afterEach(() => vi.useRealTimers());

describe('undo: snapshots taken in the same millisecond', () => {
  it('restores the newer of two snapshots that share a timestamp', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const file = join(out, 'a.txt');
    writeFileSync(file, 'one');
    store.before(file); // keeps "one"
    writeFileSync(file, 'two');
    store.before(file); // keeps "two", same millisecond
    writeFileSync(file, 'three');

    store.restore('a.txt', store.list('a.txt')[0].id);
    expect(readFileSync(file, 'utf8')).toBe('two');
  });

  it('lists a folder newest-first when files saved in the same millisecond', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    mkdirSync(join(out, 'site'));
    const a = join(out, 'site', 'a.txt');
    const b = join(out, 'site', 'b.txt');
    writeFileSync(a, 'one');
    store.before(a); // a's first save
    writeFileSync(b, 'x');
    store.before(b); // b saved next
    writeFileSync(a, 'two');
    store.before(a); // a saved last, same millisecond

    expect(store.list('site')[0].file).toBe(join('site', 'a.txt'));
  });
});

describe('charts and study packs record a version', () => {
  it('make_chart records a version so Undo can offer it', async () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const { ctx } = toolCtx({ outDir: out, versions: store });
    await tool('make_chart').run(
      { type: 'bar', title: 'Sales', labels: ['a', 'b'], series: [{ name: 's', values: [1, 2] }] },
      ctx,
    );
    expect(store.list('Sales.svg')).toHaveLength(1);
  });

  it('study_pack records a version so Undo can offer it', async () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const { ctx } = toolCtx({ outDir: out, versions: store });
    await tool('study_pack').run({ title: 'Cells', flashcards: [{ front: 'q', back: 'a' }] }, ctx);
    expect(store.list('study-cells.html')).toHaveLength(1);
  });
});

describe('keystore saves', () => {
  const fresh = (cipher = aesCipher(join(tempDir(), 'device.key'))) => {
    const file = join(tempDir(), 'keys.enc');
    return { file, ks: createKeystore(file, cipher) };
  };

  it('keeps both keys when two providers are saved at once', async () => {
    const { ks } = fresh();
    await Promise.all([ks.setKey('gemini', 'AIza-one'), ks.setKey('groq', 'gsk-two')]);
    expect(await ks.getKey('gemini')).toBe('AIza-one');
    expect(await ks.getKey('groq')).toBe('gsk-two');
  });

  it('still saves later keys after a failed write', async () => {
    const real = aesCipher(join(tempDir(), 'device.key'));
    let failNext = true;
    const flaky = {
      ...real,
      encrypt: async (plain: string) => {
        if (failNext) {
          failNext = false;
          throw new Error('disk full');
        }
        return real.encrypt(plain);
      },
    };
    const { ks } = fresh(flaky);
    await expect(ks.setKey('gemini', 'AIza-one')).rejects.toThrow('disk full');
    await ks.setKey('groq', 'gsk-two');
    expect(await ks.getKey('groq')).toBe('gsk-two');
  });
});

describe('preview server', () => {
  it('two first requests both get a real port', async () => {
    const root = tempDir();
    writeFileSync(join(root, 'index.html'), '<h1>hi</h1>');
    const preview = createPreviewServer(root);
    const page = join(root, 'index.html');
    const [a, b] = await Promise.all([preview.urlFor(page), preview.urlFor(page)]);
    expect(a).not.toMatch(/:0\//);
    expect(b).not.toMatch(/:0\//);
    await preview.close();
  });
});
