import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import type { Page } from 'playwright-core';
import type { FieldChip } from '../events.js';
import { fillField, readForm, type FormField, type FormRead } from '../forms/page.js';
import {
  matchProfileKey,
  PROFILE_FIELDS,
  type Profile,
  type ProfileKey,
} from '../forms/profile.js';
import { checkSite, formKind } from '../forms/site.js';
import { matchTemplate, remember, signatureOf, templateKey } from '../forms/templates.js';
import { userFile } from './code.js';
import { untrusted, type FormsHost, type Tool, type ToolContext } from './types.js';
import { isText, need, saveNew } from './util.js';

const DEMO: Record<string, string> = {
  demo: '/',
  'demo:google': '/google',
  'demo:microsoft': '/microsoft',
};
const DEMO_KIND: Partial<Record<string, 'google' | 'microsoft'>> = {
  'demo:google': 'google',
  'demo:microsoft': 'microsoft',
};
const PROFILE_KEYS = new Set<string>(PROFILE_FIELDS.map(([k]) => k));
const IDS = 'Use the ids from the latest form reading.';

const host = (ctx: ToolContext): FormsHost => {
  need(ctx.forms, 'Form filling is not available here.');
  return ctx.forms;
};
const current = (h: FormsHost): FormRead => {
  need(h.state.read, 'Open a form first with browser_open.');
  return h.state.read;
};

async function shot(ctx: ToolContext, page: Page) {
  const buf = await page.screenshot({ type: 'jpeg', quality: 55 }).catch(() => undefined);
  if (buf)
    ctx.emit({ type: 'screenshot', image: `data:image/jpeg;base64,${buf.toString('base64')}` });
}

// Answers are keyed by page (url + title) + question text + ordinal among same-question fields on
// that page, so a revisit (Back, then Next) finds the same key. Other fields on the page never
// change a key: a question revealed by an answer keeps every earlier answer. The page title stands
// in for a section heading, which the reader does not expose.
const ERROR_TAIL = /[*.!]\s+(please|this field|is required|enter a valid|invalid)\b.*$/i;
const TRAIL = /(\s*\*+|\s*\((required|optional)\)|\s+required)$/i;
const normLabel = (s: string) => {
  let t = (
    s
      .split('\n')
      .map((x) => x.trim())
      .find(Boolean) ?? ''
  ).replace(/\s+/g, ' ');
  for (let prev = ''; prev !== t;) {
    prev = t;
    t = t.replace(ERROR_TAIL, '').replace(TRAIL, '').trim();
  }
  return t;
};
function fieldKeys(read: FormRead): Map<string, string> {
  const page = createHash('sha1')
    .update(JSON.stringify([read.url, read.title]))
    .digest('hex')
    .slice(0, 12);
  const seen = new Map<string, number>();
  return new Map(
    read.fields.map((f) => {
      const label = normLabel(f.label);
      const n = seen.get(label) ?? 0;
      seen.set(label, n + 1);
      return [f.id, `${page}|${label}|${n}`];
    }),
  );
}

// Green = sure (profile or the user said so), amber = Kairo's guess, red = required and still missing.
function chips(h: FormsHost, read: FormRead, profile: Profile): FieldChip[] {
  const keys = fieldKeys(read);
  return read.fields.map((f) => {
    const done = h.state.filled.get(keys.get(f.id)!);
    if (done)
      return {
        id: f.id,
        label: f.label,
        status: done.source === 'guess' ? 'amber' : 'green',
        value: done.value,
        basis: done.basis,
      };
    const key = matchProfileKey(f);
    if (f.value) return { id: f.id, label: f.label, status: 'green' };
    // Grey until typed (then green); red only when nothing can fill a required field.
    return {
      id: f.id,
      label: f.label,
      status: f.required && !(key && profile[key]) ? 'red' : 'todo',
    };
  });
}

