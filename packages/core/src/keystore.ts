import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PROVIDERS, type Provider } from './config.js';
import type { KeyStatus } from './api.js';

// Shells plug in their own encryption: Electron safeStorage on desktop, AES-GCM in web mode.
export interface Cipher {
  encrypt(plain: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

const MAX_KEY_LENGTH = 512;

function writePrivate(file: string, data: Buffer) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data, { mode: 0o600 });
}

// AES-256-GCM with a random device key kept beside the data (0600). File layout: iv | tag | ciphertext.
export function aesCipher(keyFile: string): Cipher {
  if (!existsSync(keyFile)) writePrivate(keyFile, randomBytes(32));
  const key = readFileSync(keyFile);
  return {
    async encrypt(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    async decrypt(data) {
      const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      d.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8');
    },
  };
}

// Stores API keys encrypted on disk. Never returns key values, only whether each is set.
export function createKeystore(file: string, cipher: Cipher) {
  // Decrypted once and kept in memory: every model request reads a key, and the OS keychain is slow.
  // The file's size and change time key the cache, so an edit on disk is always read again.
  let cached: Promise<Partial<Record<Provider, string>>> | undefined;
  let stamp = '';
  const stampOf = () => (existsSync(file) ? `${statSync(file).mtimeMs}:${statSync(file).size}` : 'none');
  const read = (): Promise<Partial<Record<Provider, string>>> => {
    const now = stampOf();
    if (!cached || now !== stamp) {
      stamp = now;
      cached = (async () => (existsSync(file) ? JSON.parse(await cipher.decrypt(readFileSync(file))) : {}))();
      cached.catch(() => (cached = undefined)); // a failed read is retried next time, not remembered
    }
    return cached.then((k) => ({ ...k }));
  };

  const status = (keys: Partial<Record<Provider, string>>): KeyStatus[] =>
    PROVIDERS.map((provider) => ({ provider, set: Boolean(keys[provider]) }));

  // Each save reads the whole file, so saves run one after another or a concurrent one is lost.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job);
    queue = run.catch(() => {});
    return run;
  };

  return {
    async listKeys() {
      return status(await read());
    },
    setKey(provider: unknown, key: unknown) {
      return serial(async () => {
        if (!PROVIDERS.includes(provider as Provider)) throw new Error('Unknown provider');
        if (typeof key !== 'string') throw new Error('Key must be text');
        const trimmed = key.trim();
        if (trimmed.length > MAX_KEY_LENGTH) throw new Error('Key is too long');
        const keys = await read();
        if (trimmed) keys[provider as Provider] = trimmed;
        else delete keys[provider as Provider]; // empty input clears the key
        writePrivate(file, await cipher.encrypt(JSON.stringify(keys)));
        cached = Promise.resolve({ ...keys });
        stamp = stampOf();
        return status(keys);
      });
    },
    removeAll() {
      rmSync(file, { force: true });
      cached = undefined;
    },
    // For the brain only (Phase 1 router); never exposed to the UI.
    async getKey(provider: Provider): Promise<string | undefined> {
      return (await read())[provider];
    },
  };
}
