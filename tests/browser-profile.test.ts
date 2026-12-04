import { describe, expect, it } from 'vitest';
import { createBrowser } from '../packages/core/src/forms/browser';

// A visible Chromium refuses a profile another process holds; headless skips that lock, so the clash is simulated.
const fakeContext = () => {
  const page = { url: () => 'about:blank' };
  return { pages: () => [page], newPage: async () => page, on: () => {}, close: async () => {} } as any;
};

describe('form browser profile', () => {
  it('opens a separate profile when another process holds the usual one', async () => {
    const tried: string[] = [];
    const b = createBrowser({
      profileDir: '/data/browser',
      launch: async (dir) => {
        tried.push(dir);
        if (dir === '/data/browser')
          throw new Error('browserType.launchPersistentContext: Opening in existing browser session.');
        return fakeContext();
      },
    });
    await b.newPage();
    expect(tried).toEqual(['/data/browser', `/data/browser-${process.pid}`]);
  });

  it('does not hide other launch failures, and says not to retry', async () => {
    const b = createBrowser({ profileDir: '/data/browser', launch: async () => Promise.reject(new Error('Executable doesn\'t exist')) });
    await expect(b.newPage()).rejects.toThrow(/Retrying will not help/);
  });
});
