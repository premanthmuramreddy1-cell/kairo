import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { inWorkspace } from './tools/code.js';
import type { ToolContext } from './tools/types.js';

// Undo Everything: every file Kairo writes in a chat keeps its earlier versions, so any change can be rolled back.
export interface VersionInfo {
  id: string;
  at: number;
  bytes: number;
  created: boolean; // true = the file did not exist before this write; restoring it deletes the file
  seq?: number; // save order within the chat; breaks ties when two saves share a millisecond
  skipped?: boolean; // true = the file was too big to copy, so no copy was kept and this version cannot be restored
  file?: string; // set by list(): the workspace-relative file this version belongs to (a folder lists all its files)
}

export const MAX_VERSIONS_PER_FILE = 20;
export const MAX_VERSION_BYTES = 50 * 1024 * 1024;

type Index = Record<string, VersionInfo[]>; // workspace-relative path -> versions, oldest first

// Versions for one chat. Blobs and index live in `dir`; paths are relative to the chat's output folder `outDir`.
export function chatVersions(dir: string, outDir: string) {
  const root = resolve(outDir);
  const indexFile = join(dir, 'index.json');
  const readIndex = (): Index =>
    existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : {};
  const writeIndex = (index: Index) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(indexFile, JSON.stringify(index), { mode: 0o600 });
  };
  const blob = (id: string) => join(dir, id);
  const keyOf = (full: string) => relative(root, resolve(full));
  const keyOfPath = (path: string) => keyOf(inWorkspace({ outDir: root } as ToolContext, path));
  // The files at or under `key` (a file, or a folder of files).
  const under = (index: Index, key: string) => {
    const prefix = key === '' ? '' : key + sep;
    return Object.entries(index)
      .filter(([k]) => k === key || k.startsWith(prefix))
      .flatMap(([k, list]) => list.map((v): [string, VersionInfo] => [k, v]));
  };

  // Keeps each file to MAX_VERSIONS_PER_FILE, then drops the oldest versions chat-wide until under MAX_VERSION_BYTES.
  const evict = (index: Index) => {
    const drop = (key: string, i: number) => {
      rmSync(blob(index[key][i].id), { force: true });
      index[key].splice(i, 1);
    };
    for (const key of Object.keys(index))
      while (index[key].length > MAX_VERSIONS_PER_FILE) drop(key, 0);
    const total = () =>
      Object.values(index)
        .flat()
        .reduce((n, v) => n + (v.skipped ? 0 : v.bytes), 0);
    while (total() > MAX_VERSION_BYTES) {
      const oldest = Object.entries(index)
        .flatMap(([key, list]) => list.map((v, i) => ({ key, i, at: v.at, seq: v.seq ?? 0 })))
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!oldest) break;
      drop(oldest.key, oldest.i);
    }
    for (const key of Object.keys(index)) if (!index[key].length) delete index[key];
  };

  // Call before Kairo writes `full`: keeps the current bytes, or marks the file as new.
  // A file over MAX_VERSION_BYTES is recorded as skipped, so Undo says so instead of silently finding nothing.
  const before = (full: string) => {
    const index = readIndex();
    const key = keyOf(full);
    const created = !existsSync(full);
    const id = randomUUID();
    const bytes = created ? 0 : statSync(full).size;
    const skipped = bytes > MAX_VERSION_BYTES;
    if (!created && !skipped) {
      mkdirSync(dir, { recursive: true }); // the first overwrite in a chat creates the folder
      copyFileSync(full, blob(id));
      chmodSync(blob(id), 0o600);
    }
    const seq =
      Object.values(index)
        .flat()
        .reduce((n, v) => Math.max(n, v.seq ?? 0), 0) + 1;
    (index[key] ??= []).push({
      id,
      at: Date.now(),
      bytes,
      created,
      seq,
      ...(skipped ? { skipped } : {}),
    });
    evict(index);
    writeIndex(index);
  };

  // Versions of a file, or of every file in a folder, newest first.
  const list = (path: string): VersionInfo[] =>
    under(readIndex(), keyOfPath(path))
      .sort((a, b) => b[1].at - a[1].at || (b[1].seq ?? 0) - (a[1].seq ?? 0))
      .map(([file, v]) => ({ ...v, file }));

  // Restores one version. The current file is saved first, so the restore can itself be undone.
  const restore = (path: string, versionId: string) => {
    const found = under(readIndex(), keyOfPath(path)).find(([, v]) => v.id === versionId);
    if (!found)
      throw new Error(
        'That version is gone (it was older than the last 20 saves or the space limit).',
      );
    const [key, target] = found;
    if (target.skipped)
      throw new Error(
        'That version was not kept because the file was over 50 MB when it changed, so it cannot be restored.',
      );
    const full = resolve(root, key);
    const bytes = target.created ? undefined : readFileSync(blob(target.id));
    if (existsSync(full)) before(full);
    if (bytes === undefined) rmSync(full, { force: true });
    else {
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, bytes);
    }
  };

  return { before, list, restore };
}
