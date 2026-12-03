import Fastify, { type FastifyReply } from 'fastify';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type { Kairo } from '@kairo/core';

// HTTP + Server-Sent Events side of KairoAPI. Every request carries the session token printed at
// startup: as a header for fetch, or ?token= for EventSource and downloads (they can't set headers).
export function buildServer(token: string, kairo: Kairo) {
  const app = Fastify();
  const expected = Buffer.from(token);
  const fail = (reply: FastifyReply, e: unknown) => reply.code(400).send({ error: (e as Error).message });

  app.addHook('onRequest', async (req, reply) => {
    const raw = req.headers['x-kairo-token'] ?? (req.query as Record<string, unknown>)?.token ?? '';
    const got = Buffer.from(String(raw));
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      return reply.code(401).send({ error: 'Missing or wrong session token. Reopen the link from the terminal.' });
    }
  });

  app.get('/api/keys', () => kairo.listKeys());
  app.post<{ Body: { provider?: unknown; key?: unknown } }>('/api/keys', (req, reply) =>
    kairo.setKey(req.body?.provider, req.body?.key).catch((e) => fail(reply, e)),
  );
  app.get('/api/threads', () => kairo.listThreads());
  app.get<{ Params: { id: string } }>('/api/threads/:id', (req, reply) =>
    kairo.getThread(req.params.id).catch((e) => fail(reply, e)),
  );
  app.post<{ Body: { threadId?: unknown; text?: unknown } }>('/api/send', (req, reply) =>
    kairo.send(req.body?.threadId ?? null, req.body?.text).catch((e) => fail(reply, e)),
  );
  app.post<{ Body: { runId?: unknown } }>('/api/stop', async (req) => {
    await kairo.stop(String(req.body?.runId));
    return { ok: true };
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    reply.raw.write(': connected\n\n');
    const off = kairo.onEvent((e) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`));
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => {
      off();
      clearInterval(ping);
    });
  });

  // Downloads a file Kairo made (only from its output folder).
  app.get<{ Querystring: { path?: string } }>('/api/file', (req, reply) => {
    try {
      const path = kairo.resolveFile(req.query.path);
      // RFC 5987 form so spaces and non-ASCII names survive the download.
      reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`);
      return reply.type('application/octet-stream').send(createReadStream(path));
    } catch (e) {
      return fail(reply, e);
    }
  });

  return app;
}
