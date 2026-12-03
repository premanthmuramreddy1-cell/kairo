import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from '../keystore.js';
import type { FormField } from './page.js';

import { PROFILE_FIELDS } from '../config.js';

export { PROFILE_FIELDS };
export type ProfileKey = (typeof PROFILE_FIELDS)[number][0];
export type Profile = Partial<Record<ProfileKey, string>>;
const KEYS = new Set<string>(PROFILE_FIELDS.map(([k]) => k));
const MAX_VALUE = 500;

// Rules first (spec step 3): label or name -> profile key. Order matters: specific before general.
const RULES: [RegExp, ProfileKey][] = [
  [/father/i, 'fatherName'],
  [/mother/i, 'motherName'],
  [/first ?name|given name|fname/i, 'firstName'],
  [/last ?name|surname|family name|lname/i, 'lastName'],
  [/(full |candidate'?s? |applicant'?s? |your )?name\b(?!.*(school|college|board))/i, 'fullName'],
  [/date of birth|\bdob\b|birth ?date/i, 'dob'],
  [/gender|\bsex\b/i, 'gender'],
  [/e-?mail/i, 'email'],
  [/phone|mobile|contact (no|number)/i, 'phone'],
  [/pin ?code|postal|zip/i, 'pincode'],
  [/\bcity|town|district/i, 'city'],
  [/\bstate\b/i, 'state'],
  [/address/i, 'address'],
  [/category|caste|reservation/i, 'category'],
  [/(10th|class 10|ssc|secondary).*(marks|percent|%|score)/i, 'marks10'],
  [/(12th|class 12|hsc|higher secondary|intermediate).*(marks|percent|%|score)/i, 'marks12'],
  [/(10th|class 10|ssc).*(board|school)/i, 'school10'],
  [/roll ?(no|number)|enrol?ment/i, 'rollNumber'],
  [/college|institute|university/i, 'college'],
];

export function matchProfileKey(
  f: Pick<FormField, 'label' | 'name' | 'kind'>,
): ProfileKey | undefined {
  if (['file', 'password', 'checkbox'].includes(f.kind)) return undefined;
  const text = `${f.label} ${f.name ?? ''}`;
  return RULES.find(([re]) => re.test(text))?.[1];
}

export function createProfileStore(file: string, cipher: Cipher) {
  const get = async (): Promise<Profile> =>
    existsSync(file) ? JSON.parse(await cipher.decrypt(readFileSync(file))) : {};
  return {
    get,
    async set(input: unknown): Promise<Profile> {
      if (!input || typeof input !== 'object') throw new Error('Profile must be a list of fields.');
      const next: Profile = {};
      for (const [k, v] of Object.entries(input)) {
        if (!KEYS.has(k)) throw new Error(`Unknown profile field "${k}".`);
        if (typeof v !== 'string') throw new Error(`"${k}" must be text.`);
        const t = v.trim();
        if (t.length > MAX_VALUE) throw new Error(`"${k}" is too long.`);
        if (t) next[k as ProfileKey] = t; // empty clears it
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, await cipher.encrypt(JSON.stringify(next)), { mode: 0o600 });
      return next;
    },
  };
}
