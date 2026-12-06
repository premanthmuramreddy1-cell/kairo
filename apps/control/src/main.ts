import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildControlServer } from './server.ts';

// Run on a server you own: npm run control (or set KAIRO_ADMIN_TOKEN yourself; PORT defaults to 8787)
// Then build or start Kairo with KAIRO_CONTROL_URL=https://<that server> and open https://<that server>/admin.
// Put it behind HTTPS (a reverse proxy such as Caddy); the admin token must never travel over plain HTTP.
const dataFile =
  process.env.KAIRO_CONTROL_DATA ?? join(homedir(), '.kairo-control', 'devices.json');
// No token given: make one once and keep it next to the data, readable only by this user.
const tokenFile = join(dirname(dataFile), 'admin-token');
let token = process.env.KAIRO_ADMIN_TOKEN ?? '';
if (!token) {
  if (!existsSync(tokenFile)) {
    mkdirSync(dirname(tokenFile), { recursive: true });
    writeFileSync(tokenFile, randomBytes(24).toString('hex'), { mode: 0o600 });
  }
  token = readFileSync(tokenFile, 'utf8').trim();
  console.log(`Admin token saved in ${tokenFile} (never printed). Read it with: cat "${tokenFile}"`);
}
const app = buildControlServer({
  file: dataFile,
  adminToken: token,
  trustProxy: process.env.TRUST_PROXY || undefined, // e.g. 127.0.0.1 when Caddy or nginx runs on the same server
});
const port = Number(process.env.PORT) || 8787;
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port }).catch((e: NodeJS.ErrnoException) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${port} is already in use: Kairo control is probably running already. Open http://127.0.0.1:${port}/admin, or stop the other one first.`);
  process.exit(1);
});
console.log(`Kairo control on http://${process.env.HOST ?? '127.0.0.1'}:${port}/admin`);
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.on(sig, () => void app.close().then(() => process.exit(0)));
