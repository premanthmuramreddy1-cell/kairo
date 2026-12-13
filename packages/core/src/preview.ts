import { randomBytes } from 'node:crypto';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

// Serves web projects for the live preview on its own localhost port, so preview code never shares
// an origin with Kairo's UI. Each project gets its own random path token that opens only that project's
// folder, so one generated page cannot read another project's files (or anything else under root).
export function createPreviewServer(root: string) {
  const base = resolve(root);
  const scopes = new Map<string, string>(); // token -> the project folder it opens
  const tokenFor = (dir: string) => {
    for (const [t, d] of scopes) if (d === dir) return t;
    const t = randomBytes(16).toString('hex');
    scopes.set(t, dir);
    return t;
  };
  let server: Server | undefined;
  let starting: Promise<void> | undefined;
  let port = 0;

  const handle: Parameters<typeof createServer>[1] = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/');
    const scope = scopes.get(parts[1]);
    if (req.method !== 'GET' || !scope) return void res.writeHead(404).end('Not found');
    try {
      let file = resolve(base, decodeURIComponent(parts.slice(2).join('/')));
      if (file !== scope && !file.startsWith(scope + sep)) throw new Error('outside');
      if (statSync(file).isDirectory()) file = join(file, 'index.html');
      // Real paths, so a symlink a program left in its project can't reach the rest of the disk.
      const real = realpathSync(file);
      if (real !== realpathSync(scope) && !real.startsWith(realpathSync(scope) + sep)) throw new Error('outside');
      const size = statSync(file).size;
      res.writeHead(200, {
        'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': size,
        'cache-control': 'no-store',
      });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404).end('Not found');
    }
  };

  return {
    // URL for a page inside root; starts the server on first use.
    async urlFor(page: string) {
      const full = resolve(page);
      if (!full.startsWith(base + sep))
        throw new Error('Only projects Kairo made can be previewed.');
      // Every caller waits for the same start, so none gets the port 0 of a server still starting.
      starting ??= (async () => {
        server = createServer(handle);
        await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
        port = (server.address() as { port: number }).port;
      })();
      await starting;
      const rel = relative(base, full).split(sep);
      const token = tokenFor(rel.length > 1 ? join(base, rel[0]) : full); // the project folder, or only the loose page itself
      return `http://127.0.0.1:${port}/${token}/${rel.map(encodeURIComponent).join('/')}`;
    },
    isRunning: () => server !== undefined,
    // Closes the server (and its open connections); a later urlFor starts a fresh one.
    close: () =>
      new Promise<void>((ok) => {
        const s = server;
        server = starting = undefined;
        if (!s) return ok();
        s.close(() => ok());
        s.closeAllConnections();
      }),
  };
}