// Matches the saved template for this page. A field renamed since the last fill is still found (by its name or a similar label):
// the change is reported and saved, and the note goes on the submit card if that field is filled.
async function healTemplate(h: FormsHost, ctx: ToolContext, read: FormRead) {
  const uses = new Map<string, string>();
  const notes: string[] = [];
  h.state.healed = new Map();
  if (!h.templates) return { notes, uses };
  const key = templateKey(read.url);
  const old = await h.templates.get(key);
  const { pairs } = matchTemplate(read.fields, old);
  for (const p of pairs) {
    uses.set(p.field.id, p.entry.use);
    if (!p.healedFrom) continue;
    notes.push(`Kairo adapted to a changed field: "${p.healedFrom}" is now "${p.field.label}".`);
    h.state.healed.set(
      p.field.id,
      `matched a changed field ("${p.healedFrom}" is now "${p.field.label}")`,
    );
    ctx.emit({
      type: 'heal',
      title: read.title,
      url: read.url,
      from: p.healedFrom,
      to: p.field.label,
    });
  }
  if (notes.length)
    await h.templates.save(
      key,
      old.map((e) => {
        const p = pairs.find((x) => x.entry === e);
        return p?.healedFrom ? { ...e, sig: signatureOf(p.field) } : e;
      }),
    );
  return { notes, uses };
}

// Reads the page, updates the live panel, and describes the form for the model.
async function describe(ctx: ToolContext, page: Page) {
  const h = host(ctx);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  const read = await readForm(page);
  const profile = await h.profile();
  h.state.read = read;
  const { notes, uses } = await healTemplate(h, ctx, read);
  ctx.emit({
    type: 'form',
    title: read.title,
    url: read.url,
    fields: chips(h, read, profile),
    page: h.state.pages,
  });
  await shot(ctx, page);

  // Saved details, payment fields and codes never reach the model, even when the page shows them back.
  const secret = (f: FormField) => Boolean(f.sensitive || read.flags.payment);
  const hidden = [...Object.values(profile), ...read.fields.filter(secret).map((f) => f.value)]
    .filter((v): v is string => typeof v === 'string' && v.trim().length >= 3)
    .sort((a, b) => b.length - a.length);
  const redact = (t: string) => hidden.reduce((out, v) => out.split(v).join('[hidden]'), t);
  const keys = fieldKeys(read);
  const lines = read.fields.map((f) => {
    const key = matchProfileKey(f);
    const saved = uses.get(f.id);
    const src = key
      ? ` → profile:${key} (${profile[key] ? 'saved' : 'not saved'})`
      : saved
        ? ` → last time: ${saved}`
        : '';
    const opts = f.options?.length ? ` options: ${f.options.join(' / ')}` : '';
    const now = h.state.filled.has(keys.get(f.id)!)
      ? ' (filled)'
      : f.value
        ? secret(f) || hidden.includes(f.value)
          ? ' (already has a value, hidden)'
          : ` current: "${redact(f.value)}"`
        : ' NOT FILLED YET';
    const s = f.sensitive ? ` [${f.sensitive}: the user types this themselves]` : '';
    return `- ${f.id} [${f.kind}${f.required ? ', required' : ''}] "${f.label}"${opts}${src}${now}${s}`;
  });
  const buttons = read.buttons.map(
    (b) =>
      `- ${b.id} "${b.text}" ${b.kind === 'submit' ? '(final submit: only via browser_submit)' : '(browser_click)'}`,
  );
  const warn: string[] = [];
  if (read.flags.payment)
    warn.push(
      'PAYMENT PAGE: do not fill or click anything here. Call browser_wait_for_user to hand over and tell the user exactly where to pay. Kairo never pays.',
    );
  const needsUser = (['captcha', 'otp', 'login'] as const).filter((k) => read.flags[k]);
  if (needsUser.length)
    warn.push(`This page needs the user (${needsUser.join(', ')}): call browser_wait_for_user.`);
  if (read.flags.quiz)
    warn.push(
      'This looks like a graded quiz or test. Fill only personal details (name, roll number, email) and tell the user you will not answer the graded questions.',
    );
  return [
    `Page ${h.state.pages}`,
    ...warn,
    // The title and heal notes quote text written by the site, so they sit inside the untrusted boundary too.
    untrusted(
      read.url,
      `Title: ${read.title}\n${notes.map((n) => n + '\n').join('')}Fields:\n${lines.join('\n') || '(none)'}\nButtons:\n${buttons.join('\n') || '(none)'}\nPage text:\n${redact(read.text)}`,
    ),
  ].join('\n');
}

