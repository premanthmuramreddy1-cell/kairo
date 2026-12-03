import { readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { inWorkspace } from './code.js';
import type { Tool, ToolContext } from './types.js';
import { isText, need, textList } from './util.js';

const google = (ctx: ToolContext) => {
  need(ctx.integrations, 'Google is not available here.');
  return ctx.integrations;
};
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const MAX_ATTACH = 20 * 1024 * 1024; // Gmail's limit is 25 MB after encoding
const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.zip': 'application/zip',
};
const mimeOf = (p: string) => MIME[extname(p).toLowerCase()] ?? 'application/octet-stream';
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim(); // no header injection
const encWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s.replace(/"/g, "'") : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
const wrap76 = (b64: string) => b64.replace(/.{1,76}/g, '$&\r\n');

// A Kairo-made file in this chat's workspace (never other files on the computer).
function workspaceFile(ctx: ToolContext, path: unknown) {
  const full = inWorkspace(ctx, path);
  let st;
  try {
    st = statSync(full);
  } catch {
    throw new Error(`There is no file "${String(path)}" in this chat's workspace.`);
  }
  need(st.isFile(), `"${String(path)}" is a folder. Pick one file.`);
  return { full, size: st.size };
}

export function buildMime(m: { to: string[]; cc: string[]; subject: string; body: string; files: { name: string; type: string; data: Buffer }[] }) {
  const head = [`To: ${m.to.join(', ')}`, ...(m.cc.length ? [`Cc: ${m.cc.join(', ')}`] : []), `Subject: ${encWord(oneLine(m.subject))}`, 'MIME-Version: 1.0'];
  const text = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(Buffer.from(m.body).toString('base64'))];
  if (!m.files.length) return [...head, ...text].join('\r\n');
  const b = `kairo-${Date.now().toString(36)}`;
  const parts = m.files.map((f) =>
    [`--${b}`, `Content-Type: ${f.type}; name="${encWord(f.name)}"`, `Content-Disposition: attachment; filename="${encWord(f.name)}"`, 'Content-Transfer-Encoding: base64', '', wrap76(f.data.toString('base64'))].join('\r\n'),
  );
  return [...head, `Content-Type: multipart/mixed; boundary="${b}"`, '', `--${b}`, ...text, ...parts, `--${b}--`, ''].join('\r\n');
}

export const emailDraftTool: Tool = {
  name: 'email_draft',
  description:
    "Save an email as a DRAFT in the user's Gmail (it is never sent; the user reviews and sends it themselves). Only when the user asks for an email. Attachments must be files Kairo made in this chat.",
  parameters: {
    type: 'object',
    properties: {
      to: { type: 'array', items: { type: 'string' } },
      cc: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' },
      body: { type: 'string', description: 'Plain text' },
      attachments: { type: 'array', items: { type: 'string' }, description: 'Workspace paths, e.g. "DBMS notes.pdf"' },
    },
    required: ['to', 'subject', 'body'],
  },
  label: (a) => `Drafting an email: ${a.subject}`,
  async run(a, ctx) {
    const to = textList(a.to);
    const cc = textList(a.cc);
    need(to.length > 0, 'Who is the email to? Give at least one address.');
    const bad = [...to, ...cc].find((e) => !EMAIL.test(e));
    need(!bad, `"${bad}" is not an email address.`);
    need(to.length + cc.length <= 20, 'Keep it to 20 people or fewer.');
    need(isText(a.subject) && typeof a.body === 'string', 'Give the email a subject and a body.');
    const files = textList(a.attachments).map((p) => workspaceFile(ctx, p));
    need(files.reduce((n, f) => n + f.size, 0) <= MAX_ATTACH, 'Attachments are over 20 MB together. Upload big files to Drive instead and share the link.');
    const raw = buildMime({
      to,
      cc,
      subject: a.subject,
      body: a.body,
      files: files.map((f) => ({ name: basename(f.full), type: mimeOf(f.full), data: readFileSync(f.full) })),
    });
    const res = await google(ctx).googleFetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: { raw: Buffer.from(raw).toString('base64url') } }),
    });
    const { id } = (await res.json()) as { id: string };
    return {
      content: `Saved a Gmail draft (id ${id}) to ${to.join(', ')}${files.length ? ` with ${files.length} attachment(s)` : ''}. It was NOT sent: the user opens Gmail Drafts (https://mail.google.com/mail/#drafts) to review and send it.`,
    };
  },
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// "2026-12-05T14:00" (local) → "2026-12-05T14:00:00", read in the user's own time zone.
const localTime = (s: string) => {
  need(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s), `"${s}" is not a date and time. Use a form like 2026-12-05T14:00.`);
  return s.length === 16 ? `${s}:00` : s;
};
const pad = (n: number) => String(n).padStart(2, '0');
const localString = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;

