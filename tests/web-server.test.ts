import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createKairo } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { tempDir, testCipher } from './helpers';

const outRoot = tempDir();
const app = buildServer('t0ken', createKairo({ dataDir: tempDir(), outRoot, cipher: testCipher() }));
const auth = { 'x-kairo-token': 't0ken' };

describe('web server', () => {
  it('rejects requests without the session token, in header or query', async () => {
    expect((await app.inject({ url: '/api/keys' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/keys', headers: { 'x-kairo-token': 'nope!' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/threads?token=wrong' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/threads?token=t0ken' })).statusCode).toBe(200);
  });

  it('saves a key with the token and returns only status', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/keys', headers: auth, payload: { provider: 'openrouter', key: 'sk-or-xyz' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('sk-or-xyz');
    expect(res.json()).toContainEqual({ provider: 'openrouter', set: true });
  });

  it('returns 400 with a plain message for bad input', async () => {
    const bad = await app.inject({ method: 'POST', url: '/api/keys', headers: auth, payload: { provider: 'evil', key: 'x' } });
    expect(bad.json()).toEqual({ error: 'Unknown provider' });
    const empty = await app.inject({ method: 'POST', url: '/api/send', headers: auth, payload: { text: ' ' } });
    expect(empty.statusCode).toBe(400);
  });

  it('downloads Kairo files only from its output folder', async () => {
    const file = join(outRoot, 'chat', 'my notes.txt');
    await import('node:fs').then((fs) => fs.mkdirSync(join(outRoot, 'chat'), { recursive: true }));
    writeFileSync(file, 'hello');
    const ok = await app.inject({ url: `/api/file?token=t0ken&path=${encodeURIComponent(file)}` });
    expect(ok.body).toBe('hello');
    expect(ok.headers['content-disposition']).toBe("attachment; filename*=UTF-8''my%20notes.txt");
    const evil = await app.inject({ url: `/api/file?token=t0ken&path=${encodeURIComponent('/etc/passwd')}` });
    expect(evil.statusCode).toBe(400);
  });
});
