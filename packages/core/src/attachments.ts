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
import { basename, extname, join, posix, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import JSZip from 'jszip';
import { untrusted } from './tools/types.js';
import { safeName } from './tools/util.js';
import { imageMime } from './vision.js';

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
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'tex',
  'bib',
  'srt',
  'vtt',
  'rtf',
  'svg',
  'php',
  'cs',
  'dart',
  'lua',
  'r',
  'm',
  'scala',
  'vue',
  'svelte',
  'ipynb',
]);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif']);

export type AttachmentKind = 'text' | 'docx' | 'pdf' | 'xlsx' | 'pptx' | 'image' | 'other';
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
  if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
  if (ext === 'pptx') return 'pptx';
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
// "Delete everything": every staged upload goes, however new.
export function clearStaging(outRoot: string) {
  rmSync(join(outRoot, STAGING), { recursive: true, force: true });
}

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

// A zip (docx, xlsx, pptx) can hold far more once inflated, and its declared sizes can lie. Each entry is
// inflated here with a hard output cap first; past 20 MB an entry, or 100 MB in all, the file is refused.
async function openZip(data: Buffer) {
  const zip = await JSZip.loadAsync(data);
  let left = MAX_ATTACH_BYTES * 5;
  for (const f of Object.values(zip.files)) {
    if (f.dir) continue;
    const c = (f as unknown as { _data?: { compressedContent?: Uint8Array; compression?: { magic?: string } } })._data;
    if (!c?.compressedContent) return null;
    const raw = Buffer.from(c.compressedContent);
    try {
      const size =
        c.compression?.magic === '\x00\x00'
          ? raw.length
          : inflateRawSync(raw, { maxOutputLength: Math.min(MAX_ATTACH_BYTES, left) + 1 }).length;
      left -= size;
      if (size > MAX_ATTACH_BYTES || left < 0) return null;
    } catch {
      return null; // over the cap, or not deflate data
    }
  }
  return zip;
}

const xmlText = (xml: string) =>
  xml
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

// Text a file holds without an extension we know: no NUL bytes and valid UTF-8 in its first 64 KB.
const looksLikeText = (data: Buffer) => {
  const head = data.subarray(0, 65_536);
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head.length < data.length ? head.subarray(0, head.length - 4) : head);
    return true;
  } catch {
    return false;
  }
};

// UTF-16 files start with a byte order mark; everything else is read as UTF-8 (a UTF-8 mark is dropped).
const utf16 = (d: Buffer) => (d[0] === 0xff && d[1] === 0xfe ? 'utf-16le' : d[0] === 0xfe && d[1] === 0xff ? 'utf-16be' : null);
const decode = (d: Buffer) => new TextDecoder(utf16(d) ?? 'utf-8').decode(d);

const MAX_PDF_PAGES = 500;
const PDF_DEADLINE_MS = 20_000;

export type SeeImage = (data: Buffer, mime: string) => Promise<string>;

// Plain text of a file, or null when Kairo cannot read it.
export const readAttachmentText = (path: string, kind: AttachmentKind, see?: SeeImage) =>
  fileText(readFileSync(path), kind, path, see);

// The kind of a downloaded file, from its content type, else from the URL's extension.
export const kindOfType = (contentType: string, url: string): AttachmentKind => {
  const t = contentType.toLowerCase();
  if (t.includes('application/pdf')) return 'pdf';
  if (t.includes('spreadsheetml')) return 'xlsx';
  if (t.includes('presentationml')) return 'pptx';
  if (t.includes('wordprocessingml')) return 'docx';
  if (/^image\/(png|jpe?g|gif|webp)/.test(t)) return 'image';
  try {
    return kindOf(new URL(url).pathname);
  } catch {
    return 'other';
  }
};

