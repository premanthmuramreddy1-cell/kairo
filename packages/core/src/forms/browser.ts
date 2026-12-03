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
  const taken = new WeakSet<Page>(); // tabs already handed to a chat
  return {
    async newPage(): Promise<Page> {
      const c = await open();
      // Find and reserve in one synchronous step so two chats never share the startup tab.
      const blank = c.pages().find((p) => p.url() === 'about:blank' && !taken.has(p));
      if (blank) return taken.add(blank), blank;
      const page = await c.newPage();
      if (taken.has(page)) return this.newPage(); // another chat grabbed it while it opened
      taken.add(page);
      return page;
    },
    async close() {
      if (context) await (await context.catch(() => undefined))?.close();
      context = undefined;
    },
  };
}
export type FormBrowser = ReturnType<typeof createBrowser>;
