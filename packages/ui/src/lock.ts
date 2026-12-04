// Privacy lock: lock Kairo on open and after idle time. Pure logic; the shell passes storage in, and timers are the globals (tests use fake timers).
export type IdleSetting = 'off' | '5' | '15' | '30';
export interface LockPrefs {
  idle: IdleSetting;
  onOpen: boolean;
}

export const LOCK_HOLD_MS = 1200; // hold-to-unlock time when Touch ID is not used
const KEY = 'kairo-lock';
const IDLE_VALUES: IdleSetting[] = ['off', '5', '15', '30'];

export function readLockPrefs(storage: Pick<Storage, 'getItem'>): LockPrefs {
  try {
    const v = JSON.parse(storage.getItem(KEY) ?? 'null') as Partial<LockPrefs> | null;
    const idle = IDLE_VALUES.includes(v?.idle as IdleSetting) ? (v!.idle as IdleSetting) : 'off';
    return { idle, onOpen: v?.onOpen === true };
  } catch {
    return { idle: 'off', onOpen: false }; // corrupt value: fail to unlocked, never to a stuck lock
  }
}

export function writeLockPrefs(storage: Pick<Storage, 'setItem'>, prefs: LockPrefs): void {
  storage.setItem(KEY, JSON.stringify(prefs));
}

export function idleLimitMs(idle: IdleSetting): number | null {
  return idle === 'off' ? null : Number(idle) * 60_000;
}

// Calls onLock once `limitMs` pass with no activity. activity() restarts the countdown; dispose() cancels it.
export function createIdleLock(limitMs: number, onLock: () => void) {
  let timer = setTimeout(onLock, limitMs);
  return {
    activity() {
      clearTimeout(timer);
      timer = setTimeout(onLock, limitMs);
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}
