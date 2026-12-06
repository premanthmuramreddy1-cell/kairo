import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Throws a message the model can act on when its arguments are wrong.
export function need(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
export const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export const textList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter(isText).map((s) => s.trim()) : [];

// File/folder name safe on Mac and Windows.
export const safeName = (title: string, fallback = 'Kairo file') =>
  title.replace(/[^\p{L}\p{M}\p{N}_\- ]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || fallback;

// Safe file name; never overwrites: "Notes.pdf" -> "Notes (2).pdf".
export function saveNew(
  outDir: string,
  title: string,
  ext: string,
  data: Buffer | Uint8Array,
  versions?: { before(full: string): void },
) {
  mkdirSync(outDir, { recursive: true });
  const base = safeName(title);
  let path = join(outDir, `${base}.${ext}`);
  for (let n = 2; exists(path); n++) path = join(outDir, `${base} (${n}).${ext}`);
  versions?.before(path);
  writeFileSync(path, data, { flag: 'wx' });
  return { path, name: path.slice(outDir.length + 1), size: statSync(path).size };
}
const exists = (p: string) => {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
};
