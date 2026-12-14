import { useEffect, useRef, useState } from 'react';
import type { SignIn } from '@kairo/core';
import { api } from '../api';
import { sortKeys } from '../keys';

// The two shortest ways in: a sign-in that makes the key on the person's own account, with nothing to
// copy, or one box that takes any key and works out whose it is.
export function KeySetup({ onChange }: { onChange?: () => void }) {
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
      if (s?.state === 'done') onChange?.();
      else
        setError(
          s?.state === 'failed'
            ? (s.message ?? 'Sign-in failed. Try again.')
            : 'Sign-in timed out. Try again.',
        );
    }, 2000);
  };

  // Google sign-in needs a Google client built in or added in Settings; without one it is not offered.
  const [google, setGoogle] = useState(false);
  useEffect(() => void api.integrationStatus().then((s) => setGoogle(s.oneClick.google || s.google.configured), () => {}), []);
  const [pasted, setPasted] = useState('');
  async function save(e: { preventDefault: () => void }) {
    e.preventDefault();
    setError('');
    setNote('');
    const { found, unknown } = sortKeys(pasted);
    const names = Object.keys(found) as (keyof typeof found)[];
    if (!names.length) return setError('That does not look like a key Kairo knows. Paste it in its own box in Settings.');
    try {
      for (const provider of names) await api.setKey(provider, found[provider]!);
      setPasted('');
      setNote(`Saved: ${names.join(', ')}.${unknown ? ` ${unknown} piece(s) were not recognised.` : ''}`);
      onChange?.();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div className="key-setup">
      {google && (
        <button type="button" className="primary login-btn" onClick={start('google')} disabled={!!busy}>
          {busy === 'google' ? 'Signing in with Google…' : 'Sign in with Google'}
        </button>
      )}
      <button type="button" className={`login-btn${google ? '' : ' primary'}`} onClick={start('openrouter')} disabled={!!busy}>
        {busy === 'openrouter' ? 'Signing in with OpenRouter…' : 'Sign in with OpenRouter'}
      </button>
      <form onSubmit={save} className="key-paste">
        <input type="password" autoComplete="off" aria-label="Paste any API key" placeholder="Or paste any key" value={pasted} onChange={(e) => setPasted(e.target.value)} />
        <button type="submit" disabled={!pasted.trim()}>
          Save
        </button>
      </form>
      <p className="muted small" role="status" aria-live="polite">
        {note}
      </p>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
