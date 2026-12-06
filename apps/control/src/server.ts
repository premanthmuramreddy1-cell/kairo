import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Fastify from 'fastify';
import { ADMIN_HTML, ADMIN_JS } from './admin.ts';

// Kairo's control server: copies of the app check in; the owner sees them and allows, restricts or bans each.
type Status = 'active' | 'restricted' | 'banned' | 'pending';
const STATUSES: Status[] = ['active', 'restricted', 'banned', 'pending'];
export interface Device {
  id: string;
  name: string;
  platform: string;
  version: string;
  firstSeen: number;
  lastSeen: number;
  checkins: number;
  status: Status;
  message?: string; // shown to that user
  dailyLimit?: number; // restricted: messages a day
  note?: string; // the owner's own note, never sent to the device
}
interface Store {
  settings: { approval: boolean }; // true: new copies wait as "pending" until allowed
  devices: Record<string, Device>;
}
const MAX_DEVICES = 50_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v: unknown, max: number) =>
  typeof v === 'string'
    ? v
        .replace(/[\u0000-\u001f\u007f<>]/g, '')
        .trim()
        .slice(0, max)
    : '';

export function buildControlServer(opts: {
  file: string;
  adminToken: string;
  now?: () => number;
  // The reverse proxy in front (e.g. "127.0.0.1"); unset, the socket address is the client, so a forged
  // X-Forwarded-For header cannot dodge the lockout or the new-device limit.
  trustProxy?: string;
}) {
  if (opts.adminToken.length < 24)
    throw new Error('KAIRO_ADMIN_TOKEN must be at least 24 characters.');
  const now = opts.now ?? Date.now;
  let store: Store = { settings: { approval: false }, devices: {} };
  if (existsSync(opts.file)) store = JSON.parse(readFileSync(opts.file, 'utf8'));
  // Only real device ids: "__proto__" or "constructor" from a URL never reaches an object's inherited fields.
  const device = (id: string) => {
    const key = id.toLowerCase();
    return UUID.test(key) && Object.hasOwn(store.devices, key) ? store.devices[key] : undefined;
  };
  // Whole-file writes through a temp file, so a crash never leaves half a store.
  let dirty = false;
  let writing: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(writing);
    writing = undefined;
    if (!dirty) return;
    dirty = false;
    mkdirSync(dirname(opts.file), { recursive: true });
    writeFileSync(`${opts.file}.tmp`, JSON.stringify(store), { mode: 0o600 });
    renameSync(`${opts.file}.tmp`, opts.file);
  };
  const save = (immediate = false) => {
    dirty = true;
    if (immediate) return flush(); // the owner's changes are written at once
    writing ??= setTimeout(flush, 2_000); // check-ins are batched
    writing.unref?.();
  };

  const app = Fastify({ bodyLimit: 16 * 1024, trustProxy: opts.trustProxy ?? false });
  // Brand-new devices per address per hour, so a script cannot fill the table with made-up copies.
  const fresh = new Map<string, { n: number; at: number }>();
  const NEW_PER_HOUR = 30;
  app.addHook('onClose', async () => flush());
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
  });

  // A copy of Kairo says hello and learns its standing.
  app.post('/v1/checkin', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof b.id === 'string' && UUID.test(b.id) ? b.id.toLowerCase() : '';
    if (!id) return reply.code(400).send({ error: 'bad id' });
    let d = device(id);
    if (!d) {
      const f = fresh.get(req.ip);
      const recent = f && now() - f.at < 3_600_000 ? f.n : 0;
      if (recent >= NEW_PER_HOUR) return reply.code(429).send({ error: 'slow down' });
      if (fresh.size > 10_000) fresh.clear();
      fresh.set(req.ip, { n: recent + 1, at: recent ? f!.at : now() });
      if (Object.keys(store.devices).length >= MAX_DEVICES) {
        // Make room by forgetting the longest-unseen allowed copy; banned ones are always kept.
        const stale = Object.values(store.devices)
          .filter((x) => x.status !== 'banned')
          .sort((a, b) => a.lastSeen - b.lastSeen)[0];
        if (!stale) return reply.code(503).send({ error: 'full' });
        delete store.devices[stale.id];
      }
      d = store.devices[id] = {
        id,
        name: '',
        platform: '',
        version: '',
        firstSeen: now(),
        lastSeen: now(),
        checkins: 0,
        status: store.settings.approval ? 'pending' : 'active',
      };
    }
    d.name = clean(b.name, 40) || d.name;
    d.platform = clean(b.platform, 20) || d.platform;
    d.version = clean(b.version, 20) || d.version;
    d.lastSeen = now();
    d.checkins++;
    save();
    return {
      status: d.status,
      ...(d.message ? { message: d.message } : {}),
      ...(d.status === 'restricted' && d.dailyLimit !== undefined
        ? { dailyLimit: d.dailyLimit }
        : {}),
    };
  });

  // The admin page holds no data itself; its API needs the owner's token.
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  app.get('/admin', (_req, reply) =>
    reply.header('content-security-policy', csp).type('text/html; charset=utf-8').send(ADMIN_HTML),
  );
  app.get('/admin/app.js', (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').send(ADMIN_JS),
  );
  app.get('/', (_req, reply) => reply.redirect('/admin'));

  const want = createHash('sha256').update(opts.adminToken).digest();
  const failures = new Map<string, { n: number; at: number }>();
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/admin/api/')) return;
    const f = failures.get(req.ip);
    const recent = f && now() - f.at < 10 * 60_000 ? f.n : 0;
    if (recent >= 20)
      return reply.code(429).send({ error: 'Too many wrong tokens. Wait 10 minutes.' });
    const got = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!timingSafeEqual(createHash('sha256').update(got).digest(), want)) {
      if (failures.size > 10_000) failures.clear();
      failures.set(req.ip, { n: recent + 1, at: now() });
      return reply.code(401).send({ error: 'Wrong admin token.' });
    }
    failures.delete(req.ip);
  });

  app.get('/admin/api/devices', async () => {
    const list = Object.values(store.devices).sort((a, b) => b.lastSeen - a.lastSeen);
    const t = now();
    const seen = (ms: number) => list.filter((d) => t - d.lastSeen < ms).length;
    const by = (s: Status) => list.filter((d) => d.status === s).length;
    return {
      settings: store.settings,
      counts: {
        total: list.length,
        today: seen(86_400_000),
        week: seen(7 * 86_400_000),
        active: by('active'),
        restricted: by('restricted'),
        banned: by('banned'),
        pending: by('pending'),
      },
      devices: list,
    };
  });

  app.patch<{ Params: { id: string } }>('/admin/api/devices/:id', async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: 'No such device.' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (b.status !== undefined && !STATUSES.includes(b.status as Status))
      return reply.code(400).send({ error: 'Unknown status.' });
    let limit = d.dailyLimit;
    if (b.dailyLimit !== undefined) {
      limit = b.dailyLimit === null || b.dailyLimit === '' ? undefined : Number(b.dailyLimit);
      if (limit !== undefined && !(Number.isInteger(limit) && limit >= 0 && limit <= 10_000))
        return reply.code(400).send({ error: 'Daily limit is a whole number from 0 to 10000.' });
    }
    if (b.status !== undefined) d.status = b.status as Status;
    if (b.message !== undefined) d.message = clean(b.message, 300) || undefined;
    if (b.note !== undefined) d.note = clean(b.note, 200) || undefined;
    d.dailyLimit = limit;
    save(true);
    return d;
  });

  // Forgets a device; if it checks in again it starts over as a new copy. A banned one stays, or the ban would be lost.
  app.delete<{ Params: { id: string } }>('/admin/api/devices/:id', async (req, reply) => {
    const d = device(req.params.id);
    if (!d) return reply.code(404).send({ error: 'No such device.' });
    if (d.status === 'banned')
      return reply.code(409).send({ error: 'A banned device is kept so the ban holds. Allow it first to forget it.' });
    delete store.devices[d.id];
    save(true);
    return { ok: true };
  });

  app.put('/admin/api/settings', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.approval !== 'boolean')
      return reply.code(400).send({ error: 'approval must be true or false' });
    store.settings.approval = b.approval;
    save(true);
    return store.settings;
  });

  return app;
}
