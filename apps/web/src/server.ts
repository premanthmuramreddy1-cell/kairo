import Fastify, { type FastifyReply } from 'fastify';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import type { Kairo } from '@kairo/core';

// HTTP + Server-Sent Events side of KairoAPI. Every request carries the session token printed at
// startup: as a header for fetch, or ?token= for EventSource and downloads (they can't set headers).
export function buildServer(token: string, kairo: Kairo) {
  const app = Fastify({ bodyLimit: 40 * 1024 * 1024 }); // base64 of a 20 MB file, plus JSON
  const expected = Buffer.from(token);
  const fail = (reply: FastifyReply, e: unknown) =>
    reply.code(400).send({ error: (e as Error).message });

  app.addHook('onRequest', async (req, reply) => {
    const raw = req.headers['x-kairo-token'] ?? (req.query as Record<string, unknown>)?.token ?? '';
    const got = Buffer.from(String(raw));
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      return reply
        .code(401)
        .send({ error: 'Missing or wrong session token. Reopen the link from the terminal.' });
    }
  });

  app.get('/api/keys', () => kairo.listKeys());
  app.get('/api/usage', () => kairo.getUsage());
  app.post('/api/keys/check', () => kairo.checkKeys());
  app.post<{ Body: { text?: unknown } }>('/api/prime', (req) => kairo.prime(req.body?.text));
  app.post<{ Body: { provider?: unknown; key?: unknown } }>('/api/keys', (req, reply) =>
    kairo.setKey(req.body?.provider, req.body?.key).catch((e) => fail(reply, e)),
  );
  app.get('/api/threads', () => kairo.listThreads());
  app.get<{ Params: { id: string } }>('/api/threads/:id', (req, reply) =>
    kairo.getThread(req.params.id).catch((e) => fail(reply, e)),
  );
  app.post<{ Params: { id: string }; Body: { at?: unknown; rating?: unknown; comment?: unknown } }>(
    '/api/threads/:id/feedback',
    (req, reply) =>
      kairo
        .setFeedback(req.params.id, req.body?.at, req.body?.rating, req.body?.comment)
        .then(() => ({ ok: true }))
        .catch((e) => fail(reply, e)),
  );
  // Chat actions. Ids and text are checked again in the core service.
  const chat = (
    reply: FastifyReply,
    run: () => Promise<unknown>,
  ) => run().then((v) => (v === undefined ? { ok: true } : v), (e) => fail(reply, e));
  app.post<{ Params: { id: string } }>('/api/threads/:id/delete', (req, reply) =>
    chat(reply, () => kairo.deleteChat(req.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/threads/:id/restore', (req, reply) =>
    chat(reply, () => kairo.restoreChat(req.params.id)),
  );
  app.post<{ Params: { id: string }; Body: { title?: unknown } }>(
    '/api/threads/:id/rename',
    (req, reply) =>
      chat(reply, () =>
        typeof req.body?.title === 'string' ? kairo.renameChat(req.params.id, req.body.title) : Promise.reject(new Error('Give the chat a name.')),
      ),
  );
  app.post<{ Params: { id: string }; Body: { pinned?: unknown } }>(
    '/api/threads/:id/pin',
    (req, reply) => chat(reply, () => kairo.setChatPinned(req.params.id, req.body?.pinned === true)),
  );
  app.post<{ Params: { id: string } }>('/api/threads/:id/export', (req, reply) =>
    chat(reply, () => kairo.exportChat(req.params.id).then((path) => ({ path }))),
  );
  app.post<{ Params: { id: string } }>('/api/threads/:id/regenerate', (req, reply) =>
    chat(reply, () => kairo.regenerate(req.params.id)),
  );
  app.post<{ Params: { id: string }; Body: { text?: unknown } }>(
    '/api/threads/:id/edit-last',
    (req, reply) =>
      chat(reply, () =>
        typeof req.body?.text === 'string' ? kairo.editLast(req.params.id, req.body.text) : Promise.reject(new Error('Type a message first.')),
      ),
  );
  app.get('/api/report', () => kairo.problemReport().then((text) => ({ text })));
  app.post<{
    Body: { threadId?: unknown; text?: unknown; secondOpinion?: unknown; attachments?: unknown };
  }>('/api/send', (req, reply) =>
    kairo
      .send(
        req.body?.threadId ?? null,
        req.body?.text,
        req.body?.secondOpinion,
        req.body?.attachments,
      )
      .catch((e) => fail(reply, e)),
  );
  app.post<{ Body: { name?: unknown; data?: unknown } }>('/api/attach', (req, reply) =>
    kairo
      .addAttachment(req.body?.name as string, req.body?.data as string)
      .catch((e) => fail(reply, e)),
  );
  app.post<{ Body: { runId?: unknown } }>('/api/stop', async (req) => {
    await kairo.stop(String(req.body?.runId));
    return { ok: true };
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    reply.raw.write(': connected\n\n');
    reply.raw.write(`data: ${JSON.stringify(kairo.snapshot())}\n\n`); // a refreshed page gets its runs and approvals back
    // Returns true only if the event was written to a live socket; a dropped client keeps its reminders.
    const off = kairo.onEvent((e) => {
      if (reply.raw.destroyed || !reply.raw.writable || reply.raw.writableEnded) return false;
      reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
      return true;
    });
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    // The response socket's close is the real disconnect (req 'close' can fire once the request body is read).
    reply.raw.on('close', () => {
      off();
      clearInterval(ping);
    });
  });

  app.get<{ Querystring: { path?: string } }>('/api/preview', (req, reply) =>
    kairo.previewUrl(req.query.path).then(
      (url) => ({ url }),
      (e) => fail(reply, e),
    ),
  );
  app.post<{ Params: { id: string } }>('/api/edits/:id/apply', (req, reply) =>
    kairo.applyEdit(req.params.id).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );
  app.post<{ Params: { id: string } }>('/api/edits/:id/discard', (req, reply) =>
    kairo.discardEdit(req.params.id).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );

  app.get<{ Querystring: { threadId?: string; path?: string } }>('/api/versions', (req, reply) =>
    kairo.listVersions(req.query.threadId, req.query.path).then(
      (versions) => ({ versions }),
      (e) => fail(reply, e),
    ),
  );
  app.post<{ Body: { threadId?: string; path?: string; versionId?: string } }>(
    '/api/versions/restore',
    (req, reply) =>
      kairo.restoreVersion(req.body?.threadId, req.body?.path, req.body?.versionId).then(
        () => ({ ok: true }),
        (e) => fail(reply, e),
      ),
  );

  // shortcut: web mode approves submits with the hold-to-confirm only; add a WebAuthn passkey check before beta.
  app.post<{ Params: { id: string }; Body: { answer?: unknown } }>('/api/waits/:id', (req, reply) =>
    kairo.answerWait(req.params.id, req.body?.answer).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );
  app.get('/api/local-model', () => kairo.getLocalModel());
  app.post<{ Body: { name: string } }>('/api/local-model', (req, reply) =>
    kairo.setLocalModel(String(req.body?.name ?? '')).catch((e) => fail(reply, e)),
  );
  app.get('/api/profile', () => kairo.getProfile());
  app.post<{ Body: unknown }>('/api/profile', (req, reply) =>
    kairo.setProfile(req.body).catch((e) => fail(reply, e)),
  );
  app.get('/api/applications', () => kairo.listApplications());
  app.get('/api/radar', () => kairo.listRadar());
  app.post<{ Params: { id: string } }>('/api/radar/:id/remove', (req, reply) =>
    kairo.removeRadar(req.params.id).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );
  app.get('/api/skills', () => kairo.listSkills());
  app.get('/api/memory', () => kairo.listMemories());
  app.post<{ Params: { id: string } }>('/api/memory/:id/remove', (req, reply) =>
    kairo.removeMemory(req.params.id).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );
  app.get('/api/routines', () => kairo.listRoutines());
  app.post<{ Params: { id: string; action: string } }>(
    '/api/routines/:id/:action',
    (req, reply) => {
      const { id, action } = req.params;
      if (action !== 'pause' && action !== 'resume')
        return reply.code(400).send({ error: 'Use pause or resume.' });
      return kairo.setRoutinePaused(id, action === 'pause').then(
        () => ({ ok: true }),
        (e) => fail(reply, e),
      );
    },
  );
  app.post<{ Params: { id: string } }>('/api/skills/:id/remove', (req, reply) =>
    kairo.removeSkill(req.params.id).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );
  app.get('/api/activity', () => kairo.listActivity());
  app.get('/api/activity/paused', () => kairo.activityPaused().then((paused) => ({ paused })));
  app.post<{ Body: { id?: unknown } }>('/api/activity/stop', (req, reply) =>
    done(kairo.stopActivity(req.body?.id), reply),
  );
  app.post('/api/activity/stop-all', (_req, reply) => done(kairo.stopAll(), reply));
  app.post('/api/activity/resume', (_req, reply) => done(kairo.resumeBackground(), reply));
  app.get('/api/data', (_req, reply) => kairo.dataSummary().catch((e) => fail(reply, e)));
  app.get('/api/data/export', (_req, reply) =>
    kairo.exportEverything().then(
      (zip) =>
        reply
          .header('content-disposition', 'attachment; filename="Kairo export.zip"')
          .type('application/zip')
          .send(zip),
      (e) => fail(reply, e),
    ),
  );
  app.post<{ Body: { alsoKeys?: unknown } }>('/api/data/delete', (req, reply) =>
    kairo.deleteEverything(req.body?.alsoKeys === true).then(
      () => ({ ok: true }),
      (e) => fail(reply, e),
    ),
  );
  app.get('/api/integrations', () => kairo.integrationStatus());
  const done = (p: Promise<unknown>, reply: any) =>
    p.then(
      (v) => (v === undefined ? { ok: true } : v),
      (e) => fail(reply, e),
    );
  app.post<{ Body: { clientId?: unknown; clientSecret?: unknown } }>(
    '/api/integrations/google',
    (req, reply) => done(kairo.googleConnect(req.body?.clientId, req.body?.clientSecret), reply),
  );
  app.post('/api/signin/google', (_req, reply) => done(kairo.googleSignIn(), reply));
  app.get('/api/whatsapp', (_req, reply) => done(kairo.whatsappStatus(), reply));
  app.get('/api/whatsapp/inbox', (_req, reply) => done(kairo.whatsappInbox(), reply));
  app.get('/api/deadlines', (_req, reply) => done(kairo.deadlines(), reply));
  app.get('/api/access', (_req, reply) => done(kairo.access(), reply));
  app.post('/api/whatsapp/link', (_req, reply) => done(kairo.whatsappLink(), reply));
  app.post('/api/whatsapp/unlink', (_req, reply) => done(kairo.whatsappUnlink(), reply));
  app.post('/api/signin/openrouter', (_req, reply) => done(kairo.openrouterSignIn(), reply));
  app.post('/api/integrations/google/disconnect', (_req, reply) =>
    done(kairo.googleDisconnect(), reply),
  );
  app.post<{ Body: { token?: unknown } }>('/api/integrations/github', (req, reply) =>
    done(
      kairo.githubConnect(req.body?.token).then((login) => ({ login })),
      reply,
    ),
  );
  app.post('/api/integrations/github/device', (_req, reply) =>
    done(kairo.githubDeviceStart(), reply),
  );
  app.post('/api/integrations/github/disconnect', (_req, reply) =>
    done(kairo.githubDisconnect(), reply),
  );
  // Raw push-to-talk audio (audio/webm etc.) up to 20 MB.
  app.addContentTypeParser(
    /^audio\//,
    { parseAs: 'buffer', bodyLimit: 20 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );
  app.post<{ Body: Buffer }>('/api/transcribe', (req, reply) =>
    kairo
      .transcribe(new Uint8Array(req.body ?? []), String(req.headers['content-type'] ?? ''))
      .then(
        (text) => ({ text }),
        (e) => fail(reply, e),
      ),
  );

  // Downloads a file Kairo made (only from its output folder); project folders come as a .zip.
  app.get<{ Querystring: { path?: string } }>('/api/file', async (req, reply) => {
    try {
      const path = await kairo.exportPath(req.query.path);
      // RFC 5987 form so spaces and non-ASCII names survive the download.
      reply.header(
        'content-disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`,
      );
      reply.raw.once('close', () => void kairo.releaseExport(path)); // drops a temporary zip once sent
      return reply.type('application/octet-stream').send(createReadStream(path));
    } catch (e) {
      return fail(reply, e);
    }
  });

  return app;
}
