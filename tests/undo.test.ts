import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatVersions, MAX_VERSION_BYTES, MAX_VERSIONS_PER_FILE, TOOLS } from '@kairo/core';
import { tempDir, toolCtx } from './helpers';

// Undo Everything: earlier versions of files Kairo writes, restorable from the chat.
describe('undo: version snapshots', () => {
  it('keeps the previous bytes of an overwritten file and restores them', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const file = join(out, 'notes.txt');
    writeFileSync(file, 'first');
    store.before(file);
    writeFileSync(file, 'second');

    const [latest] = store.list('notes.txt');
    expect(latest.created).toBe(false);
    expect(latest.bytes).toBe(5);

    store.restore('notes.txt', latest.id);
    expect(readFileSync(file, 'utf8')).toBe('first');
  });

  it('restoring is itself undoable: the state before the restore becomes a version', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const file = join(out, 'a.txt');
    writeFileSync(file, 'one');
    store.before(file);
    writeFileSync(file, 'two');
    store.restore('a.txt', store.list('a.txt')[0].id);
    expect(store.list('a.txt')).toHaveLength(2);

    store.restore('a.txt', store.list('a.txt')[0].id); // back to "two"
    expect(readFileSync(file, 'utf8')).toBe('two');
  });

  it('marks a brand-new file as created and restoring it deletes the file', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const file = join(out, 'new.txt');
    store.before(file);
    writeFileSync(file, 'hello');

    const [v] = store.list('new.txt');
    expect(v.created).toBe(true);
    store.restore('new.txt', v.id);
    expect(existsSync(file)).toBe(false);
  });

  it('caps each file at the newest versions', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const file = join(out, 'count.txt');
    for (let i = 0; i < MAX_VERSIONS_PER_FILE + 5; i++) {
      writeFileSync(file, `v${i}`);
      store.before(file);
    }
    const list = store.list('count.txt');
    expect(list).toHaveLength(MAX_VERSIONS_PER_FILE);
    expect(list[0].bytes).toBeGreaterThan(0);
  });

  it('refuses paths that escape the chat folder', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    expect(() => store.list('../secret.txt')).toThrow();
    expect(() => store.restore('../secret.txt', 'x')).toThrow();
    expect(() => store.list('/etc/passwd')).toThrow();
  });

  it('removes a version that no longer exists instead of silently writing', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    writeFileSync(join(out, 'x.txt'), 'x');
    expect(() => store.restore('x.txt', 'missing-id')).toThrow(/gone/);
  });

  it('records each file a project write creates, so Undo can remove it', async () => {
    const out = tempDir();
    const versions = chatVersions(tempDir(), out);
    const { ctx } = toolCtx({ outDir: out, versions });
    const write = TOOLS.find((t) => t.name === 'write_project')!;
    await write.run({ name: 'Todo', files: [{ path: 'app.js', content: 'console.log(1)' }] }, ctx);

    const [v] = versions.list('Todo/app.js');
    expect(v.created).toBe(true);
    versions.restore('Todo/app.js', v.id);
    expect(existsSync(join(out, 'Todo', 'app.js'))).toBe(false);
  });

  it('lists the versions of every file in a project folder', async () => {
    const out = tempDir();
    const versions = chatVersions(tempDir(), out);
    const { ctx } = toolCtx({ outDir: out, versions });
    const write = TOOLS.find((t) => t.name === 'write_project')!;
    await write.run({ name: 'Site', files: [{ path: 'index.html', content: 'a' }] }, ctx);
    // write_project always makes a new folder, so an overwrite inside a project is simulated here (as edit_code does).
    const page = join(out, 'Site', 'index.html');
    versions.before(page);
    writeFileSync(page, 'b');

    const list = versions.list('Site');
    expect(list.map((v) => v.file)).toEqual(['Site/index.html', 'Site/index.html']);
    versions.restore('Site', list.find((v) => !v.created)!.id);
    expect(readFileSync(join(out, 'Site', 'index.html'), 'utf8')).toBe('a');
  });

  it('says so when a file is too big to keep a copy, and keeps the other versions', () => {
    const out = tempDir();
    const store = chatVersions(tempDir(), out);
    const small = join(out, 'small.txt');
    writeFileSync(small, 'keep me');
    store.before(small);
    writeFileSync(small, 'changed');

    const big = join(out, 'big.bin');
    writeFileSync(big, Buffer.alloc(MAX_VERSION_BYTES + 1));
    store.before(big);
    writeFileSync(big, 'small now');

    const [v] = store.list('big.bin');
    expect(v.skipped).toBe(true);
    expect(() => store.restore('big.bin', v.id)).toThrow(/not kept/);
    store.restore('small.txt', store.list('small.txt')[0].id);
    expect(readFileSync(small, 'utf8')).toBe('keep me');
  });
});
