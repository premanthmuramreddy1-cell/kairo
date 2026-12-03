import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { delimiter } from 'node:path';

const OUTPUT_CAP = 8_000;
// Where Homebrew, python.org and nvm usually put runtimes, for apps opened from Finder with a short PATH.
const EXTRA_PATH = [
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/usr/bin',
  '/bin',
  '/Library/Frameworks/Python.framework/Versions/Current/bin',
];

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

// On macOS, code may only write inside its own folder (plus temp dirs). Reading and network stay open.
// shortcut: no write sandbox on Windows/Linux yet, the folder + clean env + timeout still apply; add one before those betas.
function macProfile(dir: string) {
  const q = (p: string) => JSON.stringify(p);
  return `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${q(dir)}) (subpath "/private/var/folders") (subpath "/private/tmp") (subpath "/dev"))`;
}

// Runs one program in `cwd` with no secrets in its environment, a hard timeout and capped output.
export function runSandboxed(
  cmd: string,
  args: string[],
  opts: {
    cwd: string;
    timeoutMs: number;
    stdin?: string;
    env?: Record<string, string>;
    signal?: AbortSignal;
  },
): Promise<RunResult> {
  const cwd = realpathSync(opts.cwd);
  const env = {
    PATH: [...(process.env.PATH ?? '').split(delimiter), ...EXTRA_PATH]
      .filter(Boolean)
      .join(delimiter),
    HOME: cwd,
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    LANG: 'en_US.UTF-8',
    ...opts.env,
  };
  const [bin, argv] =
    process.platform === 'darwin'
      ? ['/usr/bin/sandbox-exec', ['-p', macProfile(cwd), cmd, ...args]]
      : [cmd, args];
  return new Promise((resolve) => {
    const child = spawn(bin, argv, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const take = (prev: string, chunk: Buffer) =>
      prev.length < OUTPUT_CAP ? prev + chunk.toString('utf8') : prev;
    child.stdout.on('data', (c: Buffer) => (stdout = take(stdout, c)));
    child.stderr.on('data', (c: Buffer) => (stderr = take(stderr, c)));
    // Kill the whole process group so compiled programs and their children die too.
    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => ((timedOut = true), kill()), opts.timeoutMs);
    opts.signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      const cut = (s: string) =>
        s.length > OUTPUT_CAP ? `${s.slice(0, OUTPUT_CAP)}\n…(output cut)` : s;
      resolve({ code, stdout: cut(stdout), stderr: cut(stderr), timedOut });
    });
    child.stdin.on('error', () => {}); // the program may exit without reading its input
    child.stdin.end(opts.stdin ?? '');
  });
}

// True when a command exists on this machine (checked with the same PATH programs get).
export async function hasCommand(cmd: string, cwd: string) {
  const r = await runSandboxed('/bin/sh', ['-c', `command -v ${cmd}`], { cwd, timeoutMs: 5_000 });
  return r.code === 0;
}
