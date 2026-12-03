import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { runAgent } from './agent.js';
import type { KairoEvent } from './events.js';
import { createKeystore, type Cipher } from './keystore.js';
import { createRouter, type ChatMessage } from './router.js';
import { createThreadStore, type ThreadMessage } from './store.js';
import { TOOLS } from './tools/index.js';
import { safeName } from './tools/util.js';

const MAX_PARALLEL_RUNS = 3;
const MAX_MESSAGE_CHARS = 20_000;

const toChat = (m: ThreadMessage): ChatMessage => ({
  role: m.role,
  content: m.files?.length ? `${m.text}\n[Files made: ${m.files.map((f) => f.name).join(', ')}]` : m.text,
});

// The brain behind both shells: keys, threads, runs and the event stream.
export function createKairo(opts: { dataDir: string; outRoot: string; cipher: Cipher; fetch?: typeof fetch }) {
  const doFetch = opts.fetch ?? fetch;
  const keystore = createKeystore(join(opts.dataDir, 'keys.enc'), opts.cipher);
  const threads = createThreadStore(join(opts.dataDir, 'threads'), opts.cipher);
  const router = createRouter({ getKey: keystore.getKey, fetch: doFetch });
  const listeners = new Set<(e: KairoEvent) => void>();
  const runs = new Map<string, AbortController>();
  const busy = new Set<string>(); // threads with a run in progress
  const outRoot = resolve(opts.outRoot);

  const broadcast = (e: KairoEvent) => {
    for (const l of listeners) {
      try {
        l(e);
      } catch {
        // one broken listener must not stop the others
      }
    }
  };

  return {
    listKeys: keystore.listKeys,
    setKey: keystore.setKey,
    listThreads: threads.list,
    getThread: (id: string) => threads.get(id),

    onEvent(listener: (e: KairoEvent) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async stop(runId: string) {
      runs.get(runId)?.abort();
    },

    async send(threadId: unknown, text: unknown) {
      if (typeof text !== 'string' || !text.trim()) throw new Error('Type a message first.');
      if (text.length > MAX_MESSAGE_CHARS) throw new Error('That message is too long. Attach it as a file instead.');
      if (runs.size >= MAX_PARALLEL_RUNS) throw new Error('Kairo is already on 3 tasks. Stop one or wait a moment.');
      const thread = typeof threadId === 'string' ? await threads.get(threadId) : threads.create(text);
      if (!thread) throw new Error('That chat no longer exists.');
      if (busy.has(thread.id)) throw new Error('Still working in this chat. Wait or press Stop.');

      const history = thread.messages.map(toChat);
      thread.messages.push({ role: 'user', text, at: Date.now() });
      thread.updatedAt = Date.now();
      await threads.save(thread);

      const runId = randomUUID();
      const controller = new AbortController();
      runs.set(runId, controller);
      busy.add(thread.id);
      const steps: KairoEvent[] = [];
      const emit = (e: any) => {
        const ev = { ...e, runId } as KairoEvent;
        if (ev.type !== 'thinking') steps.push(ev);
        broadcast(ev);
      };

      void (async () => {
        const started = Date.now();
        emit({ type: 'start', threadId: thread.id });
        let reply: ThreadMessage;
        try {
          const result = await runAgent({
            request: text,
            history,
            router,
            tools: TOOLS,
            ctx: { outDir: join(outRoot, safeName(thread.title, 'Untitled chat')), fetch: doFetch },
            emit,
            signal: controller.signal,
          });
          reply = { role: 'assistant', text: result.text, files: result.files, at: Date.now() };
        } catch (e) {
          const message = controller.signal.aborted ? 'Stopped.' : (e as Error).message;
          emit({ type: 'error', message });
          reply = { role: 'assistant', text: message, at: Date.now() };
        }
        const lastModel = [...steps].reverse().find((s) => s.type === 'model');
        Object.assign(reply, { steps, durationMs: Date.now() - started, model: lastModel?.type === 'model' ? lastModel.model : undefined });
        thread.messages.push(reply);
        thread.updatedAt = Date.now();
        await threads.save(thread).catch((e) => emit({ type: 'error', message: `Could not save this chat: ${e.message}` }));
        runs.delete(runId);
        busy.delete(thread.id);
        emit({ type: 'done', threadId: thread.id });
      })();

      return { threadId: thread.id, runId };
    },

    // Only files Kairo made (inside the output folder) may be opened or exported.
    resolveFile(path: unknown) {
      if (typeof path !== 'string') throw new Error('Unknown file');
      const full = resolve(path);
      if (!full.startsWith(outRoot + sep) || !existsSync(full)) throw new Error('That file is not one Kairo made, or it was moved.');
      return full;
    },
  };
}
export type Kairo = ReturnType<typeof createKairo>;
