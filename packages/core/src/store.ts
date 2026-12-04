import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FileCard, KairoEvent } from './events.js';
import type { Cipher } from './keystore.js';
import type { Attachment } from './attachments.js';

export interface ThreadMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number;
  steps?: KairoEvent[]; // Thought Stream, replayable after restart
  files?: FileCard[];
  attachments?: Attachment[]; // chips shown on the sent message
  model?: string;
  durationMs?: number;
  feedback?: { rating: 'up' | 'down'; comment?: string }; // thumbs on an assistant reply, kept with the thread
}
// Summary of the first `covers` messages of a long chat, reused until newer messages pile up.
export interface ChatSummary {
  text: string;
  covers: number;
  failedAt?: number; // set when the last summary try failed; no new try until the backoff passes
}
export interface Thread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ThreadMessage[];
  summary?: ChatSummary;
  pinned?: boolean; // pinned chats float to the top of the sidebar
  folder?: string; // the chat's output folder name, fixed once set so a rename never moves it
}
export type ThreadSummary = Pick<Thread, 'id' | 'title' | 'updatedAt' | 'pinned'>;

const ID = /^[0-9a-f-]{36}$/;

// One encrypted file per thread, so closing the app never loses a chat.
export function createThreadStore(dir: string, cipher: Cipher) {
  mkdirSync(dir, { recursive: true });
  const fileOf = (id: string) => {
    if (!ID.test(id)) throw new Error('Unknown thread');
    return join(dir, `${id}.enc`);
  };
  const get = async (id: string): Promise<Thread | null> => {
    const file = fileOf(id);
    return existsSync(file) ? JSON.parse(await cipher.decrypt(readFileSync(file))) : null;
  };

  // A thread that cannot be decrypted is reported as unreadable, never silently dropped.
  async function loadAll(): Promise<{ threads: Thread[]; unreadable: string[] }> {
    const ids = readdirSync(dir)
      .filter((f) => f.endsWith('.enc'))
      .map((f) => f.slice(0, -4));
    const threads: Thread[] = [];
    const unreadable: string[] = [];
    await Promise.all(
      ids.map(async (id) => {
        try {
          const t = await get(id);
          if (t) threads.push(t);
        } catch {
          unreadable.push(id);
        }
      }),
    );
    return { threads, unreadable };
  }

  const write = async (thread: Thread) =>
    writeFileSync(fileOf(thread.id), await cipher.encrypt(JSON.stringify(thread)), { mode: 0o600 });
  // Writes to one thread run one at a time, so a run's save and a feedback write cannot overwrite each other.
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T>(id: string, job: () => Promise<T>): Promise<T> => {
    const run = (queues.get(id) ?? Promise.resolve()).then(job);
    queues.set(
      id,
      run.catch(() => undefined),
    );
    return run;
  };

  return {
    get,
    async save(thread: Thread) {
      await serial(thread.id, async () => {
        // Feedback, title, pin and folder are set from outside the run (rename, pin, feedback), so the copy
        // on disk wins over the run's snapshot. An unreadable copy throws here, so the save fails and the original file is kept.
        const saved = await get(thread.id);
        for (const m of thread.messages) {
          if (m.role === 'assistant')
            m.feedback = saved?.messages.find((s) => s.at === m.at)?.feedback;
        }
        if (saved)
          Object.assign(thread, { title: saved.title, pinned: saved.pinned, folder: saved.folder });
        await write(thread);
      });
    },
    // Changes a thread's own fields (title, pin, folder) on the copy in the write queue. Saves of a run's snapshot never change these.
    patch(id: string, change: (thread: Thread) => void) {
      return serial(id, async () => {
        const thread = await get(id);
        if (!thread) return false;
        change(thread);
        await write(thread);
        return true;
      });
    },
    // Returns false when the thread or the reply is not there.
    setFeedback(id: string, at: number, feedback: NonNullable<ThreadMessage['feedback']>) {
      return serial(id, async () => {
        const thread = await get(id);
        const reply = thread?.messages.find((m) => m.role === 'assistant' && m.at === at);
        if (!thread || !reply) return false;
        reply.feedback = feedback;
        await write(thread);
        return true;
      });
    },
    create(firstMessage: string): Thread {
      const now = Date.now();
      const title = firstMessage.replace(/\s+/g, ' ').trim().slice(0, 48) || 'New chat';
      return { id: randomUUID(), title, createdAt: now, updatedAt: now, messages: [] };
    },
    // shortcut: decrypts every thread to list them; fine for hundreds, add an index file past that.
    async list(): Promise<ThreadSummary[]> {
      const { threads } = await loadAll();
      return threads
        .map(({ id, title, updatedAt, pinned }) => ({ id, title, updatedAt, pinned }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    // Every saved thread, decrypted, plus the ids that could not be read (corrupt or wrong key).
    loadAll,
    removeAll() {
      for (const f of readdirSync(dir)) if (f.endsWith('.enc')) rmSync(join(dir, f));
    },
  };
}