// After a click: did the page move on? If the site refused (e.g. empty required fields), say which ones.
async function advance(ctx: ToolContext, page: Page, before: FormRead) {
  const h = host(ctx);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(400);
  const invalid = (await page
    .evaluate(
      `[...document.querySelectorAll('input:invalid,select:invalid,textarea:invalid')].map((e) => e.getAttribute('data-kairo-id'))`,
    )
    .catch(() => [])) as (string | null)[];
  const now = await readForm(page).catch(() => undefined);
  const same =
    now &&
    now.url === before.url &&
    now.title === before.title &&
    now.fields.map((f) => f.label).join('|') === before.fields.map((f) => f.label).join('|');
  if (same) {
    const ids = new Set(invalid.map((i) => i?.split(':')[0]));
    const missing = before.fields.filter((f) => ids.has(f.id)).map((f) => `${f.id} "${f.label}"`);
    return {
      content: `The page did not move on.${missing.length ? ` The site says these still need an answer: ${missing.join(', ')}.` : ''} Fill them, then click again. Do not guess other addresses.\n${await describe(ctx, page)}`,
    };
  }
  h.state.pages++;
  return { content: await describe(ctx, page) };
}

export const browserOpenTool: Tool = {
  name: 'browser_open',
  description:
    'Open a web form in the visible browser and read it. Checks the site is safe first. Use "demo" for the bundled test college portal ("demo:google" / "demo:microsoft" for the sample Google / Microsoft forms).',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  label: (a) => `Opening ${a.url}`,
  async run(a, ctx) {
    const h = host(ctx);
    need(isText(a.url), 'Give the address of the form.');
    const demo = DEMO[a.url.trim()];
    const url = demo !== undefined ? await h.portalUrl(demo) : a.url.trim();
    const site = checkSite(url);
    if (site.risk === 'high') {
      const ok = await h.waitForUser({
        kind: 'risk',
        title: 'This site looks risky',
        detail: site.reasons.join(' '),
      });
      if (ok !== 'approved')
        return { content: `The user chose not to open ${url}. Reasons: ${site.reasons.join(' ')}` };
    }
    const page = await h.page();
    // Asking to open the same form again mid-way resumes it instead of wiping the answers.
    if (h.state.read && h.state.pages > 1 && h.state.startUrl === url)
      return {
        content: `This form is already open and filled up to page ${h.state.pages}; continuing there.\n${await describe(ctx, page)}`,
      };
    for (let attempt = 0; ; attempt++) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        break;
      } catch (e) {
        if (attempt === 2)
          throw new Error(
            `The site did not load after 3 tries: ${(e as Error).message.split('\n')[0]}`,
          );
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); // slow site: back off and retry
      }
    }
    h.state.filled.clear();
    h.state.submitted = false;
    h.state.pages = 1;
    h.state.startUrl = url;
    const kind = DEMO_KIND[a.url.trim()] ?? formKind(url);
    const note =
      kind === 'web'
        ? ''
        : `This is a ${kind === 'google' ? 'Google' : 'Microsoft'} Form: read again after every Next, answers can change which section comes next.\n`;
    return {
      content:
        (site.risk === 'warn' ? `Tell the user: ${site.reasons.join(' ')}\n` : '') +
        note +
        (await describe(ctx, page)),
    };
  },
};

