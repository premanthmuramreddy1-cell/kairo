import { useState } from 'react';
import type { FileCard as File } from '@kairo/core';
import { api } from '../api';

const BADGE: Record<File['kind'], string> = { pptx: 'PPT', docx: 'DOC', pdf: 'PDF', xlsx: 'XLS' };
const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

// Rich card for a file Kairo made: open, show in folder (desktop), export.
export function FileCard({ file, index = 0 }: { file: File; index?: number }) {
  const [error, setError] = useState('');
  const act = (fn: (p: string) => Promise<void>) => () => fn(file.path).then(() => setError(''), (e) => setError(e.message));
  return (
    <div className="file-card" style={{ animationDelay: `${index * 60}ms` }}>
      <span className={`badge badge-${file.kind}`}>{BADGE[file.kind]}</span>
      <div className="file-meta">
        <strong>{file.name}</strong>
        <span className="muted">
          {file.summary} · {size(file.size)}
        </span>
        {error && <span className="error" role="alert">{error}</span>}
      </div>
      <div className="file-actions">
        <button onClick={act(api.openFile)}>{api.platform === 'web' ? 'Download' : 'Open'}</button>
        {api.platform === 'desktop' && <button onClick={act(api.showInFolder)}>Show in folder</button>}
        {api.platform === 'desktop' && <button onClick={act(api.exportFile)}>Export</button>}
      </div>
    </div>
  );
}
