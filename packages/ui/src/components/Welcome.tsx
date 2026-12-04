// First-run card on Home: what Kairo does, how to get a free key, optional profile. Dismissed once, remembered.
export function Welcome({
  onSettings,
  onDismiss,
}: {
  onSettings: (focusKey?: string) => void;
  onDismiss: () => void;
}) {
  return (
    <section className="welcome" aria-labelledby="welcome-title">
      <div className="welcome-head">
        <h2 id="welcome-title">Welcome to Kairo</h2>
        <button className="ghost" onClick={onDismiss}>
          Got it
        </button>
      </div>

      <ol className="welcome-steps">
        <li>
          <strong>What Kairo does</strong>
          <ul>
            <li>Chat: ask anything, and get a clear answer.</li>
            <li>Files: read, make and organize documents and slides.</li>
            <li>Forms: fill online forms, and you approve before submit.</li>
            <li>Code: build small apps and see them run in a preview.</li>
          </ul>
        </li>
        <li>
          <strong>Add a free key</strong>
          <p className="muted small">
            Takes about 30 seconds. Copy a key from one of these pages, then paste it in Settings
            yourself.
          </p>
          <div className="welcome-keys">
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              Gemini key ↗
            </a>
            <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
              Groq key ↗
            </a>
            <button onClick={() => onSettings('gemini')}>Paste Gemini key</button>
            <button onClick={() => onSettings('groq')}>Paste Groq key</button>
          </div>
        </li>
        <li>
          <strong>Set up your profile (optional)</strong>
          <p className="muted small">Your name and school help Kairo write for you.</p>
          <button onClick={() => onSettings()}>Set up profile</button>
        </li>
      </ol>
    </section>
  );
}
