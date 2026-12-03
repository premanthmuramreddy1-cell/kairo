import { useEffect, useState } from 'react';
import { APP_NAME, type Provider } from '@kairo/core/config';
import type { KeyStatus } from '@kairo/core';
import { api } from './api';

const LABELS: Record<Provider, string> = { gemini: 'Gemini', groq: 'Groq', openrouter: 'OpenRouter' };

export function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <div className="app">
      <header className="topbar">
        <span className="logo">{APP_NAME}</span>
        <button onClick={() => setSettingsOpen((o) => !o)} aria-expanded={settingsOpen}>
          Settings
        </button>
      </header>
      <main className="center">
        {settingsOpen ? <Settings /> : <p className="greeting">Hey, what should we do?</p>}
      </main>
    </div>
  );
}

// API keys: saved encrypted by the shell; the UI only ever sees whether each key is set.
function Settings() {
  const [status, setStatus] = useState<KeyStatus[]>([]);
  const [drafts, setDrafts] = useState<Partial<Record<Provider, string>>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    api.listKeys().then(setStatus, (e) => setError(e.message));
  }, []);

  async function save(provider: Provider) {
    setError('');
    try {
      setStatus(await api.setKey(provider, drafts[provider] ?? ''));
      setDrafts((d) => ({ ...d, [provider]: '' }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="card" aria-labelledby="settings-title">
      <h1 id="settings-title">API keys</h1>
      <p className="muted">Stored encrypted on this device. Leave empty and save to remove a key.</p>
      {status.map(({ provider, set }) => (
        <form
          key={provider}
          className="key-row"
          onSubmit={(e) => {
            e.preventDefault();
            save(provider);
          }}
        >
          <span className={`dot ${set ? 'on' : ''}`} role="img" aria-label={set ? 'Key saved' : 'No key'} />
          <label htmlFor={`key-${provider}`}>{LABELS[provider]}</label>
          <input
            id={`key-${provider}`}
            type="password"
            autoComplete="off"
            placeholder={set ? 'Saved — paste to replace' : 'Paste key'}
            value={drafts[provider] ?? ''}
            onChange={(e) => setDrafts((d) => ({ ...d, [provider]: e.target.value }))}
          />
          <button type="submit">Save</button>
        </form>
      ))}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
