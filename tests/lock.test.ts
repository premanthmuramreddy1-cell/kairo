import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIdleLock, idleLimitMs, LOCK_HOLD_MS, readLockPrefs, writeLockPrefs } from '../packages/ui/src/lock.ts';

const MIN = 60_000;

describe('idle lock timer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('locks only after the full idle limit with no activity', () => {
    const onLock = vi.fn();
    createIdleLock(5 * MIN, onLock);
    vi.advanceTimersByTime(5 * MIN - 1);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('activity restarts the countdown', () => {
    const onLock = vi.fn();
    const idle = createIdleLock(5 * MIN, onLock);
    vi.advanceTimersByTime(4 * MIN);
    idle.activity();
    vi.advanceTimersByTime(4 * MIN);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MIN);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('dispose cancels a pending lock', () => {
    const onLock = vi.fn();
    const idle = createIdleLock(MIN, onLock);
    idle.dispose();
    vi.advanceTimersByTime(10 * MIN);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('maps the setting to milliseconds and off to null', () => {
    expect(idleLimitMs('off')).toBeNull();
    expect(idleLimitMs('5')).toBe(5 * MIN);
    expect(idleLimitMs('15')).toBe(15 * MIN);
    expect(idleLimitMs('30')).toBe(30 * MIN);
  });

  it('hold-to-unlock takes 1.2 seconds', () => {
    expect(LOCK_HOLD_MS).toBe(1200);
  });
});

describe('lock preferences storage', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };

  it('defaults to off and not locked on open', () => {
    expect(readLockPrefs(mem())).toEqual({ idle: 'off', onOpen: false });
  });

  it('round-trips a saved setting', () => {
    const s = mem();
    writeLockPrefs(s, { idle: '15', onOpen: true });
    expect(readLockPrefs(s)).toEqual({ idle: '15', onOpen: true });
  });

  it('ignores unknown idle values and corrupt JSON instead of locking the user out', () => {
    const s = mem();
    s.setItem('kairo-lock', JSON.stringify({ idle: '999', onOpen: 'yes' }));
    expect(readLockPrefs(s)).toEqual({ idle: 'off', onOpen: false });
    s.setItem('kairo-lock', '{not json');
    expect(readLockPrefs(s)).toEqual({ idle: 'off', onOpen: false });
  });
});
