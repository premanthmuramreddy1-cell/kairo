import { useState } from 'react';
import type { FileCard as File, VersionInfo } from '@kairo/core';
import { api } from '../api';
import { DiffView } from './DiffView';

const BADGE: Record<File['kind'], string> = {
  pptx: 'PPT',
  docx: 'DOC',
  pdf: 'PDF',
  xlsx: 'XLS',
  svg: 'SVG',
  html: 'STUDY',
  project: 'CODE',
  edit: 'DIFF',
  image: 'IMG',
};
const size = (b: number) =>
  b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`;
// Drawn glyphs per kind (24px grid, stroke only, no emoji).
const GLYPH: Record<File['kind'], string> = {
  pptx: 'M4 5h16v11H4z M9 20h6 M12 16v4',
  docx: 'M7 3h7l4 4v14H7z M10 11h5 M10 14h5 M10 17h3',
  pdf: 'M7 3h7l4 4v14H7z M10 11h5 M10 14h3',
  xlsx: 'M4 4h16v16H4z M4 9h16 M4 14h16 M10 4v16',
  svg: 'M4 20V4 M4 20h16 M8 16v-5 M12 16V8 M16 16v-3',
  html: 'M4 5h7v14H4z M13 5h7v14h-7z M6.5 9h2 M6.5 12h2 M15.5 9h2 M15.5 12h2',
  project: 'M9 8l-4 4 4 4 M15 8l4 4-4 4',
  edit: 'M12 7v10 M7 12h10',
  image: 'M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M15.5 9.5h.01',
};

// Rich card for something Kairo made: a file, a code project (with live preview) or a change awaiting approval.
export function FileCard({
  file,
  index = 0,
  onPreview,
  onChanged,
  threadId,
}: {
  file: File;
  index?: number;
  onPreview?: (f: File) => void;
  onChanged?: () => void;
  threadId?: string;
}) {
  const [error, setError] = useState('');
  const [status, setStatus] = useState(file.status);
  const [versions, setVersions] = useState<VersionInfo[] | null>(null); // null = list closed
  // Undo works on files Kairo wrote; on a project card it covers every file in the folder.
  const canUndo = Boolean(threadId) && file.kind !== 'edit';
  const undo = () =>
    api
      .listVersions(threadId!, file.path)
      .then((vs) => (vs[0] ? api.restoreVersion(threadId!, file.path, vs[0].id) : Promise.reject(new Error('Nothing to undo for this file.'))))
      .then(
        () => (setError(''), setVersions(null), onChanged?.()),
        (e) => setError(e.message),
      );
  const showVersions = () =>
    versions
      ? setVersions(null)
      : api.listVersions(threadId!, file.path).then(setVersions, (e) => setError(e.message));
  const restore = (v: VersionInfo) =>
    api.restoreVersion(threadId!, file.path, v.id).then(
      () => (setError(''), setVersions(null), onChanged?.()),
      (e) => setError(e.message),
    );
  const act = (fn: (p: string) => Promise<void>) => () =>
    fn(file.path).then(
      () => setError(''),
      (e) => setError(e.message),
    );
  const decide = (fn: (id: string) => Promise<void>, next: 'applied' | 'discarded') => () =>
    fn(file.editId!).then(
      () => (setStatus(next), setError(''), onChanged?.()),
      (e) => (setError(e.message), onChanged?.()),
    );
  const desktop = api.platform === 'desktop';
  const canPreview = Boolean(onPreview) && (Boolean(file.preview) || file.kind === 'pdf');

  return (
    <div
      className={`file-card ${file.kind === 'edit' ? 'edit-card' : ''}`}
      style={{ animationDelay: `${index * 60}ms` }}
    >
      <span className={`badge badge-${file.kind}`} aria-hidden>
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={GLYPH[file.kind]} />
        </svg>
        <span className="badge-label">{BADGE[file.kind]}</span>
      </span>
      <div className="file-meta">
        <strong>{file.name}</strong>
        <span className="muted">
          {file.kind === 'edit' ? statusText(status) : file.summary}
          {file.size ? ` · ${size(file.size)}` : ''}
        </span>
        {file.kind === 'edit' && <span className="muted path">{file.path}</span>}
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </div>
      {file.svg && (
        <img
          className="chart-preview"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.svg)}`}
          alt={file.name}
        />
      )}
      {file.image?.startsWith('data:image/') && (
        <img className="chart-preview image-preview" src={file.image} alt={`Picture: ${file.name}`} />
      )}
      <div className="file-actions">
        {file.kind === 'edit' ? (
          status === 'pending' && (
            <>
              <button className="primary" onClick={decide(api.applyEdit, 'applied')}>
                Approve
              </button>
              <button onClick={decide(api.discardEdit, 'discarded')}>Discard</button>
            </>
          )
        ) : (
          <>
            {canPreview && (
              <button className="primary" onClick={() => onPreview!(file)}>
                Preview
              </button>
            )}
            <button
              className={canPreview ? undefined : 'primary'}
              onClick={act(api.openFile)}
            >
              {!desktop
                ? file.kind === 'project'
                  ? 'Download .zip'
                  : 'Download'
                : file.kind === 'project'
                  ? 'Open folder'
                  : 'Open'}
            </button>
            {desktop && file.kind !== 'project' && (
              <button onClick={act(api.showInFolder)}>Show in folder</button>
            )}
            {desktop && (
              <button onClick={act(api.exportFile)}>
                {file.kind === 'project' ? 'Export .zip' : 'Export'}
              </button>
            )}
            {canUndo && <button onClick={undo}>Undo</button>}
            {canUndo && <button onClick={showVersions} aria-expanded={Boolean(versions)}>Versions</button>}
          </>
        )}
        {versions && (
          <ul className="version-list" aria-label="Earlier versions of this file">
            {versions.length === 0 && <li className="muted">No earlier versions yet.</li>}
            {versions.map((v) => (
              <li key={v.id}>
                <span className="muted">
                  {file.kind === 'project' && v.file ? `${v.file} · ` : ''}
                  {new Date(v.at).toLocaleString()} ·{' '}
                  {v.skipped ? 'over 50 MB, no copy kept' : v.created ? 'file did not exist yet' : size(v.bytes)}
                </span>
                <button
                  onClick={() => restore(v)}
                  disabled={v.skipped}
                  aria-label={`Restore version from ${new Date(v.at).toLocaleString()}`}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {file.kind === 'edit' && file.diff && <DiffView diff={file.diff} />}
    </div>
  );
}

const statusText = (s: File['status']) =>
  s === 'pending'
    ? 'Waiting for your approval: nothing is written yet'
    : s === 'applied'
      ? 'Applied'
      : s === 'discarded'
        ? 'Discarded'
        : 'Changed';
