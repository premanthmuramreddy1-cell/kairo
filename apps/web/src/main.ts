import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { aesCipher, createKairo } from '@kairo/core';
import { buildServer } from './server.ts';

const API_PORT = 4317;
const dataDir = join(homedir(), '.kairo');
const token = randomBytes(24).toString('hex');
const kairo = createKairo({
  dataDir,
  outRoot: join(homedir(), 'Documents', 'Kairo'),
  cipher: aesCipher(join(dataDir, 'device.key')),
});

// API listens on localhost only; Vite serves the shared UI on 5173 and proxies /api to it.
await buildServer(token, kairo).listen({ host: '127.0.0.1', port: API_PORT });

const vite = await createServer({
  root: fileURLToPath(new URL('../../../packages/ui', import.meta.url)),
  configFile: fileURLToPath(new URL('../../../packages/ui/vite.config.ts', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    open: `/#token=${token}`,
    proxy: { '/api': `http://127.0.0.1:${API_PORT}` },
  },
});
await vite.listen();
console.log(`Kairo web is running: http://localhost:5173/#token=${token}`);
