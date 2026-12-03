import type { Page } from 'playwright-core';

export interface FormField {
  id: string;
  kind:
    | 'text'
    | 'email'
    | 'tel'
    | 'number'
    | 'date'
    | 'time'
    | 'textarea'
    | 'select'
    | 'radio'
    | 'checkbox'
    | 'checkboxes'
    | 'file'
    | 'password'
    | 'listbox';
  label: string;
  required: boolean;
  options?: string[];
  value: string;
  name?: string;
  sensitive?: 'payment' | 'otp' | 'password';
}
export interface FormButton {
  id: string;
  text: string;
  kind: 'nav' | 'submit' | 'other';
}
export interface FormRead {
  url: string;
  title: string;
  flags: { captcha: boolean; otp: boolean; login: boolean; payment: boolean; quiz: boolean };
  fields: FormField[];
  buttons: FormButton[];
  text: string; // visible headings and notices, untrusted
}

const NAV = /^\s*(next|continue|back|previous|prev|save( and)? (next|continue)|go back)\b/i;
const SUBMIT =
  /\b(submit|apply|send|register|confirm|pay|finish|complete|book|place order|delete|deactivate|withdraw)\b/i;
// Buttons that send, pay or destroy need the user's hold-to-confirm; Next/Back do not.
// Final-action words win over a Next/Continue prefix ("Continue and submit" sends the form).
export const classifyButton = (text: string, type: string): FormButton['kind'] =>
  SUBMIT.test(text) ? 'submit' : NAV.test(text) ? 'nav' : type === 'submit' ? 'submit' : 'other';

