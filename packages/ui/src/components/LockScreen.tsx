import { useEffect, useRef, useState } from 'react';
import { APP_NAME } from '@kairo/core/config';
import { LOCK_HOLD_MS } from '../lock';

// Full-screen lock. App renders nothing else while this is up. Desktop on a Touch ID Mac asks the shell first; everywhere else holds the button.
export function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const touchId = (window.kairo as unknown as { unlock?: () => Promise<string> } | undefined)?.unlock;
  const [holdOnly, setHoldOnly] = useState(!touchId);
  const [holding, setHolding] = useState(false);
  const [note, setNote] = useState('');
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function useTouchId() {
    setNote('');
    try {
      if ((await touchId!()) === 'unlocked') onUnlock();
      else setHoldOnly(true);
    } catch {
      setHoldOnly(true); // the hold button must appear, or a failed sensor leaves no way in
      setNote('Touch ID was not confirmed. Try again, or hold the button.');
    }
  }

  const startHold = () => {
    if (timer.current !== undefined) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      onUnlock();
    }, LOCK_HOLD_MS);
  };
  const cancelHold = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
  };

  return (
    <div className="lock-screen" role="dialog" aria-modal="true" aria-labelledby="lock-title">
      <div className="lock-card">
        <h1 id="lock-title">{APP_NAME} is locked</h1>
        <p className="muted">Your chats are hidden until you unlock.</p>
        {touchId && !holdOnly && (
          <button className="primary" onClick={useTouchId}>
            Unlock with Touch ID
          </button>
        )}
        {(holdOnly || !touchId) && (
          <button
            className="primary lock-hold"
            data-holding={holding}
            onPointerDown={(e) => (e.preventDefault(), startHold())}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !e.repeat && startHold()}
            onKeyUp={(e) => (e.key === 'Enter' || e.key === ' ') && cancelHold()}
          >
            <span className="lock-fill" aria-hidden="true" />
            <span className="lock-label">Hold to unlock</span>
          </button>
        )}
        {note && <p className="error" role="alert">{note}</p>}
      </div>
    </div>
  );
}
