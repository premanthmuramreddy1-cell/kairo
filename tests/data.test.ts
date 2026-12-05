import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  createKairo,
  createProfileStore,
  createRadar,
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
