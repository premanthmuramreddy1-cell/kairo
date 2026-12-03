import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import type { createKeystore } from '@kairo/core';

type Keystore = ReturnType<typeof createKeystore>;

// HTTP side of KairoAPI. Every request must carry the session token printed at startup.
export function buildServer(token: string, keystore: Keystore) {
  const app = Fastify();
  const expected = Buffer.from(token);

  app.addHook('onRequest', async (req, reply) => {
    const got = Buffer.from(String(req.headers['x-kairo-token'] ?? ''));
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
      return reply.code(401).send({ error: 'Missing or wrong session token. Reopen the link from the terminal.' });
    }
  });

  app.get('/api/keys', () => keystore.listKeys());

  app.post<{ Body: { provider?: unknown; key?: unknown } }>('/api/keys', async (req, reply) => {
    try {
      return await keystore.setKey(req.body?.provider, req.body?.key);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  return app;
}
