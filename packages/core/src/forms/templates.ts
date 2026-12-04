import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from '../keystore.js';
import type { FormField } from './page.js';

// Per-site form templates: what Kairo typed into each field last time, so a renamed field can be found again.
export interface Signature {
  label: string;
  name?: string;
  aria?: string;
  placeholder?: string;
  kind: string;
}
export interface TemplateEntry {
  sig: Signature;
  use: string; // 'profile:<key>' or the answer source: user | computed | checked | guess
}
export type Template = TemplateEntry[];
export interface Heal {
  id: string; // field id on the current page
  from: string;
  to: string;
  use: string;
}

const FUZZY_MIN = 0.6;
// Generic name attributes say nothing about the question ("name" on "Father's name" is not the applicant's name).
const GENERIC_NAMES = new Set([
  'name',
  'phone',
  'mobile',
  'email',
  'tel',
  'text',
  'input',
  'field',
  'answer',
  'value',
  'number',
  'date',
  'address',
]);
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const tokens = (s: string) => new Set(norm(s).split(' ').filter(Boolean));
// Share of words two labels have in common (0..1): "Mobile number" vs "Mobile phone number" = 2/3.
export function similarity(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  if (!A.size || !B.size) return 0;
  const common = [...A].filter((t) => B.has(t)).length;
  return common / (A.size + B.size - common);
}

// Origin + path, so the same form is found on a later visit but query strings do not split it.
export const templateKey = (url: string): string => {
  const u = new URL(url);
  return u.origin + u.pathname;
};

export function createTemplateStore(file: string, cipher: Cipher) {
  const all = async (): Promise<Record<string, Template>> =>
    existsSync(file) ? JSON.parse(await cipher.decrypt(readFileSync(file))) : {};
  return {
    async get(key: string): Promise<Template> {
      return (await all())[key] ?? [];
    },
    async save(key: string, template: Template): Promise<void> {
      const m = await all();
      m[key] = template;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, await cipher.encrypt(JSON.stringify(m)), { mode: 0o600 });
    },
    // Erases every template; works even when the file is unreadable.
    async clear(): Promise<void> {
      rmSync(file, { force: true });
    },
  };
}

export const signatureOf = (
  f: Pick<FormField, 'label' | 'name' | 'aria' | 'placeholder' | 'kind'>,
): Signature => ({
  label: f.label,
  name: f.name || undefined,
  aria: f.aria || undefined,
  placeholder: f.placeholder || undefined,
  kind: f.kind,
});

// How well a saved entry matches a field (0 = no match). Strongest signal wins.
function scoreOf(f: FormField, e: TemplateEntry): number {
  if (f.kind !== e.sig.kind) return 0;
  const label = norm(f.label);
  if (label && label === norm(e.sig.label)) return 3; // an empty label matches nothing
  if (e.sig.aria && f.aria === e.sig.aria) return 2.5;
  if (e.sig.placeholder && f.placeholder === e.sig.placeholder) return 2.2;
  if (e.sig.name && f.name === e.sig.name && !GENERIC_NAMES.has(e.sig.name.toLowerCase())) return 2;
  const s = similarity(f.label, e.sig.label);
  return s >= FUZZY_MIN ? 1 + s / 2 : 0;
}

// Each saved entry and each field is used at most once.
export function matchTemplate(
  fields: FormField[],
  template: Template,
): { pairs: { field: FormField; entry: TemplateEntry; healedFrom?: string }[] } {
  const cands: { score: number; fi: number; ei: number }[] = [];
  template.forEach((e, ei) =>
    fields.forEach((f, fi) => {
      const score = scoreOf(f, e);
      if (score) cands.push({ score, fi, ei });
    }),
  );
  cands.sort((a, b) => b.score - a.score);
  const usedF = new Set<number>();
  const usedE = new Set<number>();
  const pairs: { field: FormField; entry: TemplateEntry; healedFrom?: string }[] = [];
  for (const c of cands) {
    if (usedF.has(c.fi) || usedE.has(c.ei)) continue;
    usedF.add(c.fi);
    usedE.add(c.ei);
    const field = fields[c.fi];
    const entry = template[c.ei];
    const changed = norm(field.label) !== norm(entry.sig.label);
    pairs.push({ field, entry, healedFrom: changed ? entry.sig.label : undefined });
  }
  return { pairs };
}

// Saved template after a successful fill: the filled fields replace their older entries.
export function remember(old: Template, filled: { field: FormField; use: string }[]): Template {
  const sigs = filled.map((x) => signatureOf(x.field));
  const kept = old.filter(
    (e) =>
      !sigs.some(
        (s) => norm(s.label) && norm(s.label) === norm(e.sig.label) && s.kind === e.sig.kind,
      ),
  );
  return [...kept, ...filled.map((x) => ({ sig: signatureOf(x.field), use: x.use }))];
}
