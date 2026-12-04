import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  chatVersions,
  createKeystore,
  createPreviewServer,
  createRadar,
  createRoutines,
  createTemplateStore,
  TOOLS,
} from '@kairo/core';
import { tempDir, testCipher, toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

describe('Radar: a damaged file does not crash the app', () => {
  it('starting the background checks on an unreadable radar.enc raises no unhandled error', async () => {
    const file = join(tempDir(), 'radar.enc');
    writeFileSync(file, 'not an encrypted file');
    const radar = createRadar({ file, cipher: testCipher(), alert: () => true });
    const crashes: unknown[] = [];
    const onCrash = (e: unknown) => crashes.push(e);
    process.on('unhandledRejection', onCrash);
    try {
      radar.start();
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      radar.stop();
      process.off('unhandledRejection', onCrash);
    }
    expect(crashes).toEqual([]);
  });
});

describe('Routines: erasure stops runs', () => {
  it('a routine erased while a tick is running is not run afterwards', async () => {
    let clock = new Date(2026, 11, 4, 7, 0).getTime();
    const runs: string[] = [];
    const routines = createRoutines({
      file: join(tempDir(), 'routines.enc'),
      cipher: testCipher(),
      now: () => clock,
      run: async (task) => {
        runs.push(task);
        if (task === 'First') await routines.clear(); // the user deletes everything mid-tick
        return 'chat';
      },
    });
    await routines.add('First', 'every day at 8am');
    await routines.add('Second', 'every day at 8am');
    clock = new Date(2026, 11, 4, 8, 0).getTime();
    await routines.tick();
    expect(runs).toEqual(['First']);
    expect(await routines.list()).toEqual([]);
  });
});

describe('Form templates: erasure', () => {
  it('clear removes every saved template', async () => {
    const file = join(tempDir(), 'form-templates.enc');
    const templates = createTemplateStore(file, testCipher());
    await templates.save('example.com/apply', [{ field: 'name', use: 'full_name' } as any]);
    await templates.clear();
    expect(existsSync(file)).toBe(false);
    expect(await templates.get('example.com/apply')).toEqual([]);
  });
});

describe('Undo: snapshots in the same millisecond', () => {
  it('restores the newer of two snapshots taken at the same millisecond', () => {
    const dir = tempDir();
    const out = tempDir();
    const file = join(out, 'f.txt');
    const versions = chatVersions(join(dir, 'v'), out);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      writeFileSync(file, 'one');
      versions.before(file); // keeps "one"
      writeFileSync(file, 'two');
      versions.before(file); // keeps "two", same millisecond
      writeFileSync(file, 'three');
      const [newest] = versions.list('f.txt');
      versions.restore('f.txt', newest.id);
      expect(readFileSync(file, 'utf8')).toBe('two');
    } finally {
      now.mockRestore();
    }
  });
});

describe('Charts and study packs: Undo', () => {
  it('a new chart is recorded as a version so Undo can offer it', async () => {
    const out = tempDir();
    const versions = chatVersions(tempDir(), out);
    const { ctx } = toolCtx({ outDir: out, versions });
    const r = await tool('make_chart').run(
      { type: 'bar', title: 'Sales', labels: ['A', 'B'], series: [{ name: 'x', values: [1, 2] }] },
      ctx,
    );
    expect(versions.list(r.file!.name)).toHaveLength(1);
  });

  it('a new study pack is recorded as a version so Undo can offer it', async () => {
    const out = tempDir();
    const versions = chatVersions(tempDir(), out);
    const { ctx } = toolCtx({ outDir: out, versions });
    const r = await tool('study_pack').run(
      { title: 'Cells', flashcards: [{ front: 'Cell?', back: 'Smallest unit of life' }] },
      ctx,
    );
    expect(versions.list(r.file!.name)).toHaveLength(1);
  });
});

describe('Keys: concurrent saves', () => {
  it('saving two provider keys at the same time keeps both', async () => {
    const keystore = createKeystore(join(tempDir(), 'keys.enc'), testCipher());
    await Promise.all([
      keystore.setKey('gemini', 'gemini-key'),
      keystore.setKey('groq', 'groq-key'),
    ]);
    const set = (await keystore.listKeys()).filter((k) => k.set).map((k) => k.provider);
    expect(set.sort()).toEqual(['gemini', 'groq']);
  });
});

describe('Preview: simultaneous first requests', () => {
  it('two first previews at once both get a usable address', async () => {
    const root = tempDir();
    const page = join(root, 'index.html');
    writeFileSync(page, '<p>hi</p>');
    const preview = createPreviewServer(root);
    try {
      const [a, b] = await Promise.all([preview.urlFor(page), preview.urlFor(page)]);
      expect(a).not.toMatch(/:0\//);
      expect(b).not.toMatch(/:0\//);
      expect((await fetch(b)).status).toBe(200);
    } finally {
      await preview.close();
    }
  });
});
