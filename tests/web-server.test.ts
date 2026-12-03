import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aesCipher, createKeystore } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';

const dir = mkdtempSync(join(tmpdir(), 'kairo-web-'));
const app = buildServer('t0ken', createKeystore(join(dir, 'k'), aesCipher(join(dir, 'd'))));

describe('web server', () => {
  it('rejects requests without the session token', async () => {
    expect((await app.inject({ url: '/api/keys' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/keys', headers: { 'x-kairo-token': 'nope!' } })).statusCode).toBe(401);
  });

  it('saves a key with the token and returns only status', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { 'x-kairo-token': 't0ken' },
      payload: { provider: 'openrouter', key: 'sk-or-xyz' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('sk-or-xyz');
    expect(res.json()).toContainEqual({ provider: 'openrouter', set: true });
  });

  it('returns 400 with a plain message for a bad provider', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { 'x-kairo-token': 't0ken' },
      payload: { provider: 'evil', key: 'x' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Unknown provider');
  });
});
