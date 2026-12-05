import { useEffect, useRef, useState } from 'react';
import type { SignIn } from '@kairo/core';
import { api } from '../api';

// First-launch sign-in while no key is saved. Signing in creates the key on the user's own account,
// so there is nothing to copy or paste. "Paste a key myself" skips it for this session.
export function LoginScreen({ onDone, onSkip }: { onDone: () => void; onSkip: () => void }) {
  const [busy, setBusy] = useState<SignIn['provider']>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const poll = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearInterval(poll.current), []);

  const start = (provider: SignIn['provider']) => async () => {
    window.clearInterval(poll.current);
    setError('');
    setBusy(provider);
    try {
      const { url } =
        provider === 'google' ? await api.googleSignIn() : await api.openrouterSignIn();
      window.open(url, '_blank', 'noopener');
      setNote('Finish signing in in your browser, then come back here.');
    } catch (e) {
      setBusy(undefined);
      return setError((e as Error).message);
    }
    const until = Date.now() + 5 * 60_000;
    poll.current = window.setInterval(async () => {
      const s = (await api.integrationStatus().catch(() => undefined))?.signIn;
      if (s?.provider === provider && s.state === 'working')
        setNote(
          `Signed in${s.message ? ` as ${s.message}` : ''}. Creating your Gemini key, this can take a few minutes…`,
        );
      // The deadline covers the browser step only; key creation reports its own end (done or failed).
      const over = Date.now() > until && s?.state !== 'working';
      if (!over && (s?.provider !== provider || (s.state !== 'done' && s.state !== 'failed')))
        return;
      window.clearInterval(poll.current);
      setBusy(undefined);
      setNote('');
      if (s?.state === 'done') onDone();
      else
        setError(
          s?.state === 'failed'
            ? (s.message ?? 'Sign-in failed. Try again.')
            : 'Sign-in timed out. Try again.',
        );
    }, 2000);
  };

  return (
    <main className="lock-screen">
      <div className="lock-card login-card">
        <h1>Sign in to Kairo</h1>
        <p className="muted">
          Sign in and Kairo gets its own free AI key on your account. Nothing to copy, and it stays
          on this device.
        </p>
        <button className="primary login-btn" onClick={start('google')} disabled={!!busy}>
          {busy === 'google' ? 'Signing in with Google…' : 'Sign in with Google'}
        </button>
        <button className="login-btn" onClick={start('openrouter')} disabled={!!busy}>
          {busy === 'openrouter' ? 'Signing in with OpenRouter…' : 'Sign in with OpenRouter'}
        </button>
        <p className="muted small" role="status" aria-live="polite">
          {note}
        </p>
        {error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}
        <button className="ghost" onClick={onSkip}>
          Paste a key myself
        </button>
      </div>
    </main>
  );
}
