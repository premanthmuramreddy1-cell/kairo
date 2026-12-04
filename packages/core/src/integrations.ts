import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname } from 'node:path';
import type { Cipher } from './keystore.js';

// Connections to the user's own Google and GitHub accounts. Secrets stay encrypted here; the UI only sees status.
interface Data {
  google?: { clientId: string; clientSecret: string; refreshToken?: string; email?: string };
  github?: { token: string; login: string };
}
export interface IntegrationStatus {
  google: { configured: boolean; connected: boolean; email?: string };
  github: { connected: boolean; login?: string };
  oneClick: { google: boolean; github: boolean }; // Kairo's own OAuth apps are set up: plain Connect buttons
}
// Kairo's own OAuth apps (public client IDs, not user secrets). Set once per install or build; empty = users bring their own.
export interface OAuthApps {
  googleClientId?: string;
  googleClientSecret?: string; // Google's "Desktop app" secret is not confidential by design
  githubClientId?: string; // GitHub OAuth App with Device Flow enabled
}
const envApps = (): OAuthApps => ({
  googleClientId: process.env.KAIRO_GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.KAIRO_GOOGLE_CLIENT_SECRET,
  githubClientId: process.env.KAIRO_GITHUB_CLIENT_ID,
});

// Least access that does the job: Gmail drafts, calendar events, and only Drive files Kairo itself uploads.
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/drive.file',
];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CONNECT_MS = 5 * 60_000;
const GH = 'https://api.github.com';

const b64url = (b: Buffer) => b.toString('base64url');

