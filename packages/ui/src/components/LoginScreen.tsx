import { KeySetup } from './KeySetup';

// First-launch sign-in while no key is saved. "Skip for now" hides it for this session.
export function LoginScreen({ onDone, onSkip }: { onDone: () => void; onSkip: () => void }) {
  return (
    <main className="lock-screen">
      <div className="lock-card login-card">
        <h1>Sign in to Kairo</h1>
        <p className="muted">One sign-in gives Kairo a free AI key on your own account. Nothing to copy, and it stays on this device.</p>
        <KeySetup onChange={onDone} />
        <button className="ghost" onClick={onSkip}>
          Skip for now
        </button>
      </div>
    </main>
  );
}
