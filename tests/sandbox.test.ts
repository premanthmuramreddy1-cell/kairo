import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { runSandboxed } from '../packages/core/src/sandbox';
import { tempDir } from './helpers';

// The sandbox only exists on macOS; elsewhere runSandboxed refuses to run code at all.
describe.runIf(process.platform === 'darwin')('code sandbox', () => {
  it('stops at the time limit even when a grandchild escapes the process group, and removes its temp folder', async () => {
    const started = Date.now();
    const r = await runSandboxed(
      'python3',
      [
        '-c',
        'import os,time\nif os.fork()==0:\n    os.setsid(); time.sleep(5); os._exit(0)\nprint(os.environ["TMPDIR"], flush=True); time.sleep(5)',
      ],
      { cwd: tempDir(), timeoutMs: 1000 },
    );
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(4000);
    const own = r.stdout.trim();
    expect(own).toContain('kairo-run-');
    expect(existsSync(own)).toBe(false);
  });

  it('reports a normal exit at once when a background child keeps the output open', async () => {
    const started = Date.now();
    const r = await runSandboxed('/bin/sh', ['-c', 'echo done; (sleep 5) &'], {
      cwd: tempDir(),
      timeoutMs: 8000,
    });
    expect(r).toMatchObject({ code: 0, timedOut: false });
    expect(r.stdout).toContain('done');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('writes only in the project and its own temp folder, never the shared temp folders', async () => {
    const r = await runSandboxed(
      '/bin/sh',
      [
        '-c',
        `echo x > "$TMPDIR/own" && echo own-ok; echo x > /private/tmp/kairo-sbx-test || echo shared-denied; echo x > "${tmpdir()}/kairo-sbx-test" || echo tmp-denied`,
      ],
      { cwd: tempDir(), timeoutMs: 10_000 },
    );
    expect(r.stdout).toContain('own-ok');
    expect(r.stdout).toContain('shared-denied');
    expect(r.stdout).toContain('tmp-denied');
  });
});