export const browserReadFormTool: Tool = {
  name: 'browser_read_form',
  description:
    'Read the form on the current page again: every field, its label, options and whether the profile has a value for it.',
  parameters: { type: 'object', properties: {} },
  label: () => 'Reading the form',
  async run(_a, ctx) {
    return { content: await describe(ctx, await host(ctx).page()) };
  },
};

interface Fill {
  id: string;
  value?: string;
  from?: string;
  source?: AnswerSource;
  basis?: string;
  files?: string[];
}
type AnswerSource = 'user' | 'computed' | 'checked' | 'guess';
const SOURCES: AnswerSource[] = ['user', 'computed', 'checked', 'guess'];
const BASIS_MAX = 160;

export const browserFillTool: Tool = {
  name: 'browser_fill',
  description: `Fill fields on the current page. Saved details: {"id","from":"profile:<key>"} (the value comes from the user's profile). Answers the user gave you: {"id","value","source":"user"}. Worked out with the calculate tool: {"id","value","source":"computed","basis":"Calculated: 100 × 100 = 10,000"}. Confirmed from research or the web: {"id","value","source":"checked","basis":"<source>"}. "basis" is required for computed and checked. Your own best guess: "source":"guess" (shown amber for the user to check). Never invent personal details. ${IDS}`,
  parameters: {
    type: 'object',
    properties: {
      fills: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            value: { type: 'string' },
            from: { type: 'string', description: 'profile:<key>, e.g. profile:email' },
            source: { type: 'string', enum: SOURCES },
            basis: {
              type: 'string',
              description: 'computed/checked: how it was worked out or confirmed, max 160 chars',
            },
            files: {
              type: 'array',
              items: { type: 'string' },
              description: 'File fields: paths in the home folder',
            },
          },
          required: ['id'],
        },
      },
    },
    required: ['fills'],
  },
  label: (a) => `Filling ${Array.isArray(a.fills) ? a.fills.length : 0} fields`,
  async run(a, ctx) {
    const h = host(ctx);
    const read = current(h);
    need(
      !read.flags.payment,
      'This is a payment page. Kairo never fills payment details: hand over with browser_wait_for_user.',
    );
    need(Array.isArray(a.fills) && a.fills.length, 'Give at least one field to fill.');
    const page = await h.page();
    const profile = await h.profile();
    const done: string[] = [];
    const problems: string[] = [];
    const recorded: { field: FormField; use: string }[] = [];
    const keys = fieldKeys(read);
    for (const f of a.fills as Fill[]) {
      const field = read.fields.find((x) => x.id === f?.id);
      if (!field) {
        problems.push(`${f?.id}: no such field. ${IDS}`);
        continue;
      }
      if (field.sensitive) {
        problems.push(
          `"${field.label}": ${field.sensitive} fields are for the user to type themselves.`,
        );
        continue;
      }
      try {
        const { value, source, basis } = resolveValue(f, field, profile);
        const files = f.files?.map((p) => userFile(p));
        await fillField(page, field, value, files);
        const shown = files ? files.map((p) => p.split('/').pop()).join(', ') : value;
        const heal = h.state.healed?.get(field.id);
        h.state.filled.set(keys.get(field.id)!, {
          label: field.label,
          value: shown,
          source,
          basis: [basis, heal].filter(Boolean).join('. ') || undefined,
        });
        recorded.push({
          field,
          use: f.from ? `profile:${f.from.replace(/^profile:/, '')}` : source,
        });
        done.push(`"${field.label}"${source === 'profile' ? ' (from profile)' : ''}`);
      } catch (e) {
        problems.push(`"${field.label}": ${(e as Error).message.split('\n')[0]}`);
      }
    }
    if (h.templates && recorded.length) {
      const key = templateKey(read.url);
      await h.templates.save(key, remember(await h.templates.get(key), recorded));
    }
    ctx.emit({
      type: 'form',
      title: read.title,
      url: read.url,
      fields: chips(h, read, profile),
      page: h.state.pages,
    });
    await shot(ctx, page);
    return {
      content: [
        `Filled ${done.length}: ${done.join(', ') || 'none'}.`,
        problems.length ? `Problems:\n- ${problems.join('\n- ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  },
};

function resolveValue(
  f: Fill,
  field: FormField,
  profile: Profile,
): { value: string; source: 'profile' | AnswerSource; basis?: string } {
  if (f.from) {
    const key = f.from.replace(/^profile:/, '');
    need(PROFILE_KEYS.has(key), `Unknown profile field "${key}".`);
    const v = profile[key as ProfileKey];
    need(v, `The profile has no ${key} yet: ask the user for it.`);
    return { value: v, source: 'profile' };
  }
  need(
    typeof f.value === 'string' && (f.value.trim() || field.kind === 'file'),
    'Give a value, or "from":"profile:<key>".',
  );
  const source = f.source ?? 'user';
  need(SOURCES.includes(source), `"source" must be one of ${SOURCES.join(', ')}.`);
  // Maths and facts must say how they were worked out, so the user can check them.
  const basis = f.basis?.trim().slice(0, BASIS_MAX) || undefined;
  need(
    basis || (source !== 'computed' && source !== 'checked'),
    `Say how you got it in "basis" (e.g. "Calculated: 100 × 100 = 10,000" or the source you confirmed), or fill it as a guess.`,
  );
  return { value: f.value!.trim(), source, basis };
}

export const browserClickTool: Tool = {
  name: 'browser_click',
  description: `Click a Next, Back or other non-final button, then read the new page. Final submit buttons are refused here: use browser_submit. ${IDS}`,
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  label: () => 'Going to the next page',
  async run(a, ctx) {
    const h = host(ctx);
    const read = current(h);
    const b = read.buttons.find((x) => x.id === a.id);
    need(b, `No button ${a.id}. ${IDS}`);
    need(
      !read.flags.payment,
      'This is a payment page. Kairo never pays: hand over with browser_wait_for_user.',
    );
    need(
      b.kind !== 'submit',
      `"${b.text}" sends the form. Use browser_submit so the user can approve it first.`,
    );
    const page = await h.page();
    await page.locator(`[data-kairo-id="${b.id}"]`).first().click();
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(300);
    return advance(ctx, page, read);
  },
};

// Words a site shows only after it accepted a form.
const CONFIRMATION = /thank you|submitted|response recorded|application id/i;

export const browserSubmitTool: Tool = {
  name: 'browser_submit',
  description: `Final submit. Shows the user every filled field and a screenshot; they approve with hold-to-confirm. Fill every page first: one approval at the very end. ${IDS}`,
  parameters: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The submit button id' } },
    required: ['id'],
  },
  label: () => 'Waiting for your approval to submit',
  async run(a, ctx) {
    const h = host(ctx);
    const read = current(h);
    const b = read.buttons.find((x) => x.id === a.id);
    need(b, `No button ${a.id}. ${IDS}`);
    need(
      !read.flags.payment,
      'This is a payment page. Kairo never pays: hand over with browser_wait_for_user.',
    );
    const page = await h.page();
    await shot(ctx, page);
    const fields = [...h.state.filled.values()].map((f) => ({
      label: f.label,
      value: f.source === 'guess' ? `${f.value} (Kairo's guess)` : f.value,
      basis: f.basis,
    }));
    const answer = await h.waitForUser({
      kind: 'submit',
      title: `Submit "${read.title}"?`,
      detail: `Kairo will press "${b.text}". Check every answer; nothing is sent until you hold to confirm.`,
      fields,
    });
    if (answer !== 'approved')
      return {
        content:
          'The user did not approve, so nothing was submitted. Ask what they want to change.',
      };
    const before = page.url();
    const textBefore = await page
      .locator('body')
      .innerText()
      .catch(() => '');
    await page.locator(`[data-kairo-id="${b.id}"]`).first().click();
    await page.waitForURL((u) => u.href !== before, { timeout: 3000 }).catch(() => {}); // a page that stays put times out
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(500);
    const textAfter = await page
      .locator('body')
      .innerText()
      .catch(() => '');
    // Accepted when confirmation words appear that were not there before, or the page moved to a
    // non-error address. A redirect to an error page (e.g. /apply?error=1) is a rejection, not a submission.
    const movedOn = page.url() !== before && !/error|invalid|fail|retry|#err/i.test(page.url());
    const accepted = movedOn || (CONFIRMATION.test(textAfter) && !CONFIRMATION.test(textBefore));
    h.state.submitted = accepted;
    const r = await advance(ctx, page, read);
    const note = accepted
      ? ''
      : 'The site did not show a confirmation, so nothing is recorded as submitted.\n';
    return { content: `Pressed "${b.text}" with the user's approval.\n${note}${r.content}` };
  },
};

