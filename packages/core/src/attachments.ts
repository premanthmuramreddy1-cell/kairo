import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import JSZip from 'jszip';
import { untrusted } from './tools/types.js';
import { safeName } from './tools/util.js';

export const MAX_ATTACH_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;
const MAX_TEXT_CHARS = 30_000;
// Dot-prefixed so the chat folder does not look like a project to the agent.
const INPUTS = '.inputs';
const STAGING = '.uploads';
const STAGED_TTL_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f-]{36}$/;
const TEXT_EXT = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'log',
  'yaml',
  'yml',
  'xml',
  'html',
  'htm',
  'css',
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'sh',
  'sql',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
  'rb',
  'swift',
  'kt',
]);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

export type AttachmentKind = 'text' | 'docx' | 'pdf' | 'image' | 'other';
export interface Attachment {
  name: string;
  size: number;
  kind: AttachmentKind;
}

export const kindOf = (name: string): AttachmentKind => {
  const ext = extname(name).slice(1).toLowerCase();
  if (TEXT_EXT.has(ext)) return 'text';
  if (ext === 'docx') return 'docx';
  if (ext === 'pdf') return 'pdf';
  return IMAGE_EXT.has(ext) ? 'image' : 'other';
};

// Keeps the extension, drops any folder part and odd characters.
const cleanName = (name: string) => {
  const b = basename(name.trim());
  const dot = b.lastIndexOf('.');
  const ext =
    dot > 0
      ? b
          .slice(dot + 1)
          .replace(/\W/g, '')
          .slice(0, 10)
      : '';
  const base = safeName(dot > 0 ? b.slice(0, dot) : b, 'file');
  return ext ? `${base}.${ext}` : base;
};

const uniquePath = (dir: string, name: string) => {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let path = join(dir, name);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${base} (${n})${ext}`);
  return path;
};

// Holds a dropped or pasted file until its message is sent. Returns the id the UI sends back.
export function stageFile(
  outRoot: string,
  name: string,
  data: Buffer,
): Attachment & { id: string } {
  const clean = cleanName(name);
  if (data.length > MAX_ATTACH_BYTES)
    throw new Error(`${clean} is over 20 MB. Attach a smaller file.`);
  const id = randomUUID();
  const dir = join(outRoot, STAGING, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, clean), data, { flag: 'wx' });
  return { id, name: clean, size: data.length, kind: kindOf(clean) };
}

// The staged copy for an id, without moving it. Throws if the id is unknown.
function findStaged(outRoot: string, id: string) {
  const gone = new Error('That file is no longer attached. Add it again.');
  if (!UUID.test(id)) throw gone;
  const dir = join(outRoot, STAGING, id);
  const [clean] = existsSync(dir) ? readdirSync(dir) : [];
  if (!clean) throw gone;
  return { dir, clean };
}

// Checks every id before any file moves, so one stale chip cannot strand the others.
export function checkStaged(outRoot: string, ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new Error('Each file can be attached only once.');
  for (const id of ids) findStaged(outRoot, id);
}

// Copies a staged file into the chat's input folder. Throws if the id is unknown.
// The staged copy stays until releaseStaged, so a failed send can be retried with the same chips.
export function takeStaged(
  outRoot: string,
  id: string,
  chatOut: string,
): Attachment & { path: string } {
  const { dir, clean } = findStaged(outRoot, id);
  const data = readFileSync(join(dir, clean));
  const inputs = join(chatOut, INPUTS);
  mkdirSync(inputs, { recursive: true });
  const path = uniquePath(inputs, clean);
  writeFileSync(path, data, { flag: 'wx' });
  return { name: basename(path), size: data.length, kind: kindOf(clean), path };
}

// Drops the staged copy once its message is saved.
export function releaseStaged(outRoot: string, id: string) {
  rmSync(join(outRoot, STAGING, id), { recursive: true, force: true });
}

// Drops staged copies left by drafts that were never sent. Run once at startup.
export function sweepStaging(outRoot: string, now = Date.now()) {
  const root = join(outRoot, STAGING);
  if (!existsSync(root)) return;
  for (const id of readdirSync(root)) {
    const dir = join(root, id);
    if (now - statSync(dir).mtimeMs > STAGED_TTL_MS) rmSync(dir, { recursive: true, force: true });
  }
}

// Only plain file names inside this chat's input folder; anything else is refused.
export function inputPath(chatOut: string, name: string) {
  const dir = resolve(join(chatOut, INPUTS));
  const path = resolve(dir, name);
  if (basename(name) !== name || !path.startsWith(dir + sep))
    throw new Error("That is not one of this chat's attachments.");
  if (!existsSync(path)) throw new Error(`No attachment named ${name} in this chat.`);
  return path;
}

// Plain text of a file, or null when Kairo cannot read that kind yet.
export async function readAttachmentText(
  path: string,
  kind: AttachmentKind,
): Promise<string | null> {
  if (kind === 'text') return readFileSync(path, 'utf8');
  if (kind !== 'docx') return null;
  const entry = (await JSZip.loadAsync(readFileSync(path))).file('word/document.xml');
  // A small .docx can hold a huge, highly compressed document.xml; check its declared size before inflating it.
  const size = (entry as unknown as { _data?: { uncompressedSize?: number } } | null)?._data
    ?.uncompressedSize;
  if (!entry || size === undefined || size > MAX_ATTACH_BYTES) return null;
  const xml = await entry.async('string');
  return xml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const NOTE: Record<AttachmentKind, string> = {
  text: 'Kairo could not read this file',
  docx: 'Kairo could not read this file',
  pdf: 'Kairo cannot read PDF text yet, so only its name and size are here',
  image: 'Kairo cannot show images to the model, so only the name and size are here',
  other: 'Kairo cannot read this file type, so only the name and size are here',
};

// What the model sees for one attachment: its text inside the untrusted wrapper, or a plain note.
export async function describeAttachment(path: string, a: Attachment): Promise<string> {
  const text = await readAttachmentText(path, a.kind).catch(() => null);
  // The name is user-chosen text, so the note goes inside the untrusted wrapper too.
  if (text === null) return untrusted(a.name, `${Math.ceil(a.size / 1024)} KB. ${NOTE[a.kind]}.`);
  const cut = text.length > MAX_TEXT_CHARS;
  return untrusted(
    a.name,
    cut ? `${text.slice(0, MAX_TEXT_CHARS)}\n[cut short after ${MAX_TEXT_CHARS} characters]` : text,
  );
}
