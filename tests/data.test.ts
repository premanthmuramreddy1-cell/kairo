import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  createKairo,
  createMemory,
  searchMessages,
  createProfileStore,
  createRadar,
  createRoutines,
  createSkills,
  createThreadStore,
} from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { tempDir, testCipher } from './helpers';

// Fills one data folder with a little of everything Kairo keeps.
async function seed() {
  const dataDir = tempDir();
  const outRoot = tempDir();
  const cipher = testCipher();
  const threadId = randomUUID();
  await createThreadStore(join(dataDir, 'threads'), cipher).save({
    id: threadId,
    title: 'Scholarship essay',
    folder: 'Essay project', // the chat owns this output folder
    createdAt: 1,
    updatedAt: 1,
    messages: [{ role: 'user', text: 'Help me with my essay', at: 1 }],
  });
  mkdirSync(join(outRoot, 'Essay project'), { recursive: true });
  writeFileSync(join(outRoot, 'Essay project', 'notes.md'), '# notes');
  await createProfileStore(join(dataDir, 'profile.enc'), cipher).set({
    fullName: 'Asha Rao',
    city: 'Pune',
  });
  await createSkills({ file: join(dataDir, 'skills.enc'), cipher }).save(
    'Summarise',
    'Short summaries',
    '1. Read\n2. Shorten',
  );
  await createRadar({ file: join(dataDir, 'radar.enc'), cipher, alert: () => false }).addReminder(
    'Submit form',
    Date.now() + 60_000,
  );
  writeFileSync(
    join(dataDir, 'applications.json'),
    JSON.stringify([
      { title: 'Summer intern', url: 'https://example.com/job', proof: 'Applied on Monday', at: 1 },
    ]),
  );
  const kairo = createKairo({ dataDir, outRoot, cipher, background: false });
  return { kairo, dataDir, outRoot, cipher, threadId };
}

