import { chromium, type BrowserContext, type Page } from 'playwright-core';

// One persistent Chromium profile (logins survive restarts), shown on screen so the user can watch
// and take over for CAPTCHAs, OTPs, logins and payments. Each task gets its own tab.
export function createBrowser(opts: { profileDir: string; headless?: boolean }) {
  let context: Promise<BrowserContext> | undefined;
  const open = () =>
    (context ??= chromium
      .launchPersistentContext(opts.profileDir, {
        headless: opts.headless ?? false,
        viewport: { width: 1100, height: 800 },
      })
      .then((c) => {
        c.on('close', () => (context = undefined));
        return c;
      })
      .catch((e) => {
        context = undefined;
        throw new Error(`Could not open the browser: ${(e as Error).message.split('\n')[0]}`);
      }));
  return {
    async newPage(): Promise<Page> {
      const c = await open();
      const blank = c.pages().find((p) => p.url() === 'about:blank');
      return blank ?? c.newPage();
    },
    async close() {
      if (context) await (await context.catch(() => undefined))?.close();
      context = undefined;
    },
  };
}
export type FormBrowser = ReturnType<typeof createBrowser>;
