import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
const UUID = /^[0-9a-f-]{36}$/;
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'xml', 'html', 'htm', 'css',
  'js', 'jsx', 'ts', 'tsx', 'py', 'sh', 'sql', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'rb', 'swift', 'kt',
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
  const ext = dot > 0 ? b.slice(dot + 1).replace(/\W/g, '').slice(0, 10) : '';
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
export function stageFile(outRoot: string, name: string, data: Buffer): Attachment & { id: string } {
  const clean = cleanName(name);
  if (data.length > MAX_ATTACH_BYTES) throw new Error(`${clean} is over 20 MB. Attach a smaller file.`);
  const id = randomUUID();
  const dir = join(outRoot, STAGING, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, clean), data, { flag: 'wx' });
  return { id, name: clean, size: data.length, kind: kindOf(clean) };
}

// Moves a staged file into the chat's input folder. Throws if the id is unknown.
export function takeStaged(outRoot: string, id: string, chatOut: string): Attachment & { path: string } {
  const gone = new Error('That file is no longer attached. Add it again.');
  if (!UUID.test(id)) throw gone;
  const dir = join(outRoot, STAGING, id);
  const [clean] = existsSync(dir) ? readdirSync(dir) : [];
  if (!clean) throw gone;
  const data = readFileSync(join(dir, clean));
  const inputs = join(chatOut, INPUTS);
  mkdirSync(inputs, { recursive: true });
  const path = uniquePath(inputs, clean);
  writeFileSync(path, data, { flag: 'wx' });
  rmSync(dir, { recursive: true, force: true });
  return { name: basename(path), size: data.length, kind: kindOf(clean), path };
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
export async function readAttachmentText(path: string, kind: AttachmentKind): Promise<string | null> {
  if (kind === 'text') return readFileSync(path, 'utf8');
  if (kind !== 'docx') return null;
  const xml = await JSZip.loadAsync(readFileSync(path)).then((z) => z.file('word/document.xml')?.async('string'));
  if (!xml) return null;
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
  if (text === null) return `(${a.name}, ${Math.ceil(a.size / 1024)} KB. ${NOTE[a.kind]}.)`;
  const cut = text.length > MAX_TEXT_CHARS;
  return untrusted(
    a.name,
    cut ? `${text.slice(0, MAX_TEXT_CHARS)}\n[cut short after ${MAX_TEXT_CHARS} characters]` : text,
  );
}