describe('Your data', () => {
  it('summarises chats, files, profile, skills, applications and reminders', async () => {
    const { kairo } = await seed();
    const sum = await kairo.dataSummary();
    expect(sum).toMatchObject({
      chats: 1,
      chatsUnreadable: 0,
      files: 1,
      profileFields: 2,
      skills: 1,
      applications: 1,
      reminders: 1,
      watches: 0,
    });
    expect(sum.fileBytes).toBeGreaterThan(0);
  });

  it('export zip contains chats as readable JSON, files, profile, skills, applications and reminders, never keys', async () => {
    const { kairo, threadId } = await seed();
    await kairo.setKey('gemini', 'test-key-not-real-123456');
    const zip = await JSZip.loadAsync(await kairo.exportEverything());
    const names = Object.keys(zip.files);
    expect(names).toEqual(
      expect.arrayContaining([
        `chats/${threadId}.json`,
        'files/Essay project/notes.md',
        'profile.json',
        'skills.json',
        'reminders.json',
        'applications.json',
      ]),
    );
    expect(names.some((n) => n.includes('keys'))).toBe(false);
    const chat = JSON.parse(await zip.file(`chats/${threadId}.json`)!.async('string'));
    expect(chat.messages[0].text).toBe('Help me with my essay');
    expect(await zip.file('profile.json')!.async('string')).toContain('Asha Rao');
    expect(await zip.file('skills.json')!.async('string')).toContain('Summarise');
    expect(await zip.file('reminders.json')!.async('string')).toContain('Submit form');
    expect(await zip.file('applications.json')!.async('string')).toContain('Summer intern');
  });

  it('a chat that cannot be decrypted is counted and named in the export, not silently dropped', async () => {
    const { kairo, dataDir } = await seed();
    const badId = randomUUID();
    writeFileSync(join(dataDir, 'threads', `${badId}.enc`), 'not encrypted data');
    expect((await kairo.dataSummary()).chatsUnreadable).toBe(1);
    const zip = await JSZip.loadAsync(await kairo.exportEverything());
    expect(await zip.file('chats/unreadable.txt')!.async('string')).toContain(badId);
  });

  it('delete everything also removes the output folder of a chat that cannot be decrypted', async () => {
    const { kairo, outRoot, dataDir } = await seed();
    const badId = randomUUID();
    writeFileSync(join(dataDir, 'threads', `${badId}.enc`), 'not encrypted data');
    const dir = join(outRoot, `Lost chat ${badId}`);
    mkdirSync(dir);
    writeFileSync(join(dir, 'notes.txt'), 'kept by the unreadable chat');
    await kairo.deleteEverything();
    expect(existsSync(dir)).toBe(false);
  });

  it('delete everything removes the browser profile and its per-process fallbacks', async () => {
    const { kairo, dataDir } = await seed();
    for (const n of ['browser', 'browser-4242']) {
      mkdirSync(join(dataDir, n, 'Default'), { recursive: true });
      writeFileSync(join(dataDir, n, 'Default', 'Cookies'), 'session cookie');
    }
    await kairo.deleteEverything();
    expect(existsSync(join(dataDir, 'browser'))).toBe(false);
    expect(existsSync(join(dataDir, 'browser-4242'))).toBe(false);
  });

  it('delete everything removes chats, files, profile, skills, applications and reminders', async () => {
    const { kairo, outRoot, dataDir } = await seed();
    await kairo.deleteEverything();
    expect(await kairo.dataSummary()).toEqual({
      chats: 0,
      chatsUnreadable: 0,
      files: 0,
      fileBytes: 0,
      profileFields: 0,
      skills: 0,
      applications: 0,
      reminders: 0,
      watches: 0,
    });
    expect(await kairo.listThreads()).toEqual([]);
    expect(await kairo.getProfile()).toEqual({});
    expect(await kairo.listSkills()).toEqual([]);
    expect((await kairo.listRadar()).reminders).toEqual([]);
    expect(await kairo.listApplications()).toEqual([]);
    expect(readdirSync(outRoot)).toEqual([]);
    expect(existsSync(join(dataDir, 'applications.json'))).toBe(false);
  });

  it('delete everything also removes stored connection tokens', async () => {
    const { kairo, dataDir } = await seed();
    writeFileSync(join(dataDir, 'integrations.enc'), 'encrypted-connection-tokens');
    await kairo.deleteEverything();
    expect(existsSync(join(dataDir, 'integrations.enc'))).toBe(false);
  });

  it('delete keeps API keys by default and removes them only when asked', async () => {
    const { kairo } = await seed();
    await kairo.setKey('groq', 'test-key-not-real-abcdef');
    await kairo.deleteEverything();
    expect((await kairo.listKeys()).find((k) => k.provider === 'groq')?.set).toBe(true);
    await kairo.setKey('groq', 'test-key-not-real-abcdef');
    await kairo.deleteEverything(true);
    expect((await kairo.listKeys()).find((k) => k.provider === 'groq')?.set).toBe(false);
  });

  it('web delete route passes alsoKeys through and keeps keys when it is absent', async () => {
    const { kairo } = await seed();
    const app = buildServer('t0ken', kairo);
    const auth = { 'x-kairo-token': 't0ken', 'content-type': 'application/json' };
    await kairo.setKey('groq', 'test-key-not-real-abcdef');
    expect(
      (await app.inject({ method: 'POST', url: '/api/data/delete', headers: auth, payload: {} }))
        .statusCode,
    ).toBe(200);
    expect((await kairo.listKeys()).find((k) => k.provider === 'groq')?.set).toBe(true);
    await kairo.setKey('groq', 'test-key-not-real-abcdef');
    const res = await app.inject({
      method: 'POST',
      url: '/api/data/delete',
      headers: auth,
      payload: { alsoKeys: true },
    });
    expect(res.statusCode).toBe(200);
    expect((await kairo.listKeys()).find((k) => k.provider === 'groq')?.set).toBe(false);
  });

  it('web export route returns the zip with the applications file', async () => {
    const { kairo } = await seed();
    const app = buildServer('t0ken', kairo);
    const res = await app.inject({
      url: '/api/data/export',
      headers: { 'x-kairo-token': 't0ken' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const zip = await JSZip.loadAsync(res.rawPayload);
    expect(Object.keys(zip.files)).toContain('applications.json');
  });
});

describe('Your data: review fixes', () => {
  it('export everything includes scheduled routines', async () => {
    const dataDir = tempDir();
    const cipher = testCipher();
    await createRoutines({ file: join(dataDir, 'routines.enc'), cipher, run: async () => '' }).add(
      'Summarise my WhatsApp',
      'every day at 8am',
    );
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher, background: false });
    const zip = await JSZip.loadAsync(await kairo.exportEverything());
    const routines = JSON.parse(await zip.file('routines.json')!.async('string'));
    expect(routines[0].task).toBe('Summarise my WhatsApp');
  });

  it('delete everything also removes files attached to a message that was never sent', async () => {
    const { kairo, outRoot } = await seed();
    await kairo.addAttachment('draft.txt', Buffer.from('private draft').toString('base64'));
    expect(existsSync(join(outRoot, '.uploads'))).toBe(true);
    await kairo.deleteEverything();
    expect(existsSync(join(outRoot, '.uploads'))).toBe(false);
  });
});

describe('long-term memory', () => {
  it('remembers facts across chats, refreshes repeats, refuses secrets and forgets on request', async () => {
    let t = 1;
    const memory = createMemory({
      file: join(tempDir(), 'memory.enc'),
      cipher: testCipher(),
      now: () => t++,
    });
    await memory.add('Studies ECE, 3rd year.');
    await memory.add('Prefers short answers.');
    await memory.add('studies ece,  3rd year.'); // same fact again: one note, now the newest
    expect((await memory.list()).map((m) => m.text)).toEqual([
      'studies ece, 3rd year.',
      'Prefers short answers.',
    ]);
    await expect(memory.add('password: hunter2')).rejects.toThrow('never remembers');
    await memory.remove('Prefers short answers.');
    expect(await memory.list()).toHaveLength(1);
  });

  it('keeps both notes when two saves run at once', async () => {
    const file = join(tempDir(), 'memory.enc');
    const cipher = testCipher();
    const memory = createMemory({ file, cipher });
    await Promise.all([memory.add('Studies ECE.'), memory.add('Exam on 12 December.')]);
    const texts = (await createMemory({ file, cipher }).list()).map((n) => n.text).sort();
    expect(texts).toEqual(['Exam on 12 December.', 'Studies ECE.']);
  });

  it('after a failed write, lists only what is on disk and still saves the next note', async () => {
    const file = join(tempDir(), 'memory.enc');
    const cipher = testCipher();
    let fail = true;
    const flaky = {
      ...cipher,
      encrypt: (t: string) =>
        fail ? ((fail = false), Promise.reject(new Error('disk full'))) : cipher.encrypt(t),
    };
    const memory = createMemory({ file, cipher: flaky });
    await expect(memory.add('Lost note.')).rejects.toThrow('disk full');
    expect(await memory.list()).toEqual([]);
    await memory.add('Kept note.');
    expect((await createMemory({ file, cipher }).list()).map((n) => n.text)).toEqual([
      'Kept note.',
    ]);
  });

  it('finds an earlier chat by keywords, newest first, one excerpt per chat', () => {
    const chat = (title: string, updatedAt: number, ...texts: string[]) => ({
      title,
      updatedAt,
      messages: texts.map((text) => ({ role: 'user', text })),
    });
    const hits = searchMessages(
      [
        chat('Old', 1, 'DBMS project due friday', 'dbms project again'),
        chat('New', 2, 'my DBMS mini project is on hostels'),
        chat('Other', 3, 'physics notes'),
      ],
      'dbms project',
    );
    expect(hits.map((h) => h.title)).toEqual(['New', 'Old']);
    expect(hits[0].excerpt).toContain('DBMS mini project');
    expect(searchMessages([chat('x', 1, 'a')], ' ')).toEqual([]);
  });

  it('is exported with everything and wiped by delete everything', async () => {
    const dataDir = tempDir();
    const cipher = testCipher();
    await createMemory({ file: join(dataDir, 'memory.enc'), cipher }).add('Exam on 12 December.');
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher, background: false });
    const zip = await JSZip.loadAsync(await kairo.exportEverything());
    expect(JSON.parse(await zip.file('memory.json')!.async('string'))[0].text).toBe(
      'Exam on 12 December.',
    );
    expect(await kairo.listMemories()).toHaveLength(1);
    await kairo.deleteEverything();
    expect(await kairo.listMemories()).toEqual([]);
  });
});
