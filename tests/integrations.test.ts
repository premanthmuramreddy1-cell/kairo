import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createGeminiKey, createIntegrations, createKairo, GOOGLE_SCOPES, TOOLS } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { tempDir, testCipher, toolCtx } from './helpers';

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const CLIENT = '123-abc.apps.googleusercontent.com';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const idToken = (email: string) =>
  `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.y`;

// A fake Google/GitHub on the other end of fetch; records every call.
function fakeApis(
  handlers: Record<string, (init: RequestInit, url: string) => Response | Promise<Response>>,
) {
  const calls: { url: string; method: string; body?: any }[] = [];
  const fetch = (async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const raw = init.body;
    calls.push({
      url,
      method,
      body:
        typeof raw === 'string'
          ? raw.startsWith('{')
            ? JSON.parse(raw)
            : raw
          : raw instanceof URLSearchParams
            ? Object.fromEntries(raw)
            : raw,
    });
    const key = Object.keys(handlers)
      .filter((k) => `${method} ${url}`.startsWith(k))
      .sort((x, y) => y.length - x.length)[0]; // most specific
    if (!key) throw new Error(`unexpected ${method} ${url}`);
    return handlers[key](init, url);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

async function connectedGoogle(extra: Parameters<typeof fakeApis>[0] = {}) {
  const apis = fakeApis({
    'POST https://oauth2.googleapis.com/token': (init) => {
      const b = Object.fromEntries(init.body as URLSearchParams);
      return b.grant_type === 'authorization_code'
        ? json({
            access_token: 'at-1',
            expires_in: 3600,
            refresh_token: 'rt-secret-1',
            id_token: idToken('asha@example.com'),
          })
        : json({ access_token: 'at-2', expires_in: 3600 });
    },
    ...extra,
  });
  const file = join(tempDir(), 'integrations.enc');
  const cipher = testCipher();
  const integrations = createIntegrations({ file, cipher, fetch: apis.fetch });
  const { url } = await integrations.googleConnect(CLIENT, 'GOCSPX-secret-value');
  const u = new URL(url);
  const cb = new URL(u.searchParams.get('redirect_uri')!);
  cb.searchParams.set('state', u.searchParams.get('state')!);
  cb.searchParams.set('code', 'auth-code');
  const res = await fetch(cb);
  return {
    integrations,
    apis,
    file,
    cipher,
    url: u,
    callbackStatus: res.status,
    callbackText: await res.text(),
  };
}

describe('Google connection', () => {
  it('signs in with PKCE through a one-shot local callback and keeps the tokens encrypted', async () => {
    const { integrations, apis, file, url, callbackStatus, callbackText } = await connectedGoogle();
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPES.join(' '));
    expect(GOOGLE_SCOPES.join(' ')).not.toMatch(/gmail\.send|auth\/drive(\s|$)|gmail\.modify/); // drafts and own files only
    expect(url.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(callbackStatus).toBe(200);
    expect(callbackText).toContain('Google is connected');
    const exchange = apis.calls.find((c) => c.body?.grant_type === 'authorization_code')!;
    const challenge = createHash('sha256').update(exchange.body.code_verifier).digest('base64url');
    expect(challenge).toBe(url.searchParams.get('code_challenge'));
    expect(await integrations.status()).toEqual({
      google: { configured: true, connected: true, email: 'asha@example.com' },
      github: { connected: false },
      oneClick: { google: false, github: false },
    });
    expect(readFileSync(file).toString()).not.toContain('rt-secret-1');
  });

  it('ignores a callback with the wrong state, and refuses bad client IDs in plain words', async () => {
    const apis = fakeApis({});
    const integrations = createIntegrations({
      file: join(tempDir(), 'i.enc'),
      cipher: testCipher(),
      fetch: apis.fetch,
    });
    await expect(integrations.googleConnect('nope', 'GOCSPX-secret-value')).rejects.toThrow(
      '.apps.googleusercontent.com',
    );
    const { url } = await integrations.googleConnect(CLIENT, 'GOCSPX-secret-value');
    const cb = new URL(new URL(url).searchParams.get('redirect_uri')!);
    cb.searchParams.set('state', 'forged');
    cb.searchParams.set('code', 'stolen');
    expect((await fetch(cb)).status).toBe(400);
    expect(apis.calls).toEqual([]); // no token exchange
    expect((await integrations.status()).google.connected).toBe(false);
    integrations.close();
  });

  it('refreshes the access token once on 401 and explains revoked access', async () => {
    let n = 0;
    const { integrations } = await connectedGoogle({
      'GET https://www.googleapis.com/ping': () => (n++ === 0 ? json({}, 401) : json({ ok: true })),
    });
    expect(
      await (await integrations.googleFetch('https://www.googleapis.com/ping')).json(),
    ).toEqual({ ok: true });

    const revoked = await connectedGoogle({
      'GET https://www.googleapis.com/ping': () => json({}, 401),
    });
    const t = revoked.apis.fetch;
    // From now on Google rejects the refresh token.
    const integrations2 = createIntegrations({
      file: revoked.file,
      cipher: revoked.cipher,
      fetch: (async (u: any, i: any) =>
        String(u).includes('/token') ? json({ error: 'invalid_grant' }, 400) : t(u, i)) as any,
    });
    await expect(integrations2.googleFetch('https://www.googleapis.com/ping')).rejects.toThrow(
      'Reconnect Google in Settings → Connections',
    );
  });
});

describe('Google token refresh', () => {
  it('a refresh that finishes after disconnect does not bring the connection back', async () => {
    const connected = await connectedGoogle({ 'GET https://www.googleapis.com/ping': () => json({ ok: true }) });
    let answer!: (r: Response) => void;
    const t = connected.apis.fetch;
    const integrations = createIntegrations({
      file: connected.file,
      cipher: connected.cipher,
      fetch: (async (u: any, i: any) =>
        String(u).includes('/token') ? new Promise<Response>((r) => (answer = r)) : t(u, i)) as any,
    });
    const call = integrations.googleFetch('https://www.googleapis.com/ping');
    await vi.waitFor(() => expect(answer).toBeDefined());
    await integrations.googleDisconnect();
    answer(json({ access_token: 'late-token', expires_in: 3600 }));
    await expect(call).rejects.toThrow('Google was disconnected');
    expect((await integrations.status()).google.connected).toBe(false);
  });
});

describe('Google tools', () => {
  it('email_draft saves a Gmail draft (never sends) with a workspace attachment', async () => {
    const { integrations, apis } = await connectedGoogle({
      'POST https://gmail.googleapis.com/gmail/v1/users/me/drafts': () => json({ id: 'd1' }),
    });
    const { ctx } = toolCtx({ integrations });
    writeFileSync(join(ctx.outDir, 'DBMS notes.pdf'), '%PDF-1.4 test');
    const r = await tool('email_draft').run(
      {
        to: ['prof@college.edu'],
        subject: 'Assignment – DBMS ✓\r\nBcc: evil@x.com',
        body: 'Please find my notes attached.',
        attachments: ['DBMS notes.pdf'],
      },
      ctx,
    );
    expect(r.content).toContain('NOT sent');
    const draft = apis.calls.find((c) => c.url.endsWith('/drafts'))!;
    const raw = Buffer.from(draft.body.message.raw, 'base64url').toString();
    expect(raw).toContain('To: prof@college.edu');
    expect(raw).not.toMatch(/^Bcc:/m); // no header injection through the subject
    expect(raw).toContain('=?UTF-8?B?');
    expect(raw).toContain('filename="DBMS notes.pdf"');
    expect(apis.calls.some((c) => /send/.test(c.url))).toBe(false);
    await expect(
      tool('email_draft').run({ to: ['not-an-email'], subject: 's', body: 'b' }, ctx),
    ).rejects.toThrow('not an email address');
    await expect(
      tool('email_draft').run(
        { to: ['a@b.co'], subject: 's', body: 'b', attachments: ['../../etc/passwd'] },
        ctx,
      ),
    ).rejects.toThrow('inside the workspace');
    await expect(
      tool('email_draft').run(
        { to: ['a@b.co'], subject: 's', body: 'b', attachments: ['/etc/passwd'] },
        ctx,
      ),
    ).rejects.toThrow('not in the workspace');
  });

  it('calendar_add adds timed (1 hour by default) and all-day events in the local time zone', async () => {
    const { integrations, apis } = await connectedGoogle({
      'POST https://www.googleapis.com/calendar/v3/calendars/primary/events': () =>
        json({ htmlLink: 'https://calendar.google.com/e/1' }),
    });
    const { ctx } = toolCtx({ integrations });
    const r = await tool('calendar_add').run(
      { title: 'DBMS exam', start: '2026-12-10T09:30', location: 'Hall B' },
      ctx,
    );
    expect(r.content).toContain('https://calendar.google.com/e/1');
    const ev = apis.calls.at(-1)!.body;
    expect(ev.start).toEqual({
      dateTime: '2026-12-10T09:30:00',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(ev.end.dateTime).toBe('2026-12-10T10:30:00');
    await tool('calendar_add').run({ title: 'Fee deadline', start: '2026-12-31' }, ctx);
    expect(apis.calls.at(-1)!.body).toMatchObject({
      start: { date: '2026-12-31' },
      end: { date: '2027-01-01' },
    });
    await expect(
      tool('calendar_add').run(
        { title: 'x', start: '2026-12-10T10:00', end: '2026-12-10T09:00' },
        ctx,
      ),
    ).rejects.toThrow('end after it starts');
    await expect(
      tool('calendar_add').run({ title: 'x', start: 'next friday' }, ctx),
    ).rejects.toThrow('not a date and time');
  });

  it('drive_upload sends a workspace file in a resumable upload and refuses folders', async () => {
    const { integrations, apis } = await connectedGoogle({
      'POST https://www.googleapis.com/upload/drive/v3/files': () =>
        json({}, 200, { location: 'https://www.googleapis.com/upload/session/abc' }),
      'PUT https://www.googleapis.com/upload/session/abc': () =>
        json({ name: 'deck.pptx', webViewLink: 'https://drive.google.com/file/d/1' }),
    });
    const { ctx } = toolCtx({ integrations });
    writeFileSync(join(ctx.outDir, 'deck.pptx'), 'pptx bytes');
    mkdirSync(join(ctx.outDir, 'Todo app'));
    expect((await tool('drive_upload').run({ path: 'deck.pptx' }, ctx)).content).toContain(
      'https://drive.google.com/file/d/1',
    );
    expect(apis.calls.at(-1)!.body.toString()).toBe('pptx bytes');
    await expect(tool('drive_upload').run({ path: 'Todo app' }, ctx)).rejects.toThrow(
      'is a folder',
    );
    await expect(tool('drive_upload').run({ path: 'missing.pdf' }, ctx)).rejects.toThrow('no file');
  });

  it('every Google tool says how to connect when Google is not connected', async () => {
    const integrations = createIntegrations({
      file: join(tempDir(), 'n.enc'),
      cipher: testCipher(),
    });
    const { ctx } = toolCtx({ integrations });
    await expect(
      tool('calendar_add').run({ title: 'x', start: '2026-12-10' }, ctx),
    ).rejects.toThrow('Settings → Connections');
  });
});

describe('Coming up', () => {
  it('lists Google Calendar events next to reminders, asking Google at most every 5 minutes', async () => {
    let asked = 0;
    const day = new Date();
    day.setDate(day.getDate() + 2);
    day.setHours(10, 0, 0, 0);
    const { file, cipher, apis } = await connectedGoogle({
      'GET https://www.googleapis.com/calendar/v3/calendars/primary/events': (_i, url) => {
        asked++;
        expect(new URL(url).searchParams.get('singleEvents')).toBe('true');
        return json({ items: [{ id: 'e1', summary: 'DBMS exam', start: { dateTime: day.toISOString() }, htmlLink: 'https://calendar.google.com/e' }] });
      },
    });
    const kairo = createKairo({ dataDir: dirname(file), outRoot: tempDir(), cipher, fetch: apis.fetch, background: false });
    const first = await kairo.deadlines();
    expect(first.calendar).toBe('connected');
    expect(first.whatsapp).toBe(false);
    expect(first.items).toEqual([expect.objectContaining({ source: 'calendar', title: 'DBMS exam', at: day.getTime() })]);
    await kairo.deadlines();
    expect(asked).toBe(1);
  });

  it('says the calendar is off when Google is not connected, and failed when Google errors', async () => {
    const off = createKairo({ dataDir: tempDir(), outRoot: tempDir(), cipher: testCipher(), background: false });
    expect(await off.deadlines()).toEqual({ items: [], more: 0, calendar: 'off', whatsapp: false });
    const { file, cipher, apis } = await connectedGoogle({
      'GET https://www.googleapis.com/calendar/v3/calendars/primary/events': () => json({ error: { message: 'nope' } }, 500),
    });
    const broken = createKairo({ dataDir: dirname(file), outRoot: tempDir(), cipher, fetch: apis.fetch, background: false });
    expect((await broken.deadlines()).calendar).toBe('failed');
  });
});

describe('GitHub', () => {
  const gh = 'https://api.github.com';
  it('a token being checked when everything is deleted is not saved', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const apis = fakeApis({ [`GET ${gh}/user`]: async () => (await held, json({ login: 'asha' })) });
    const integrations = createIntegrations({ file: join(tempDir(), 'g.enc'), cipher: testCipher(), fetch: apis.fetch });
    const connecting = integrations.githubConnect('github_pat_' + 'a'.repeat(30));
    await new Promise((r) => setTimeout(r, 10));
    await integrations.clear();
    release();
    await expect(connecting).rejects.toThrow('deleted');
    expect((await integrations.status()).github).toEqual({ connected: false, login: undefined });
  });
  function github(existing = false) {
    return fakeApis({
      [`GET ${gh}/user`]: () => json({ login: 'asha' }),
      [`GET ${gh}/repos/asha/todo-app`]: () =>
        existing
          ? json({ private: true, default_branch: 'main' })
          : json({ message: 'Not Found' }, 404),
      [`POST ${gh}/user/repos`]: () => json({ default_branch: 'main' }, 201),
      [`GET ${gh}/repos/asha/todo-app/git/ref/heads/main`]: () => json({ object: { sha: 'c0' } }),
      [`GET ${gh}/repos/asha/todo-app/git/commits/c0`]: () => json({ tree: { sha: 't0' } }),
      [`POST ${gh}/repos/asha/todo-app/git/blobs`]: () => json({ sha: 'b' }, 201),
      [`POST ${gh}/repos/asha/todo-app/git/trees`]: () => json({ sha: 't1' }, 201),
      [`POST ${gh}/repos/asha/todo-app/git/commits`]: () => json({ sha: 'c1' }, 201),
      [`PATCH ${gh}/repos/asha/todo-app/git/refs/heads/main`]: () => json({}),
    });
  }
  async function project(answer: 'approved' | 'declined', existing = false) {
    const apis = github(existing);
    const integrations = createIntegrations({
      file: join(tempDir(), 'g.enc'),
      cipher: testCipher(),
      fetch: apis.fetch,
    });
    expect(await integrations.githubConnect('github_pat_' + 'a'.repeat(30))).toBe('asha');
    const cards: any[] = [];
    const { ctx } = toolCtx({ integrations, confirm: async (req) => (cards.push(req), answer) });
    const dir = join(ctx.outDir, 'Todo app');
    mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<h1>Todo</h1>');
    writeFileSync(join(dir, 'app.mjs'), 'export const add = (a, b) => a + b;');
    writeFileSync(join(dir, '.env'), 'TOKEN=abc');
    writeFileSync(join(dir, 'node_modules', 'x', 'i.js'), '');
    return { apis, ctx, cards, dir };
  }

  it('asks first, then creates a private repo and pushes one commit without dependencies or hidden files', async () => {
    const { apis, ctx, cards } = await project('approved');
    const r = await tool('github_push').run({ path: 'Todo app', repo: 'todo-app' }, ctx);
    expect(r.content).toContain('Pushed 2 files to https://github.com/asha/todo-app (private');
    expect(cards[0]).toMatchObject({ kind: 'approve', title: 'Push to GitHub: asha/todo-app?' });
    expect(cards[0].detail).toContain('new private repository with 2 files');
    expect(apis.calls.find((c) => c.url.endsWith('/user/repos'))!.body).toMatchObject({
      name: 'todo-app',
      private: true,
      auto_init: true,
    });
    expect(
      apis.calls.find((c) => c.url.endsWith('/git/trees'))!.body.tree.map((t: any) => t.path),
    ).toEqual(['app.mjs', 'index.html']);
    expect(apis.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { sha: 'c1' } });
  });

  it('pushes nothing when the user declines, or when a file holds a key', async () => {
    const { apis, ctx } = await project('declined');
    expect(
      (await tool('github_push').run({ path: 'Todo app', repo: 'todo-app' }, ctx)).content,
    ).toContain('nothing was pushed');
    expect(apis.calls.some((c) => c.method !== 'GET')).toBe(false);

    const leaky = await project('approved');
    writeFileSync(join(leaky.dir, 'config.js'), 'const key = "gsk_abcdefghijklmnopqrstuvwx";');
    await expect(
      tool('github_push').run({ path: 'Todo app', repo: 'todo-app' }, leaky.ctx),
    ).rejects.toThrow('"config.js" looks like it contains');
    expect(leaky.cards).toEqual([]);
    await expect(
      tool('github_push').run({ path: 'Todo app', repo: '../evil' }, leaky.ctx),
    ).rejects.toThrow('Repository names');
  });

  it('refuses tokens that are not GitHub tokens', async () => {
    const integrations = createIntegrations({
      file: join(tempDir(), 'g.enc'),
      cipher: testCipher(),
      fetch: github().fetch,
    });
    await expect(integrations.githubConnect('hunter2')).rejects.toThrow(
      'does not look like a GitHub token',
    );
  });
});

describe('Connections API', () => {
  it('web shell reports status with the token and never returns secrets', async () => {
    const app = buildServer(
      't0ken',
      createKairo({
        dataDir: tempDir(),
        outRoot: tempDir(),
        cipher: testCipher(),
        background: false,
      }),
    );
    const auth = { 'x-kairo-token': 't0ken' };
    expect((await app.inject({ url: '/api/integrations' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/integrations', headers: auth })).json()).toEqual({
      google: { configured: false, connected: false },
      github: { connected: false },
      oneClick: { google: false, github: false },
    });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/integrations/github',
      headers: auth,
      payload: { token: 'nope' },
    });
    expect(bad.json().error).toContain('does not look like a GitHub token');
  });
});

describe('one-click connect', () => {
  const make = (apps: object, fetch = fakeApis({}).fetch) =>
    createIntegrations({ file: join(tempDir(), 'i.enc'), cipher: testCipher(), fetch, apps });

  it('uses the built-in Google client when no ID is given, and says so when there is none', async () => {
    const built = make({ googleClientId: CLIENT, googleClientSecret: 'builtin-secret-1' });
    expect((await built.status()).oneClick).toEqual({ google: true, github: false });
    const { url } = await built.googleConnect();
    expect(new URL(url).searchParams.get('client_id')).toBe(CLIENT);
    built.close();
    const plain = make({});
    expect((await plain.status()).oneClick).toEqual({ google: false, github: false });
    await expect(plain.googleConnect()).rejects.toThrow('not set up');
  });

  it('connects GitHub with a device code, waiting through pending and slow_down', async () => {
    vi.useFakeTimers();
    try {
      const answers = [
        { error: 'authorization_pending' },
        { error: 'slow_down' },
        { access_token: 'gho_device_token' },
      ];
      const apis = fakeApis({
        'POST https://github.com/login/device/code': () =>
          json({
            device_code: 'dc-1',
            user_code: 'WDJB-MJHT',
            verification_uri: 'https://github.com/login/device',
            interval: 5,
            expires_in: 900,
          }),
        'POST https://github.com/login/oauth/access_token': () => json(answers.shift()),
        'GET https://api.github.com/user': () => json({ login: 'asha' }),
      });
      const gh = make({ githubClientId: 'Iv1.kairo' }, apis.fetch);
      expect(await gh.githubDeviceStart()).toEqual({
        code: 'WDJB-MJHT',
        url: 'https://github.com/login/device',
      });
      await vi.advanceTimersByTimeAsync(5000 + 5000 + 10000); // pending, then slow_down adds 5 s
      expect(await gh.status()).toMatchObject({ github: { connected: true, login: 'asha' } });
      expect(apis.calls.find((c) => c.url.endsWith('/device/code'))?.body).toEqual({
        client_id: 'Iv1.kairo',
        scope: 'repo',
      });
      expect(await gh.githubLogin()).toBe('asha');
      gh.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a retried device sign-in alive when the first attempt ends', async () => {
    vi.useFakeTimers();
    try {
      const apis = fakeApis({
        'POST https://github.com/login/device/code': () =>
          json({ device_code: 'dc-2', user_code: 'RETRY-CODE', interval: 5, expires_in: 900 }),
        'POST https://github.com/login/oauth/access_token': () =>
          json({ access_token: 'gho_second' }),
        'GET https://api.github.com/user': () => json({ login: 'asha' }),
      });
      const gh = make({ githubClientId: 'Iv1.kairo' }, apis.fetch);
      await gh.githubDeviceStart(); // first attempt
      await gh.githubDeviceStart(); // retry cancels the first attempt
      await vi.advanceTimersByTimeAsync(15000); // first poll ends; second must still finish
      expect(await gh.status()).toMatchObject({ github: { connected: true, login: 'asha' } });
      gh.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never saves a token that arrives after its sign-in attempt was cancelled', async () => {
    vi.useFakeTimers();
    try {
      let lateToken!: (r: Response) => void;
      const apis = fakeApis({
        'POST https://github.com/login/device/code': () =>
          json({ device_code: 'dc-3', user_code: 'LATE-CODE', interval: 5, expires_in: 900 }),
        // The first attempt's token request hangs until the test releases it.
        'POST https://github.com/login/oauth/access_token': () =>
          new Promise<Response>((r) => (lateToken = r)),
        'GET https://api.github.com/user': () => json({ login: 'stale' }),
      });
      const gh = make({ githubClientId: 'Iv1.kairo' }, apis.fetch);
      await gh.githubDeviceStart(); // first attempt
      await vi.advanceTimersByTimeAsync(5000); // its token request is now in flight
      await gh.githubDeviceStart(); // second attempt cancels the first
      lateToken(json({ access_token: 'gho_stale' })); // first attempt's late answer
      await vi.advanceTimersByTimeAsync(60_000); // flushes its continuation; any save would show here
      expect((await gh.status()).github.connected).toBe(false);
      // One token request from the cancelled attempt, one from the live second attempt (its own poll).
      expect(apis.calls.filter((c) => c.url.endsWith('/access_token'))).toHaveLength(2);
      expect(apis.calls.some((c) => c.url.endsWith('/user'))).toBe(false);
      gh.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('close() during the device code request stops sign-in before any polling', async () => {
    vi.useFakeTimers();
    try {
      let codeReply!: (r: Response) => void;
      const apis = fakeApis({
        'POST https://github.com/login/device/code': () =>
          new Promise<Response>((r) => (codeReply = r)),
        'POST https://github.com/login/oauth/access_token': () =>
          json({ access_token: 'gho_never' }),
        'GET https://api.github.com/user': () => json({ login: 'asha' }),
      });
      const gh = make({ githubClientId: 'Iv1.kairo' }, apis.fetch);
      const start = gh.githubDeviceStart().catch((e: Error) => e);
      gh.close(); // user cancels while the code request is in flight
      codeReply(json({ device_code: 'dc-4', user_code: 'CLOSED', interval: 5, expires_in: 900 }));
      const err = await start;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('cancelled');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(apis.calls.some((c) => c.url.endsWith('/access_token'))).toBe(false);
      expect((await gh.status()).github.connected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('two starts before the first code response: only the second one polls', async () => {
    vi.useFakeTimers();
    try {
      const codeReplies: ((r: Response) => void)[] = [];
      const apis = fakeApis({
        'POST https://github.com/login/device/code': () =>
          new Promise<Response>((r) => codeReplies.push(r)),
        'POST https://github.com/login/oauth/access_token': () => json({ access_token: 'gho_new' }),
        'GET https://api.github.com/user': () => json({ login: 'asha' }),
      });
      const gh = make({ githubClientId: 'Iv1.kairo' }, apis.fetch);
      const first = gh.githubDeviceStart().catch((e: Error) => e);
      const second = gh.githubDeviceStart();
      const code = (device_code: string, user_code: string) =>
        json({ device_code, user_code, interval: 5, expires_in: 900 });
      codeReplies[0](code('dc-old', 'OLD-CODE'));
      codeReplies[1](code('dc-new', 'NEW-CODE'));
      expect(((await first) as Error).message).toContain('cancelled');
      expect((await second).code).toBe('NEW-CODE');
      await vi.advanceTimersByTimeAsync(5000);
      const tokenCalls = apis.calls.filter((c) => c.url.endsWith('/access_token'));
      expect(tokenCalls.length).toBeGreaterThan(0);
      expect(tokenCalls.every((c) => c.body.device_code === 'dc-new')).toBe(true);
      expect(await gh.status()).toMatchObject({ github: { connected: true, login: 'asha' } });
      gh.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses device sign-in without a GitHub app', async () => {
    await expect(make({}).githubDeviceStart()).rejects.toThrow('not set up');
  });
});

// Sign in with Google: the user's own Gemini key, made in a "Kairo" project on their account.
const CRM = 'https://cloudresourcemanager.googleapis.com/v3';
const SU = 'https://serviceusage.googleapis.com/v1';
const KEYS = 'https://apikeys.googleapis.com/v2';
const cloud = (opts: { project?: boolean; key?: boolean } = {}) => ({
  [`GET ${CRM}/projects:search`]: () =>
    json({ projects: opts.project ? [{ projectId: 'kairo-old', displayName: 'Kairo' }] : [{ projectId: 'mine', displayName: 'Kairo thesis' }] }),
  [`POST ${CRM}/projects`]: () => json({ name: 'operations/cp.1', done: false }),
  [`GET ${CRM}/operations/cp.1`]: () => json({ name: 'operations/cp.1', done: true, response: { projectId: 'kairo-new' } }),
  [`POST ${SU}/projects/`]: () => json({ name: 'operations/su.1', done: true }),
  [`GET ${KEYS}/projects/`]: () =>
    json({
      keys: [
        { name: 'projects/1/locations/global/keys/kx', displayName: 'Kairo' }, // unrestricted: never reused
        ...(opts.key
          ? [{ name: 'projects/1/locations/global/keys/k0', displayName: 'Kairo', restrictions: { apiTargets: [{ service: 'generativelanguage.googleapis.com' }] } }]
          : []),
      ],
    }),
  [`POST ${KEYS}/projects/`]: () => json({ name: 'operations/ak.1', done: false }),
  [`GET ${KEYS}/operations/ak.1`]: () => json({ name: 'operations/ak.1', done: true, response: { name: 'projects/1/locations/global/keys/k1' } }),
  [`GET ${KEYS}/projects/1/locations/global/keys/k1/keyString`]: () => json({ keyString: 'AIza-new' }),
  [`GET ${KEYS}/projects/1/locations/global/keys/k0/keyString`]: () => json({ keyString: 'AIza-old' }),
});
const noSleep = async () => {};

describe('createGeminiKey', () => {
  it('creates a Kairo project, turns on Gemini, and makes a key restricted to Gemini', async () => {
    const { fetch, calls } = fakeApis(cloud());
    expect(await createGeminiKey('at', { fetch, sleep: noSleep })).toEqual({ key: 'AIza-new', project: 'kairo-new' });
    const created = calls.find((c) => c.method === 'POST' && c.url === `${CRM}/projects`)!;
    expect(created.body.displayName).toBe('Kairo');
    expect(created.body.projectId).toMatch(/^kairo-[0-9a-f]{8}$/);
    const enable = calls.find((c) => c.url.includes(':batchEnable'))!;
    expect(enable.url).toContain('/projects/kairo-new/');
    expect(enable.body.serviceIds).toContain('generativelanguage.googleapis.com');
    const key = calls.find((c) => c.method === 'POST' && c.url.startsWith(KEYS))!;
    expect(key.body.restrictions.apiTargets).toEqual([{ service: 'generativelanguage.googleapis.com' }]);
  });

  it('reuses the Kairo project and key from an earlier sign-in', async () => {
    const { fetch, calls } = fakeApis(cloud({ project: true, key: true }));
    expect(await createGeminiKey('at', { fetch, sleep: noSleep, project: 'kairo-old' })).toEqual({ key: 'AIza-old', project: 'kairo-old' });
    expect(calls.filter((c) => c.method === 'POST' && !c.url.includes(':batchEnable'))).toEqual([]);
  });

  it('never adopts a project named Kairo that this Kairo did not create', async () => {
    const { fetch, calls } = fakeApis(cloud({ project: true, key: true }));
    expect((await createGeminiKey('at', { fetch, sleep: noSleep })).project).toBe('kairo-new');
    expect(calls.some((c) => c.method === 'POST' && c.url === `${CRM}/projects`)).toBe(true);
  });

  it('says what to do when Google Cloud terms are not accepted', async () => {
    const { fetch } = fakeApis({
      ...cloud(),
      [`POST ${CRM}/projects`]: () => json({ error: { message: 'User has not accepted the Terms of Service.' } }, 400),
    });
    await expect(createGeminiKey('at', { fetch, sleep: noSleep })).rejects.toThrow('console.cloud.google.com');
  });
});

describe('sign-in page', () => {
  const setup = (extra: Parameters<typeof fakeApis>[0] = {}) => {
    const apis = fakeApis({
      'POST https://oauth2.googleapis.com/token': () =>
        json({ access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', id_token: idToken('asha@example.com') }),
      ...cloud(),
      ...extra,
    });
    const setKey = vi.fn(async () => undefined);
    const integrations = createIntegrations({
      file: join(tempDir(), 'integrations.enc'),
      cipher: testCipher(),
      fetch: apis.fetch,
      apps: { googleClientId: CLIENT, googleClientSecret: 'secret-123456' },
      setKey,
      sleep: noSleep,
    });
    return { ...apis, setKey, integrations };
  };
  const settled = async (i: { status: () => Promise<{ signIn?: { state: string } }> }) => {
    for (let n = 0; n < 100; n++) {
      const s = (await i.status()).signIn;
      if (s && s.state !== 'waiting' && s.state !== 'working') return s;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('sign-in never settled');
  };

  it('Google sign-in asks for Cloud access, connects Google and saves a Gemini key', async () => {
    const { integrations, setKey } = setup();
    const { url } = await integrations.googleSignIn();
    const u = new URL(url);
    expect(u.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/cloud-platform');
    expect((await integrations.status()).signIn).toEqual({ provider: 'google', state: 'waiting' });
    const back = new URL(u.searchParams.get('redirect_uri')!);
    back.searchParams.set('state', u.searchParams.get('state')!);
    back.searchParams.set('code', 'c-1');
    expect((await globalThis.fetch(back)).status).toBe(200);
    expect(await settled(integrations)).toEqual({ provider: 'google', state: 'done', message: 'Your Gemini key is ready.' });
    expect(setKey).toHaveBeenCalledWith('gemini', 'AIza-new');
    expect((await integrations.status()).google).toMatchObject({ connected: true, email: 'asha@example.com' });
  });

  it('Google sign-in reports a key setup failure and saves no key', async () => {
    const { integrations, setKey } = setup({
      [`POST ${CRM}/projects`]: () => json({ error: { message: 'Quota exceeded for project creation' } }, 429),
    });
    const u = new URL((await integrations.googleSignIn()).url);
    const back = new URL(u.searchParams.get('redirect_uri')!);
    back.searchParams.set('state', u.searchParams.get('state')!);
    back.searchParams.set('code', 'c-1');
    await globalThis.fetch(back);
    const s = await settled(integrations);
    expect(s).toMatchObject({ state: 'failed' });
    expect((s as { message: string }).message).toContain('project limit');
    expect(setKey).not.toHaveBeenCalled();
  });

  it('Google sign-in refuses plainly when no Google client is set up', async () => {
    const integrations = createIntegrations({
      file: join(tempDir(), 'integrations.enc'),
      cipher: testCipher(),
      apps: {},
      setKey: async () => undefined,
    });
    await expect(integrations.googleSignIn()).rejects.toThrow('Paste a Gemini key instead');
  });

  it('OpenRouter sign-in swaps the code (with the PKCE verifier) for a key and saves it', async () => {
    const { integrations, setKey, calls } = setup({
      'POST https://openrouter.ai/api/v1/auth/keys': () => json({ key: 'sk-or-v1-abc' }),
    });
    const u = new URL((await integrations.openrouterSignIn()).url);
    expect(u.origin + u.pathname).toBe('https://openrouter.ai/auth');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    const back = new URL(u.searchParams.get('callback_url')!);
    back.searchParams.set('code', 'or-code');
    expect((await globalThis.fetch(back)).status).toBe(200);
    expect(await settled(integrations)).toMatchObject({ provider: 'openrouter', state: 'done' });
    expect(setKey).toHaveBeenCalledWith('openrouter', 'sk-or-v1-abc');
    const swap = calls.find((c) => c.url.endsWith('/auth/keys'))!;
    expect(swap.body.code).toBe('or-code');
    const challenge = createHash('sha256').update(swap.body.code_verifier).digest('base64url');
    expect(challenge).toBe(u.searchParams.get('code_challenge'));
  });

  it('ignores an OpenRouter callback that does not carry the sign-in nonce', async () => {
    const { integrations, setKey } = setup({
      'POST https://openrouter.ai/api/v1/auth/keys': () => json({ key: 'sk-or-v1-abc' }),
    });
    const u = new URL((await integrations.openrouterSignIn()).url);
    const real = new URL(u.searchParams.get('callback_url')!);
    for (const forged of [`${real.origin}/callback?code=x`, `${real.origin}/callback/wrong-tag?code=x`]) {
      expect((await globalThis.fetch(forged)).status).toBe(400);
    }
    expect((await integrations.status()).signIn).toMatchObject({ state: 'waiting' });
    real.searchParams.set('code', 'or-code');
    expect((await globalThis.fetch(real)).status).toBe(200);
    expect(await settled(integrations)).toMatchObject({ state: 'done' });
    expect(setKey).toHaveBeenCalledWith('openrouter', 'sk-or-v1-abc');
  });

  it('accepts the reply when OpenRouter simply adds its query to the end of the address', async () => {
    const { integrations, setKey } = setup({
      'POST https://openrouter.ai/api/v1/auth/keys': () => json({ key: 'sk-or-v1-abc' }),
    });
    const callback = new URL((await integrations.openrouterSignIn()).url).searchParams.get('callback_url')!;
    expect(new URL(callback).search).toBe('');
    expect((await globalThis.fetch(`${callback}?code=or-code`)).status).toBe(200);
    await settled(integrations);
    expect(setKey).toHaveBeenCalledWith('openrouter', 'sk-or-v1-abc');
  });

  it('starting a sign-in and walking away keeps an existing Google connection', async () => {
    const { integrations } = setup();
    const u = new URL((await integrations.googleSignIn()).url);
    const back = new URL(u.searchParams.get('redirect_uri')!);
    back.searchParams.set('state', u.searchParams.get('state')!);
    back.searchParams.set('code', 'c-1');
    await globalThis.fetch(back);
    await settled(integrations);
    await integrations.googleSignIn(); // abandoned: the browser tab is closed
    expect((await integrations.status()).google).toMatchObject({ connected: true, email: 'asha@example.com' });
  });

  it('a late result from an older sign-in does not overwrite a newer one', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { integrations } = setup({
      [`GET ${CRM}/projects:search`]: async () => (await held, json({ projects: [] })),
    });
    const u = new URL((await integrations.googleSignIn()).url);
    const back = new URL(u.searchParams.get('redirect_uri')!);
    back.searchParams.set('state', u.searchParams.get('state')!);
    back.searchParams.set('code', 'c-1');
    await globalThis.fetch(back); // attempt 1 is now creating its key
    await integrations.googleSignIn(); // attempt 2 starts
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect((await integrations.status()).signIn).toEqual({ provider: 'google', state: 'waiting' });
  });

  it('a cancelled OpenRouter sign-in is reported as failed', async () => {
    const { integrations, setKey } = setup();
    const u = new URL((await integrations.openrouterSignIn()).url);
    await globalThis.fetch(new URL(u.searchParams.get('callback_url')!));
    expect(await settled(integrations)).toMatchObject({ state: 'failed', message: 'OpenRouter sign-in was cancelled.' });
    expect(setKey).not.toHaveBeenCalled();
  });

  it('an OpenRouter sign-in still finishing when everything is deleted saves no key', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { integrations, setKey, calls } = setup({
      'POST https://openrouter.ai/api/v1/auth/keys': async () => (await held, json({ key: 'sk-or-v1-late' })),
    });
    const u = new URL((await integrations.openrouterSignIn()).url);
    const back = new URL(u.searchParams.get('callback_url')!);
    back.searchParams.set('code', 'or-code');
    const page = globalThis.fetch(back); // answers once the key swap ends
    for (let n = 0; n < 100 && !calls.some((c) => c.url.endsWith('/auth/keys')); n++) await new Promise((r) => setTimeout(r, 10));
    await integrations.clear();
    release();
    await page;
    await new Promise((r) => setTimeout(r, 50));
    expect(setKey).not.toHaveBeenCalled();
    expect((await integrations.status()).signIn?.state).not.toBe('done');
  });

  it('a Google sign-in still finishing when everything is deleted saves no tokens and no key', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { integrations, setKey } = setup({
      [`GET ${CRM}/projects:search`]: async () => (await held, json({ projects: [] })),
    });
    const u = new URL((await integrations.googleSignIn()).url);
    const back = new URL(u.searchParams.get('redirect_uri')!);
    back.searchParams.set('state', u.searchParams.get('state')!);
    back.searchParams.set('code', 'c-1');
    await globalThis.fetch(back); // tokens are in, the key is being made
    await integrations.clear();
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(setKey).not.toHaveBeenCalled();
    expect((await integrations.status()).google).toMatchObject({ connected: false });
  });
});
