import type { BrowserContext, Page } from 'playwright-core';

// One persistent Chromium profile (logins survive restarts), shown on screen so the user can watch
// and take over for CAPTCHAs, OTPs, logins and payments. Each task gets its own tab.
export function createBrowser(opts: {
  profileDir: string;
  headless?: boolean;
  launch?: (dir: string) => Promise<BrowserContext>; // tests
}) {
  let context: Promise<BrowserContext> | undefined;
  const launch =
    opts.launch ??
    ((dir: string) =>
      // Loaded on first use: playwright is heavy and most sessions never open a form.
      import('playwright-core').then(({ chromium }) =>
        chromium.launchPersistentContext(dir, {
          headless: opts.headless ?? false,
          viewport: { width: 1100, height: 800 },
        }),
      ));
  // Another process already holds the profile (a second Kairo, or one that did not shut down): use a
  // separate profile so forms still open. Saved site logins are not shared with it.
  const busy = (e: unknown) => /existing browser session|ProcessSingleton|profile is already in use/i.test(String((e as Error)?.message));
  const open = () =>
    (context ??= launch(opts.profileDir)
      .catch((e) => (busy(e) ? launch(`${opts.profileDir}-${process.pid}`) : Promise.reject(e)))
      .then((c) => {
        c.on('close', () => (context = undefined));
        return c;
      })
      .catch((e) => {
        context = undefined;
        throw new Error(
          `Could not open the browser: ${(e as Error).message.split('\n')[0]}. Retrying will not help: tell the user and stop.`,
        );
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
    isOpen: () => context !== undefined,
    async close() {
      if (context) await (await context.catch(() => undefined))?.close();
      context = undefined;
    },
  };
}
export type FormBrowser = ReturnType<typeof createBrowser>;