// Runs inside the page (core has no DOM types, so it is plain JS). Tags every visible control
// with data-kairo-id and returns what a person would read. Hidden text never reaches the model.
const READER = String.raw`(() => {
  const vis = (el) => {
    if (!el || !el.getClientRects().length) return false;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0 || n.getAttribute('aria-hidden') === 'true') return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const clean = (t) => (t || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const byIds = (ids) => clean((ids || '').split(/\s+/).map((i) => document.getElementById(i)?.innerText || '').join(' '));
  const container = (el) => el.closest('[role=listitem],fieldset,.question,[data-automation-id=questionItem],[role=radiogroup],[role=group]');
  const question = (el) => {
    const c = container(el);
    if (!c) return '';
    const h = c.querySelector('legend,[role=heading],[data-automation-id=questionTitle],.question-title,h2,h3,label');
    return clean(h ? h.innerText : '');
  };
  const labelOf = (el) => {
    if (el.getAttribute('aria-labelledby')) { const t = byIds(el.getAttribute('aria-labelledby')); if (t) return t; }
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'));
    if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return clean(l.innerText); }
    const wrap = el.closest('label'); if (wrap) return clean(wrap.innerText);
    return question(el) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('name')) || clean(el.previousElementSibling?.innerText);
  };
  const optLabel = (el) => clean(el.getAttribute('aria-label') || el.closest('label')?.innerText || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.innerText) || el.getAttribute('data-value') || el.innerText || el.value);
  const isReq = (el, label) => el.required || el.getAttribute('aria-required') === 'true' || /\*\s*$/.test(label) || !!container(el)?.querySelector('[aria-label="Required question"],.required');
  // Ids restart at k0 on every reading: drop the old tags so hidden steps can't shadow current fields.
  for (const old of document.querySelectorAll('[data-kairo-id]')) old.removeAttribute('data-kairo-id');
  let n = 0;
  const tag = (el, id) => { el.setAttribute('data-kairo-id', id); return id; };
  const fields = [], buttons = [], groups = new Map();
  const sens = (el, label) => {
    const ac = el.getAttribute('autocomplete') || '';
    if (/^cc-/.test(ac) || /card ?number|cvv|cvc|expiry|upi id|net ?banking/i.test(label + ' ' + (el.name || ''))) return 'payment';
    if (ac === 'one-time-code' || /\b(otp|one[- ]time|verification code)\b/i.test(label)) return 'otp';
    if (el.type === 'password') return 'password';
    return undefined;
  };
  for (const el of document.querySelectorAll('input,select,textarea')) {
    const type = (el.getAttribute('type') || el.tagName).toLowerCase();
    if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type) || !vis(el)) continue;
    if (type === 'radio' || (type === 'checkbox' && el.name && document.querySelectorAll('input[type=checkbox][name="' + CSS.escape(el.name) + '"]').length > 1)) {
      const key = type + ':' + el.name;
      let g = groups.get(key);
      if (!g) {
        g = { id: 'k' + n++, kind: type === 'radio' ? 'radio' : 'checkboxes', label: question(el) || clean(el.name), required: false, options: [], value: '', name: el.name };
        groups.set(key, g); fields.push(g);
      }
      tag(el, g.id + ':' + g.options.length);
      g.options.push(optLabel(el));
      g.required = g.required || el.required;
      if (el.checked) g.value = g.value ? g.value + ', ' + optLabel(el) : optLabel(el);
      continue;
    }
    const label = labelOf(el);
    const kind = el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : ['email', 'tel', 'number', 'date', 'time', 'checkbox', 'file', 'password'].includes(type) ? type : 'text';
    const f = { id: tag(el, 'k' + n++), kind, label, required: isReq(el, label), value: type === 'checkbox' ? (el.checked ? 'checked' : '') : type === 'file' || type === 'password' ? '' : clean(el.value), name: el.name || undefined };
    if (kind === 'select') f.options = [...el.options].filter((o) => o.value !== '').map((o) => clean(o.text));
    const s = sens(el, label); if (s) f.sensitive = s;
    fields.push(f);
  }
  // Google / Microsoft Forms widgets: ARIA roles instead of native inputs.
  for (const grp of document.querySelectorAll('[role=radiogroup],[role=listbox]')) {
    if (!vis(grp) || grp.querySelector('input')) continue;
    const isList = grp.getAttribute('role') === 'listbox';
    const opts = [...grp.querySelectorAll(isList ? '[role=option]' : '[role=radio]')].filter((o) => !(isList && /^(choose|select)\b/i.test(optLabel(o))));
    if (!opts.length) continue;
    const label = byIds(grp.getAttribute('aria-labelledby')) || clean(grp.getAttribute('aria-label')) || question(grp);
    const f = { id: tag(grp, 'k' + n++), kind: isList ? 'listbox' : 'radio', label, required: isReq(grp, label), options: [], value: '' };
    opts.forEach((o, i) => { tag(o, f.id + ':' + i); const t = optLabel(o); f.options.push(t); if (o.getAttribute('aria-checked') === 'true' || o.getAttribute('aria-selected') === 'true') f.value = t; });
    fields.push(f);
  }
  for (const el of document.querySelectorAll('[role=checkbox]')) {
    if (!vis(el) || el.tagName === 'INPUT') continue;
    const label = optLabel(el) || question(el);
    fields.push({ id: tag(el, 'k' + n++), kind: 'checkbox', label, required: false, value: el.getAttribute('aria-checked') === 'true' ? 'checked' : '' });
  }
  for (const el of document.querySelectorAll('button,input[type=submit],input[type=button],[role=button]')) {
    if (!vis(el) || el.closest('[role=radiogroup],[role=listbox]')) continue;
    const text = clean(el.innerText || el.value || el.getAttribute('aria-label'));
    if (!text) continue;
    buttons.push({ id: tag(el, 'k' + n++), text, type: (el.getAttribute('type') || (el.tagName === 'BUTTON' && el.form ? 'submit' : '')).toLowerCase() });
  }
  const notes = [...document.querySelectorAll('h1,h2,h3,p,[role=heading],.notice,[role=alert]')].filter(vis).map((e) => clean(e.innerText)).filter(Boolean);
  const all = document.body.innerText;
  const labels = fields.map((f) => f.label).join(' ');
  return {
    url: location.href,
    title: document.title,
    flags: {
      captcha: !!document.querySelector('iframe[src*=recaptcha],iframe[src*=hcaptcha],iframe[src*=turnstile],.g-recaptcha,.h-captcha') || /captcha|not a robot/i.test(labels),
      otp: fields.some((f) => f.sensitive === 'otp'),
      login: fields.some((f) => f.sensitive === 'password'),
      payment: fields.some((f) => f.sensitive === 'payment') || /\b(pay now|payment gateway|card number)\b/i.test(all),
      quiz: /\b\d+\s+points?\b|\btotal points\b|\bquiz\b|time remaining/i.test(all),
    },
    fields,
    buttons,
    text: [...new Set(notes)].join('\n').slice(0, 1500),
  };
})()`;

