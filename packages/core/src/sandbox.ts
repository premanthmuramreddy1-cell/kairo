import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';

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

// Programs running right now, so the Activity panel can list and stop them (and quitting can kill them all).
interface Child {
  label: string;
  since: number;
  kill: () => void;
}
const children = new Map<number, Child>();
let nextChild = 1;
export const listChildren = () =>
  [...children].map(([n, c]) => ({ id: `proc:${n}`, label: c.label, since: c.since }));
// Kills one program (by `proc:<n>` id) or all of them; returns how many were signalled.
export function killChildren(id?: string) {
  let n = 0;
  for (const [k, c] of children)
    if (!id || id === `proc:${k}`) (c.kill(), n++);
  return n;
}

// Programs run in their own process group, so they would outlive a crashed or force-quit Kairo.
process.once('exit', () => killChildren());

// macOS sandbox for generated code: no network at all, writes only in its own folder and its own temp folder,
// and no reading of personal files: everything under /Users and /Volumes is closed except the
// project folder and the per-user places language runtimes live (nvm, pyenv, pip --user, ...).
const RUNTIME_DIRS = ['.nvm', '.volta', '.pyenv', '.local', '.cargo', '.rustup', '.sdkman', '.jdks', 'Library/Python', 'Library/Java'];
export function macProfile(dir: string, tmp: string, home = homedir()) {
  const q = (p: string) => JSON.stringify(p);
  const runtimes = RUNTIME_DIRS.map((d) => `(subpath ${q(join(home, d))})`).join(' ');
  return [
    '(version 1)(allow default)',
    '(deny network*)',
    `(deny file-write*)(allow file-write* (subpath ${q(dir)}) (subpath ${q(tmp)}) (subpath "/dev"))`,
    '(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/var/root"))',
    `(allow file-read-data (subpath ${q(dir)}) (subpath ${q(tmp)}) ${runtimes})`,
  ].join('');
}

// A Mac's /usr/bin/cc and c++ are stubs that run xcrun, which writes a lookup cache outside the sandbox and
// prints errors when it cannot. So the real compiler is looked up once, out here, and run directly. (Letting
// the sandbox write that cache instead would let generated code change which programs run later.)
let clang: { cc: string; cxx: string; sdk: string } | null | undefined;
function realCompiler(cmd: string, args: string[]): string[] {
  if (cmd !== 'cc' && cmd !== 'c++') return [cmd, ...args];
  if (clang === undefined) {
    try {
      const find = (...what: string[]) =>
        execFileSync('/usr/bin/xcrun', what, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
      clang = { cc: find('--find', 'clang'), cxx: find('--find', 'clang++'), sdk: find('--show-sdk-path') };
    } catch {
      clang = null; // no developer tools: the stub's own message says how to install them
    }
  }
  return clang ? [cmd === 'cc' ? clang.cc : clang.cxx, '-isysroot', clang.sdk, ...args] : [cmd, ...args];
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
    LANG: 'en_US.UTF-8',
    ...opts.env,
  };
  // shortcut: only macOS has an isolation profile; Windows/Linux refuse to run code until one is added (e.g. bwrap / AppContainer).
  if (process.platform !== 'darwin')
    return Promise.resolve({ code: null, stdout: '', stderr: 'Running code needs the macOS sandbox, which this computer does not have. Kairo wrote the files; run them yourself.', timedOut: false });
  // A temp folder for this run only, so programs cannot touch other apps' temp files; removed when it ends.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'kairo-run-')));
  const cleanup = () => rmSync(tmp, { recursive: true, force: true });
  const [bin, argv] = ['/usr/bin/sandbox-exec', ['-p', macProfile(cwd, tmp), ...realCompiler(cmd, args)]];
  return new Promise((resolve) => {
    let child: ChildProcess | undefined;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let done = false;
    // Kill the whole process group so compiled programs and their children die too.
    const kill = () => {
      try {
        if (child?.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const slot = nextChild++;
    children.set(slot, {
      label: `Program: ${[basename(cmd), ...args.filter((a) => !a.startsWith('-')).map((a) => basename(a))].join(' ').slice(0, 60)}`,
      since: Date.now(),
      kill,
    });
    // Every ending (exit, error, time limit, Stop) goes through here once. It does not wait for the pipes
    // to close: a grandchild that left the process group could hold them open forever.
    // shortcut: such an escaped grandchild keeps running (still sandboxed); a per-run session kill would end it.
    const finish = (code: number | null, extra = '') => {
      if (done) return;
      done = true;
      children.delete(slot);
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
      kill(); // also stops children left running after the program itself exited
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      cleanup();
      const cut = (s: string) =>
        s.length > OUTPUT_CAP ? `${s.slice(0, OUTPUT_CAP)}\n…(output cut)` : s;
      resolve({ code, stdout: cut(stdout), stderr: cut(stderr + extra), timedOut });
    };
    const stop = () => finish(null);
    const timer = setTimeout(() => ((timedOut = true), finish(null)), opts.timeoutMs);
    try {
      child = spawn(bin, argv, { cwd, env: { ...env, TMPDIR: tmp }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return finish(null, (e as Error).message);
    }
    const take = (prev: string, chunk: Buffer) =>
      prev.length < OUTPUT_CAP ? prev + chunk.toString('utf8') : prev;
    child.stdout!.on('data', (c: Buffer) => (stdout = take(stdout, c)));
    child.stderr!.on('data', (c: Buffer) => (stderr = take(stderr, c)));
    if (opts.signal?.aborted) return finish(null);
    opts.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
    // 'close' waits for the output pipes; a background child left holding them would stall it, so after the
    // program exits give the pipes a moment to drain, then finish anyway.
    child.on('exit', (code) => setTimeout(() => finish(code), 300).unref());
    child.stdin!.on('error', () => {}); // the program may exit without reading its input
    child.stdin!.end(opts.stdin ?? '');
  });
}

// True when a command exists on this machine (checked with the same PATH programs get).
export async function hasCommand(cmd: string, cwd: string) {
  const r = await runSandboxed('/bin/sh', ['-c', `command -v ${cmd}`], { cwd, timeoutMs: 5_000 });
  return r.code === 0;
}
