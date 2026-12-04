import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from './keystore.js';

// Skill Forge: reusable how-to instructions (markdown) the user asked Kairo to remember, encrypted on this device.
export interface Skill {
  id: string;
  name: string;
  description: string; // one line: when to use it
  instructions: string; // markdown steps, with {blanks} for values that change
  createdAt: number;
  updatedAt: number;
}

const MAX_SKILLS = 100;
const MAX_CHARS = 8000;
// Never keep secrets in a skill: they would be replayed to models on every use.
export const SECRET =
  /\b(sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|nvapi-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[bp]-[A-Za-z0-9-]{10,})|\b(password|passcode|otp|pin|cvv)\s*[:=]\s*\S+/i;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export function createSkills(opts: { file: string; cipher: Cipher; now?: () => number }) {
  const now = opts.now ?? Date.now;
  let cache: Promise<Skill[]> | undefined;
  const load = () =>
    (cache ??= existsSync(opts.file)
      ? opts.cipher.decrypt(readFileSync(opts.file)).then((t) => JSON.parse(t) as Skill[])
      : Promise.resolve([]));
  let saving = Promise.resolve();
  const save = (d: Skill[]) =>
    (saving = saving.then(async () => {
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, await opts.cipher.encrypt(JSON.stringify(d)), { mode: 0o600 });
    }));
  const find = (d: Skill[], name: string) => d.find((s) => norm(s.name) === norm(name));

  return {
    async list() {
      return [...(await load())].sort((a, b) => a.name.localeCompare(b.name));
    },
    async get(name: string) {
      const s = find(await load(), name);
      if (!s) {
        const names = (await load()).map((x) => x.name);
        throw new Error(
          names.length
            ? `There is no skill called "${name}". Saved skills: ${names.join(', ')}.`
            : `There is no skill called "${name}". No skills are saved yet.`,
        );
      }
      return s;
    },
    // Same name = update that skill (the user refining it).
    async save(name: string, description: string, instructions: string) {
      name = name.trim().slice(0, 60);
      if (!name) throw new Error('Give the skill a short name.');
      if (!instructions.trim()) throw new Error('Write the steps the skill should follow.');
      if (instructions.length > MAX_CHARS)
        throw new Error(
          `Keep a skill under ${MAX_CHARS} characters; split it into smaller skills.`,
        );
      if (SECRET.test(`${description}\n${instructions}`))
        throw new Error(
          'That skill contains a password, code or key. Skills never keep secrets: use a {blank} instead.',
        );
      const d = await load();
      const old = find(d, name);
      if (!old && d.length >= MAX_SKILLS)
        throw new Error(`Kairo keeps at most ${MAX_SKILLS} skills. Remove some in Settings first.`);
      const s: Skill = {
        id: old?.id ?? randomUUID(),
        name,
        description: description.trim().slice(0, 200),
        instructions: instructions.trim(),
        createdAt: old?.createdAt ?? now(),
        updatedAt: now(),
      };
      const next = old ? d.map((x) => (x === old ? s : x)) : [...d, s];
      cache = Promise.resolve(next);
      await save(next);
      return { skill: s, updated: !!old };
    },
    async remove(id: unknown) {
      const d = await load();
      const next = d.filter((s) => s.id !== id);
      if (next.length === d.length) throw new Error('That skill is already gone.');
      cache = Promise.resolve(next);
      await save(next);
    },
    async clear() {
      cache = Promise.resolve([]);
      await save([]);
    },
  };
}
export type Skills = ReturnType<typeof createSkills>;