export const calendarAddTool: Tool = {
  name: 'calendar_add',
  description:
    "Add an event to the user's Google Calendar (exams, classes, meetings, deadlines). start/end are local date-times like 2026-12-05T14:00, or dates like 2026-12-05 for all-day events. Default length 1 hour.",
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      location: { type: 'string' },
      description: { type: 'string' },
    },
    required: ['title', 'start'],
  },
  label: (a) => `Adding to your calendar: ${a.title}`,
  async run(a, ctx) {
    need(isText(a.title) && isText(a.start), 'Give the event a title and a start time.');
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const s0 = a.start.trim();
    const e0 = isText(a.end) ? a.end.trim() : '';
    let start: Record<string, string>, end: Record<string, string>;
    if (DAY.test(s0)) {
      const next = new Date(`${s0}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1); // all-day end date is exclusive
      start = { date: s0 };
      end = { date: DAY.test(e0) ? e0 : next.toISOString().slice(0, 10) };
    } else {
      const s = localTime(s0);
      const e = e0 ? localTime(e0) : localString(new Date(new Date(s).getTime() + 3600_000));
      need(new Date(e) > new Date(s), 'The event has to end after it starts.');
      start = { dateTime: s, timeZone };
      end = { dateTime: e, timeZone };
    }
    const res = await google(ctx).googleFetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ summary: oneLine(a.title), start, end, location: isText(a.location) ? a.location : undefined, description: isText(a.description) ? a.description : undefined }),
    });
    const ev = (await res.json()) as { htmlLink: string };
    return { content: `Added "${oneLine(a.title)}" to Google Calendar (${start.date ?? start.dateTime}, ${timeZone}). Link: ${ev.htmlLink}` };
  },
};

export const driveUploadTool: Tool = {
  name: 'drive_upload',
  description: "Upload a file Kairo made in this chat to the user's Google Drive (private to them). Returns the Drive link. Only when the user asks.",
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'Workspace path, e.g. "DBMS notes.pdf"' } },
    required: ['path'],
  },
  label: (a) => `Uploading ${a.path} to Drive`,
  async run(a, ctx) {
    const f = workspaceFile(ctx, a.path);
    need(f.size <= 100 * 1024 * 1024, 'That file is over 100 MB; Kairo uploads smaller files only.');
    const g = google(ctx);
    // Resumable upload: any size, two requests (metadata, then bytes).
    const start = await g.googleFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-upload-content-type': mimeOf(f.full) },
      body: JSON.stringify({ name: basename(f.full) }),
    });
    const session = start.headers.get('location');
    need(session, 'Google Drive did not start the upload. Try again.');
    const res = await g.googleFetch(session, { method: 'PUT', headers: { 'content-type': mimeOf(f.full) }, body: readFileSync(f.full) });
    const file = (await res.json()) as { name: string; webViewLink: string };
    return { content: `Uploaded "${file.name}" to Google Drive (private to the user). Link: ${file.webViewLink}` };
  },
};
