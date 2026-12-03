import { useEffect, useState } from 'react';
import type { FileCard } from '@kairo/core';
import { api } from '../api';

// Live preview of a web project. It runs on its own localhost origin, so its code can't reach Kairo's UI.
export function PreviewPane({ project, onClose }: { project: FileCard; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    setUrl('');
    setError('');
    api.previewUrl(project.preview!).then(setUrl, (e) => setError(e.message));
  }, [project.preview]);

  return (
    <aside
      className="preview"
      aria-label={`Live preview of ${project.name}`}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <header className="preview-head">
        <strong>{project.name}</strong>
        <span className="muted">Live preview</span>
        <button onClick={() => setReloads((n) => n + 1)} disabled={!url}>
          Reload
        </button>
        <button onClick={onClose} aria-label="Close preview">
          ✕
        </button>
      </header>
      {error ? (
        <p className="error preview-msg" role="alert">
          {error}
        </p>
      ) : url ? (
        <iframe
          key={reloads}
          title={`${project.name} preview`}
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
        />
      ) : (
        <p className="muted preview-msg">Starting preview…</p>
      )}
    </aside>
  );
}
