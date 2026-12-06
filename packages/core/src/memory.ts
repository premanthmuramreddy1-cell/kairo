import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Cipher } from './keystore.js';
import { SECRET } from './skills.js';

// Long-term memory: short facts Kairo learned about the user in earlier chats (their branch, exam
// dates they mentioned, how they like answers). Encrypted on this device; every chat sees them.
export interface MemoryNote {
  id: string;
  text: string;
  at: number;
}

const MAX_NOTES = 120;
const MAX_CHARS = 300;
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export function createMemory(opts: { file: string; cipher: Cipher; now?: () => number }) {
  const now = opts.now ?? Date.now;
  let cache: Promise<MemoryNote[]> | undefined;
  const load = () =>
    (cache ??= existsSync(opts.file)
      ? opts.cipher.decrypt(readFileSync(opts.file)).then((t) => JSON.parse(t) as MemoryNote[])
      : Promise.resolve([]));
  // Only called inside change(), so writes never overlap; the cache moves only once the file is written.
  const save = async (d: MemoryNote[]) => {
    mkdirSync(dirname(opts.file), { recursive: true });
    writeFileSync(opts.file, await opts.cipher.encrypt(JSON.stringify(d)), { mode: 0o600 });
    cache = Promise.resolve(d);
  };
  // One change at a time: two saves reading the same list would otherwise overwrite each other.
  let changing: Promise<unknown> = Promise.resolve();
  const change = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = changing.then(fn);
    changing = run.catch(() => {});
    return run;
  };

  return {
    list: async () => [...(await load())].sort((a, b) => b.at - a.at),
    // A note that repeats an old one refreshes it; past the limit the oldest note is forgotten.
    add: (text: string) => change(async () => {
      text = text.trim().replace(/\s+/g, ' ');
      if (!text) throw new Error('Say what to remember.');
      if (text.length > MAX_CHARS)
        throw new Error(`Keep each memory under ${MAX_CHARS} characters.`);
      if (SECRET.test(text)) throw new Error('Kairo never remembers passwords, codes or keys.');
      const d = (await load()).filter((n) => norm(n.text) !== norm(text));
      const note = { id: randomUUID(), text, at: now() };
      await save([...d, note].slice(-MAX_NOTES));
      return note;
    }),
    // By id (Settings) or by its exact text (the model forgetting on request).
    remove: (idOrText: unknown) => change(async () => {
      const d = await load();
      const key = norm(String(idOrText));
      const next = d.filter((n) => n.id !== idOrText && norm(n.text) !== key);
      if (next.length === d.length) throw new Error('That memory is already gone.');
      await save(next);
    }),
    clear: () => change(() => save([])),
  };
}
export type Memory = ReturnType<typeof createMemory>;

// Past chats that mention every word of the query, newest first, each with a short excerpt around the match.
export function searchMessages(
  threads: { title: string; updatedAt: number; messages: { role: string; text: string }[] }[],
  query: string,
  limit = 5,
): { title: string; date: string; excerpt: string }[] {
  const words = norm(query)
    .split(' ')
    .filter((w) => w.length > 1);
  if (!words.length) return [];
  const out: { title: string; date: string; excerpt: string }[] = [];
  for (const t of [...threads].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const m = t.messages.find((x) => words.every((w) => x.text.toLowerCase().includes(w)));
    if (!m) continue;
    const at = m.text.toLowerCase().indexOf(words[0]);
    const excerpt = m.text.slice(Math.max(0, at - 160), at + 240).replace(/\s+/g, ' ');
    out.push({
      title: t.title,
      date: new Date(t.updatedAt).toISOString().slice(0, 10),
      excerpt: `${m.role}: ${excerpt}`,
    });
    if (out.length >= limit) break; // one excerpt per chat, so one long chat does not crowd out the rest
  }
  return out;
}
