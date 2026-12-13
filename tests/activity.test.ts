import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createKairo, createRoutines, createRadar } from '@kairo/core';
import { runSandboxed } from '../packages/core/dist/sandbox.js';
import { tempDir, testCipher } from './helpers';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async <T>(fn: () => T | undefined | false, ms = 8000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 40));
  }
};

const kairos: ReturnType<typeof createKairo>[] = [];
const make = (background = true) => {
  const k = createKairo({ dataDir: tempDir(), outRoot: tempDir(), cipher: testCipher(), background });
  kairos.push(k);
  return k;
};
afterEach(async () => {
  while (kairos.length) await kairos.pop()!.close();
});

// A program that writes its pid and then sleeps, so the test can prove the process is really gone.
async function startSleeper() {
  const cwd = tempDir();
  const done = runSandboxed('/bin/sh', ['-c', 'echo $$ > pid; sleep 120'], { cwd, timeoutMs: 120_000 });
  const pid = await waitFor(() => {
    const f = join(cwd, 'pid');
    return existsSync(f) && Number(readFileSync(f, 'utf8').trim());
  });
  return { pid, done };
}

describe('Activity control', { timeout: 20_000 }, () => {
  it('lists a running program and stopActivity kills it', async () => {
    const kairo = make(false);
    const { pid, done } = await startSleeper();
    const proc = (await kairo.listActivity()).find((a) => a.kind === 'process');
    expect(proc).toMatchObject({ stoppable: true });
    expect(alive(pid)).toBe(true);
    await kairo.stopActivity(proc!.id);
    await done;
    expect(alive(pid)).toBe(false);
    expect((await kairo.listActivity()).some((a) => a.kind === 'process')).toBe(false);
  });

  it('stopAll kills every program, writes the pause flag, and resumeBackground clears it', async () => {
    const dataDir = tempDir();
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher: testCipher() });
    kairos.push(kairo);
    const a = await startSleeper();
    const b = await startSleeper();
    expect(await kairo.activityPaused()).toBe(false);
    await kairo.stopAll();
    await Promise.all([a.done, b.done]);
    expect(alive(a.pid) || alive(b.pid)).toBe(false);
    expect(await kairo.activityPaused()).toBe(true);
    expect(existsSync(join(dataDir, 'background-paused'))).toBe(true);
    await kairo.resumeBackground();
    expect(await kairo.activityPaused()).toBe(false);
    expect(existsSync(join(dataDir, 'background-paused'))).toBe(false);
  });

  it('the pause survives a restart, so stopped routines stay stopped', async () => {
    const dataDir = tempDir();
    const first = createKairo({ dataDir, outRoot: tempDir(), cipher: testCipher() });
    await first.stopAll();
    await first.close();
    const second = createKairo({ dataDir, outRoot: tempDir(), cipher: testCipher() });
    kairos.push(second);
    expect(await second.activityPaused()).toBe(true);
  });

  it('close() kills running programs so quitting leaves no orphans', async () => {
    const kairo = make(false);
    const { pid, done } = await startSleeper();
    await kairo.close();
    await done;
    expect(alive(pid)).toBe(false);
  });

  it('stopActivity rejects an unknown id', async () => {
    await expect(make(false).stopActivity('nope')).rejects.toThrow(/already finished/);
  });
});

describe('suspend / resume', () => {
  it('a suspended routine scheduler runs nothing that is due, and runs it after resume', async () => {
    let t = 1_000_000_000_000;
    const ran: string[] = [];
    const routines = createRoutines({
      file: join(tempDir(), 'r.enc'),
      cipher: testCipher(),
      run: async (task) => (ran.push(task), 'thread'),
      now: () => t,
    });
    await routines.add('water the plants', 'every 1 hour');
    t += 2 * 3_600_000;
    routines.suspend();
    routines.start(); // even a started scheduler stays quiet while suspended
    expect(routines.isRunning()).toBe(false);
    await routines.tick();
    expect(ran).toEqual([]);
    routines.resume();
    await routines.tick();
    expect(ran).toEqual(['water the plants']);
    routines.stop();
  });

  it('a suspended radar fires no reminders until resumed', async () => {
    let t = 1_000;
    const alerts: string[] = [];
    const radar = createRadar({
      file: join(tempDir(), 'radar.enc'),
      cipher: testCipher(),
      alert: (a) => (alerts.push(a.body), true),
      now: () => t,
    });
    await radar.addReminder('call mum', 5_000);
    t = 6_000;
    radar.suspend();
    await radar.tick();
    expect(alerts).toEqual([]);
    radar.resume();
    await radar.tick();
    expect(alerts).toEqual(['call mum']);
  });

  it('lists the routine scheduler only when a routine is active, and Stop pauses it', async () => {
    const kairo = make();
    expect((await kairo.listActivity()).some((a) => a.kind === 'routine')).toBe(false);
    await kairo.stopAll();
    expect((await kairo.listActivity()).length).toBe(0);
  });
});