export const browserWaitTool: Tool = {
  name: 'browser_wait_for_user',
  description:
    'Hand the browser to the user for a CAPTCHA, OTP, login or payment, with a clear instruction of what to do there. Waits until they click Done, then reads the page again.',
  parameters: {
    type: 'object',
    properties: { instruction: { type: 'string' } },
    required: ['instruction'],
  },
  label: () => 'Waiting for you in the browser',
  async run(a, ctx) {
    const h = host(ctx);
    need(isText(a.instruction), 'Say what the user should do.');
    const answer = await h.waitForUser({
      kind: 'handoff',
      title: 'Your turn in the browser',
      detail: a.instruction,
    });
    if (answer !== 'approved')
      return { content: 'The user cancelled the hand-off. Stop and ask what they want to do.' };
    return { content: `The user is done.\n${await describe(ctx, await h.page())}` };
  },
};

export const browserSaveProofTool: Tool = {
  name: 'browser_save_proof',
  description:
    'After a form is submitted, save a PDF of the confirmation page as proof and log the application in the tracker.',
  parameters: {
    type: 'object',
    properties: { title: { type: 'string', description: 'e.g. "Sunrise College application"' } },
    required: ['title'],
  },
  label: (a) => `Saving proof for ${a.title}`,
  async run(a, ctx) {
    const h = host(ctx);
    need(isText(a.title), 'Give the application a short title.');
    need(
      h.state.submitted,
      'Nothing was submitted and confirmed in this form. Submit it with browser_submit and the user approval first, then save proof.',
    );
    const page = await h.page();
    const png = await page.screenshot({ type: 'png', fullPage: true });
    const pdf = await PDFDocument.create();
    const img = await pdf.embedPng(png);
    const w = 595.28;
    const height = img.height * (w / img.width);
    pdf.addPage([w, height]).drawImage(img, { x: 0, y: 0, width: w, height });
    const saved = saveNew(ctx.outDir, `${a.title} - proof`, 'pdf', await pdf.save(), ctx.versions);
    await h.logApplication({ title: a.title, url: page.url(), proof: saved.path });
    h.state.read = undefined; // this form is finished
    h.state.pages = 0;
    h.state.submitted = false; // one proof per accepted submission
    return {
      content: `Saved the confirmation as ${saved.name} and logged "${a.title}" in the application tracker.`,
      file: {
        name: saved.name,
        path: saved.path,
        kind: 'pdf',
        size: saved.size,
        summary: 'Proof of submission',
      },
    };
  },
};

export const FORM_TOOLS = [
  browserOpenTool,
  browserReadFormTool,
  browserFillTool,
  browserClickTool,
  browserSubmitTool,
  browserWaitTool,
  browserSaveProofTool,
];