export function createIntegrations(opts: {
  file: string;
  cipher: Cipher;
  fetch?: typeof fetch;
  apps?: OAuthApps;
}) {
  const doFetch = opts.fetch ?? fetch;
  const apps = opts.apps ?? envApps();
  let device: { cancel: () => void } | undefined; // GitHub device sign-in in progress
  let cache: Promise<Data> | undefined;
  const load = () =>
    (cache ??= existsSync(opts.file)
      ? opts.cipher.decrypt(readFileSync(opts.file)).then((t) => JSON.parse(t) as Data)
      : Promise.resolve<Data>({}));
  let saving = Promise.resolve();
  const save = (d: Data) => {
    cache = Promise.resolve(d);
    return (saving = saving.then(async () => {
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, await opts.cipher.encrypt(JSON.stringify(d)), { mode: 0o600 });
    }));
  };

  let access: { token: string; until: number } | undefined;
  let pending: { server: Server; timer: ReturnType<typeof setTimeout> } | undefined;
  const stopPending = () => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.server.close();
    pending = undefined;
  };

  async function tokenRequest(body: Record<string, string>) {
    const res = await doFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    const j = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      if (j.error === 'invalid_grant')
        throw new Error(
          'Google access was removed or expired. Reconnect Google in Settings → Connections.',
        );
      if (j.error === 'invalid_client')
        throw new Error(
          'Google did not accept that client ID and secret. Check them in Settings → Connections.',
        );
      throw new Error(`Google sign-in failed (${j.error_description || j.error || res.status}).`);
    }
    return j as {
      access_token: string;
      expires_in: number;
      refresh_token?: string;
      id_token?: string;
    };
  }

  async function accessToken() {
    if (access && access.until > Date.now()) return access.token;
    const g = (await load()).google;
    if (!g?.refreshToken)
      throw new Error('Google is not connected. Connect it in Settings → Connections first.');
    const t = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: g.refreshToken,
      client_id: g.clientId,
      client_secret: g.clientSecret,
    });
    access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
    return access.token;
  }

  const plainGoogleError = async (res: Response) => {
    const j = (await res.json().catch(() => ({}))) as any;
    const msg = j.error?.message || j.error_description || res.statusText;
    if (res.status === 403)
      return new Error(
        `Google refused (${msg}). Reconnect Google in Settings → Connections and allow every permission it asks for.`,
      );
    return new Error(`Google said: ${msg} (${res.status}).`);
  };

  return {
    async status(): Promise<IntegrationStatus> {
      const d = await load();
      return {
        google: {
          configured: !!d.google,
          connected: !!d.google?.refreshToken,
          email: d.google?.email,
        },
        github: { connected: !!d.github, login: d.github?.login },
        oneClick: {
          google: !!(apps.googleClientId && apps.googleClientSecret),
          github: !!apps.githubClientId,
        },
      };
    },

    // Desktop-app OAuth with PKCE: a one-shot callback on 127.0.0.1 catches the code; the user signs in in their own browser.
    async googleConnect(
      clientId: unknown = apps.googleClientId,
      clientSecret: unknown = apps.googleClientSecret,
    ) {
      if (clientId === undefined && clientSecret === undefined)
        throw new Error(
          'One-click Google is not set up in this Kairo. Use the three steps below instead.',
        );
      if (
        typeof clientId !== 'string' ||
        !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId.trim())
      )
        throw new Error(
          'That does not look like a Google client ID (it ends in .apps.googleusercontent.com).',
        );
      if (typeof clientSecret !== 'string' || clientSecret.trim().length < 10)
        throw new Error('Paste the client secret that belongs to that client ID.');
      const id = clientId.trim();
      const secret = clientSecret.trim();
      stopPending();
      const verifier = b64url(randomBytes(32));
      const state = b64url(randomBytes(16));
      const server = createServer();
      await new Promise<void>((ok, bad) => server.once('error', bad).listen(0, '127.0.0.1', ok));
      const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
      const page = (text: string) =>
        `<!doctype html><meta charset="utf-8"><title>Kairo</title><body style="font:16px system-ui;padding:40px">${text}</body>`;
      server.on('request', async (req, res) => {
        const u = new URL(req.url ?? '/', redirect);
        if (u.pathname !== '/callback') return void res.writeHead(404).end();
        const reply = (code: number, text: string) =>
          res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }).end(page(text));
        if (u.searchParams.get('state') !== state)
          return reply(
            400,
            'This sign-in link is not the one Kairo started. Start again from Kairo.',
          );
        stopPending();
        const code = u.searchParams.get('code');
        if (!code) return reply(400, 'Google sign-in was cancelled. You can close this tab.');
        try {
          const t = await tokenRequest({
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: redirect,
            client_id: id,
            client_secret: secret,
          });
          if (!t.refresh_token)
            throw new Error(
              'Google sent no refresh token. Remove Kairo at myaccount.google.com/permissions and connect again.',
            );
          const email = t.id_token
            ? JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url').toString()).email
            : undefined;
          access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
          await save({
            ...(await load()),
            google: { clientId: id, clientSecret: secret, refreshToken: t.refresh_token, email },
          });
          reply(200, 'Google is connected to Kairo. You can close this tab.');
        } catch (e) {
          reply(500, (e as Error).message);
        }
      });
      pending = { server, timer: setTimeout(stopPending, CONNECT_MS) };
      pending.timer.unref?.();
      await save({ ...(await load()), google: { clientId: id, clientSecret: secret } });
      const url = new URL(AUTH_URL);
      for (const [k, v] of Object.entries({
        client_id: id,
        redirect_uri: redirect,
        response_type: 'code',
        scope: GOOGLE_SCOPES.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: b64url(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
      }))
        url.searchParams.set(k, v);
      return { url: url.toString() };
    },

    async googleDisconnect() {
      stopPending();
      const d = await load();
      const token = d.google?.refreshToken;
      access = undefined;
      await save({ ...d, google: undefined });
      if (token)
        await doFetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
          method: 'POST',
        }).catch(() => {});
    },

    // Authorised call to a Google API; errors come back in plain words.
    async googleFetch(url: string, init: RequestInit = {}) {
      const call = async () =>
        doFetch(url, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string>),
            authorization: `Bearer ${await accessToken()}`,
          },
        });
      let res = await call();
      if (res.status === 401) {
        access = undefined; // token revoked or expired early: refresh once
        res = await call();
      }
      if (!res.ok) throw await plainGoogleError(res);
      return res;
    },

    async githubConnect(token: unknown) {
      if (typeof token !== 'string' || !/^(ghp_|github_pat_)[A-Za-z0-9_]{20,}$/.test(token.trim()))
        throw new Error(
          'That does not look like a GitHub token (it starts with github_pat_ or ghp_).',
        );
      const res = await doFetch(`${GH}/user`, {
        headers: { authorization: `Bearer ${token.trim()}`, accept: 'application/vnd.github+json' },
      });
      if (!res.ok)
        throw new Error(
          res.status === 401
            ? 'GitHub did not accept that token. Check it has not expired.'
            : `GitHub said ${res.status}. Try again.`,
        );
      const { login } = (await res.json()) as { login: string };
      await save({ ...(await load()), github: { token: token.trim(), login } });
      return login;
    },

    // One-click GitHub (OAuth device flow): the user enters a short code on github.com; no token to copy.
    async githubDeviceStart() {
      if (!apps.githubClientId)
        throw new Error('One-click GitHub is not set up in this Kairo. Create a token instead.');
      device?.cancel();
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let wake = () => {};
      const attempt = {
        cancel: () => {
          stopped = true;
          clearTimeout(timer);
          wake();
        },
      };
      device = attempt; // registered before the code request so close() and disconnect can cancel it
      const drop = () => {
        if (device === attempt) device = undefined;
      };
      let res: Response | undefined;
      let d: any = {};
      try {
        res = await doFetch('https://github.com/login/device/code', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ client_id: apps.githubClientId, scope: 'repo' }),
        });
        d = await res.json().catch(() => ({}));
      } catch (e) {
        drop();
        if (!stopped) throw e;
      }
      if (stopped) {
        drop();
        throw new Error('GitHub sign-in was cancelled.');
      }
      if (!res?.ok || !d.device_code) {
        drop();
        throw new Error(
          `GitHub could not start sign-in (${d.error_description || d.error || res?.status}).`,
        );
      }
      let wait = Math.max(5, d.interval ?? 5) * 1000;
      const until = Date.now() + (d.expires_in ?? 900) * 1000;
      const poll = async (): Promise<void> => {
        while (!stopped && Date.now() < until) {
          await new Promise<void>((r) => {
            wake = r;
            timer = setTimeout(r, wait);
          });
          if (stopped) return;
          const t = (await (
            await doFetch('https://github.com/login/oauth/access_token', {
              method: 'POST',
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({
                client_id: apps.githubClientId,
                device_code: d.device_code,
                grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
              }),
            }).catch(() => undefined)
          )
            ?.json()
            .catch(() => ({}))) as any;
          if (stopped) return; // cancelled while the token request was in flight: never save
          if (t?.access_token) {
            const u = await doFetch(`${GH}/user`, {
              headers: {
                authorization: `Bearer ${t.access_token}`,
                accept: 'application/vnd.github+json',
              },
            });
            if (!u.ok) return;
            const login = ((await u.json()) as { login: string }).login;
            const prev = await load();
            if (stopped) return;
            await save({ ...prev, github: { token: t.access_token, login } });
            return;
          }
          if (t?.error === 'slow_down') wait += 5000;
          else if (t?.error && t.error !== 'authorization_pending') return; // denied or expired: the UI times out
        }
      };
      // Clean up only this attempt: a newer sign-in may already own `device`.
      void poll()
        .catch(() => {}) // a network error after sign-in leaves GitHub disconnected; the UI times out
        .finally(() => {
          drop();
          attempt.cancel();
        });
      return {
        code: d.user_code as string,
        url: (d.verification_uri as string) || 'https://github.com/login/device',
      };
    },
    async githubDisconnect() {
      device?.cancel();
      await save({ ...(await load()), github: undefined });
    },

    // Authorised GitHub API call; path like /user/repos.
    async githubFetch(path: string, init: RequestInit = {}) {
      const gh = (await load()).github;
      if (!gh)
        throw new Error('GitHub is not connected. Add a token in Settings → Connections first.');
      return doFetch(`${GH}${path}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${gh.token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
        },
      });
    },
    githubLogin: async () => (await load()).github?.login,

    // Disconnects Google and GitHub and deletes the stored tokens.
    clear: () => {
      stopPending();
      device?.cancel();
      device = undefined;
      access = undefined;
      cache = undefined;
      return (saving = saving.then(() => rmSync(opts.file, { force: true })));
    },
    close: () => (stopPending(), device?.cancel()),
  };
}
export type Integrations = ReturnType<typeof createIntegrations>;