export async function readForm(page: Page): Promise<FormRead> {
  const raw = (await page.evaluate(READER)) as Omit<FormRead, 'buttons'> & {
    buttons: { id: string; text: string; type: string }[];
  };
  return {
    ...raw,
    buttons: raw.buttons.map((b) => ({
      id: b.id,
      text: b.text,
      kind: classifyButton(b.text, b.type),
    })),
  };
}

const ACCENT = '#7c5cff';
const GREEN = '#22c55e';
// Ghost Hands: the field glows while Kairo types, then settles green.
export const glow = (page: Page, id: string, color: 'typing' | 'done') =>
  page
    .locator(`[data-kairo-id="${id}"], [data-kairo-id="${id}:0"]`) // groups are tagged per option
    .first()
    .evaluate(
      (el, c) => {
        const s = (el as unknown as { style: Record<string, string> }).style;
        s.outline = `3px solid ${c}`;
        s.outlineOffset = '2px';
        s.transition = 'outline-color 250ms ease-out';
      },
      color === 'typing' ? ACCENT : GREEN,
      { timeout: 1000 },
    )
    .catch(() => {});

const pick = (options: string[], want: string) => {
  const w = want.trim().toLowerCase();
  const i = options.findIndex((o) => o.toLowerCase() === w);
  return i >= 0
    ? i
    : options.findIndex(
        (o) => o.toLowerCase().includes(w) || (w.length > 2 && w.includes(o.toLowerCase())),
      );
};
const truthy = (v: string) => /^(yes|true|checked|on|1|agree|i agree)$/i.test(v.trim());

// Fills one field like a person would: types with small random pauses, picks options by visible label.
export async function fillField(page: Page, f: FormField, value: string, files?: string[]) {
  const el = page.locator(`[data-kairo-id="${f.id}"]`).first();
  await glow(page, f.id, 'typing');
  switch (f.kind) {
    case 'select':
      await el.selectOption({ label: f.options![pickOrThrow(f, value)] });
      break;
    case 'radio':
    case 'listbox': {
      const i = pickOrThrow(f, value);
      if (f.kind === 'listbox') await el.click();
      const opt = page.locator(`[data-kairo-id="${f.id}:${i}"]`).first();
      await opt.click();
      // Record the answer only if the page really took it.
      const took = await opt
        .evaluate((o) => (o as unknown as { checked?: boolean }).checked === true || ['aria-checked', 'aria-selected'].some((a) => (o as unknown as { getAttribute(n: string): string | null }).getAttribute(a) === 'true'))
        .catch(() => false);
      if (!took) throw new Error(`The page did not take "${f.options![i]}". Read the form again and retry.`);
      break;
    }
    case 'checkboxes': {
      const want = value.split(/\s*,\s*/).filter(Boolean);
      for (const [i, o] of f.options!.entries()) {
        const box = page.locator(`[data-kairo-id="${f.id}:${i}"]`).first();
        await box.setChecked(want.some((w) => pick([o], w) === 0));
      }
      break;
    }
    case 'checkbox':
      if ((await el.getAttribute('role')) === 'checkbox') {
        if (((await el.getAttribute('aria-checked')) === 'true') !== truthy(value))
          await el.click();
      } else await el.setChecked(truthy(value));
      break;
    case 'file':
      if (!files?.length)
        throw new Error(`"${f.label}" needs a file: give the path of one in your home folder.`);
      await el.setInputFiles(files);
      break;
    case 'date':
    case 'time':
      await el.fill(value);
      break;
    default:
      await el.fill('');
      await el.pressSequentially(value, { delay: 12 + Math.floor(Math.random() * 25) });
  }
  await glow(page, f.id, 'done');
}

function pickOrThrow(f: FormField, value: string) {
  const i = pick(f.options ?? [], value);
  if (i < 0)
    throw new Error(
      `"${value}" is not one of the choices for "${f.label}": ${(f.options ?? []).join(' / ')}.`,
    );
  return i;
}