// Plain text of a file's bytes; name gives the image type. Null when Kairo cannot read it.
export async function fileText(
  data: Buffer,
  kind: AttachmentKind,
  name: string,
  see?: SeeImage,
): Promise<string | null> {
  if (kind === 'text' || utf16(data)) return decode(data);
  if (kind === 'pdf') {
    const { getDocumentProxy } = await import('unpdf'); // loaded on first PDF only
    const pdf = await getDocumentProxy(new Uint8Array(data));
    // Page by page, stopping once there is more text than the model gets, at 500 pages or after 20 s.
    const pages: string[] = [];
    let chars = 0;
    let found = false;
    const until = Date.now() + PDF_DEADLINE_MS;
    const last = Math.min(pdf.numPages, MAX_PDF_PAGES);
    let i = 1;
    for (; i <= last && chars <= MAX_TEXT_CHARS && Date.now() < until; i++) {
      const { items } = await (await pdf.getPage(i)).getTextContent();
      const t = items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join('').trim();
      found ||= /\S/.test(t);
      pages.push(`--- Page ${i} of ${pdf.numPages} ---\n${t}`);
      chars += t.length;
    }
    // First, so the cut to the model's budget never drops it.
    if (i <= pdf.numPages) pages.unshift(`--- Pages ${i} to ${pdf.numPages} were not read ---`);
    return found ? pages.join('\n\n') : null;
  }
  if (kind === 'image') return see ? see(data, imageMime(name)) : null;
  if (kind === 'xlsx') {
    if (!(await openZip(data))) return null;
    const { default: ExcelJS } = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(data as never);
    const out: string[] = [];
    wb.eachSheet((sheet) => {
      out.push(`--- Sheet: ${sheet.name} ---`);
      sheet.eachRow((row) => {
        const cells = (row.values as unknown[]).slice(1).map((_, i) => {
          const c = row.getCell(i + 1);
          // A formula with an error result (#DIV/0!) has .text "[object Object]"; the error is in .result.
          const err = (c.result as { error?: string } | undefined)?.error;
          return typeof err === 'string' ? err : c.text;
        });
        out.push(cells.join('\t'));
      });
    });
    return out.join('\n');
  }
  if (kind === 'docx' || kind === 'pptx') {
    const zip = await openZip(data);
    if (!zip) return null;
    if (kind === 'docx') {
      const entry = zip.file('word/document.xml');
      if (!entry) return null;
      return xmlText((await entry.async('string')).replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, '\t'));
    }
    // Slide order is the deck's own list (ppt/presentation.xml), not the file numbers: a reordered deck
    // keeps slide2.xml first if it was moved there. Notes are found through each slide's relationships.
    const attrs = (tag: string) =>
      Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const rels = async (path: string) => {
      const f = zip.file(path);
      return f ? [...(await f.async('string')).matchAll(/<Relationship\b[^>]*>/g)].map((m) => attrs(m[0])) : [];
    };
    const at = (from: string, target: string) =>
      target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(posix.dirname(from), target));
    const target = new Map(
      (await rels('ppt/_rels/presentation.xml.rels')).map((r) => [r.Id, r.Target] as const),
    );
    const listed = [...((await zip.file('ppt/presentation.xml')?.async('string')) ?? '').matchAll(/<p:sldId\b[^>]*>/g)]
      .map((m) => target.get(attrs(m[0])['r:id']))
      .filter((t): t is string => !!t)
      .map((t) => at('ppt/presentation.xml', t));
    const slides = (
      listed.length
        ? [...new Set(listed)] // a slide listed twice is read once
        : zip
            .file(/^ppt\/slides\/slide\d+\.xml$/)
            .map((f) => f.name)
            .sort((x, y) => Number(x.match(/\d+/g)!.pop()) - Number(y.match(/\d+/g)!.pop()))
    ).flatMap((name) => zip.file(name) ?? []);
    const parts: string[] = [];
    for (const [i, f] of slides.entries()) {
      const link = (await rels(`${posix.dirname(f.name)}/_rels/${posix.basename(f.name)}.rels`)).find((r) =>
        r.Type?.endsWith('/notesSlide'),
      );
      const notes = link ? zip.file(at(f.name, link.Target)) : null;
      const body = xmlText((await f.async('string')).replace(/<\/a:p>/g, '\n')).trim();
      const said = notes ? xmlText((await notes.async('string')).replace(/<\/a:p>/g, '\n')).trim() : '';
      parts.push(`--- Slide ${i + 1} ---\n${body}${said ? `\nSpeaker notes: ${said}` : ''}`);
    }
    return parts.length ? parts.join('\n\n') : null;
  }
  return looksLikeText(data) ? decode(data) : null;
}

const NOTE: Record<AttachmentKind, string> = {
  text: 'Kairo could not read this file',
  docx: 'Kairo could not read this file',
  pdf: 'Kairo found no text in this PDF (it may be scanned pages; a photo of each page can be read instead)',
  xlsx: 'Kairo could not read this spreadsheet',
  pptx: 'Kairo could not read this presentation',
  image: 'Kairo could not read this image. Add a Gemini key in Settings so Kairo can read images',
  other: 'Kairo cannot read this file type, so only the name and size are here',
};

// What the model sees for one attachment: its text inside the untrusted wrapper, or a plain note.
export async function describeAttachment(path: string, a: Attachment, see?: SeeImage): Promise<string> {
  const text = await readAttachmentText(path, a.kind, see).catch(() => null);
  // The name is user-chosen text, so the note goes inside the untrusted wrapper too.
  if (text === null) return untrusted(a.name, `${Math.ceil(a.size / 1024)} KB. ${NOTE[a.kind]}.`);
  const cut = text.length > MAX_TEXT_CHARS;
  return untrusted(
    a.name,
    cut ? `${text.slice(0, MAX_TEXT_CHARS)}\n[cut short after ${MAX_TEXT_CHARS} characters]` : text,
  );
}
