import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aesCipher, createKeystore } from '@kairo/core';

const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kairo-'));
  const file = join(dir, 'keys.enc');
  return { file, ks: createKeystore(file, aesCipher(join(dir, 'device.key'))) };
};

describe('keystore', () => {
  it('saves a key and reports it as set without returning the value', async () => {
    const { ks } = fresh();
    const status = await ks.setKey('gemini', '  AIza-secret-123  ');
    expect(status).toEqual([
      { provider: 'anthropic', set: false },
      { provider: 'gemini', set: true },
      { provider: 'groq', set: false },
      { provider: 'openrouter', set: false },
      { provider: 'nvidia', set: false },
    ]);
    expect(JSON.stringify(status)).not.toContain('secret');
    expect(await ks.getKey('gemini')).toBe('AIza-secret-123');
  });

  it('never writes the key in plain text', async () => {
    const { ks, file } = fresh();
    await ks.setKey('groq', 'gsk_plaintext_marker');
    expect(readFileSync(file).toString('latin1')).not.toContain('gsk_plaintext_marker');
  });

  it('clears a key when given empty input', async () => {
    const { ks } = fresh();
    await ks.setKey('groq', 'abc');
    const status = await ks.setKey('groq', '   ');
    expect(status.find((s) => s.provider === 'groq')?.set).toBe(false);
  });

  it('rejects unknown providers, non-text and oversized keys', async () => {
    const { ks } = fresh();
    await expect(ks.setKey('openai', 'x')).rejects.toThrow('Unknown provider');
    await expect(ks.setKey('gemini', 42)).rejects.toThrow('Key must be text');
    await expect(ks.setKey('gemini', 'x'.repeat(600))).rejects.toThrow('too long');
  });

  it('refuses a tampered file instead of returning garbage', async () => {
    const { ks, file } = fresh();
    await ks.setKey('gemini', 'abc');
    const data = readFileSync(file);
    data[data.length - 1] ^= 1;
    writeFileSync(file, data);
    await expect(ks.listKeys()).rejects.toThrow();
  });
});
