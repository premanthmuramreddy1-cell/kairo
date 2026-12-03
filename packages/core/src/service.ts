import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import JSZip from 'jszip';
import { runAgent } from './agent.js';
import type { KairoEvent } from './events.js';
import { createKeystore, type Cipher } from './keystore.js';
import { createPreviewServer } from './preview.js';
import { createRouter, type ChatMessage } from './router.js';
import { createThreadStore, type ThreadMessage } from './store.js';
import { TOOLS } from './tools/index.js';
import { safeName } from './tools/util.js';

const MAX_PARALLEL_RUNS = 3;
const MAX_MESSAGE_CHARS = 20_000;

interface PendingEdit {
  path: string;
  before: string;
  after: string;
  threadId: string;
}

// Zips a project folder for export, skipping run leftovers.
async function zipFolder(dir: string) {
  const zip = new JSZip();
  const add = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (['.runs', '.kairo-bin', '.kairo-classes', 'node_modules', '__pycache__', '.pytest_cache'].includes(e.name)) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) add(full);
      else if (e.isFile()) zip.file(relative(dir, full).split(sep).join('/'), readFileSync(full));
    }
  };
  add(dir);
  const out = join(mkdtempSync(join(tmpdir(), 'kairo-export-')), `${basename(dir)}.zip`);
  writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return out;
}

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
  const preview = createPreviewServer(outRoot);
  const pendingEdits = new Map<string, PendingEdit>(); // in memory: a restart expires unapproved edits
  const decided = new Map<string, 'applied' | 'discarded'>(); // decisions made while their run was still going

  // Records approve/discard on the saved edit card so reopening the chat shows what happened.
  const markEdit = async (id: string, status: 'applied' | 'discarded', threadId: string) => {
    decided.set(id, status);
    const thread = await threads.get(threadId);
    const card = thread?.messages.flatMap((m) => m.files ?? []).find((f) => f.editId === id);
    if (!thread || !card) return;
    Object.assign(card, { status, summary: status === 'applied' ? 'Applied' : 'Discarded' });
    await threads.save(thread);
  };
  // Only files Kairo made (inside the output folder) may be opened, previewed or exported.
  const resolveFile = (path: unknown) => {
    if (typeof path !== 'string') throw new Error('Unknown file');
    const full = resolve(path);
    if (!full.startsWith(outRoot + sep) || !existsSync(full)) throw new Error('That file is not one Kairo made, or it was moved.');
    return full;
  };
  const takeEdit = (id: unknown) => {
    const edit = typeof id === 'string' ? pendingEdits.get(id) : undefined;
    if (!edit) throw new Error('This change expired (Kairo was restarted or it was already handled). Ask Kairo to make it again.');
    pendingEdits.delete(id as string);
    return edit;
  };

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
            ctx: {
              outDir: join(outRoot, safeName(thread.title, 'Untitled chat')),
              fetch: doFetch,
              proposeEdit: (edit) => {
                const id = randomUUID();
                pendingEdits.set(id, { ...edit, threadId: thread.id });
                return id;
              },
            },
            emit,
            signal: controller.signal,
          });
          for (const f of result.files) if (f.editId && decided.has(f.editId)) f.status = decided.get(f.editId);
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

    // Writes an approved change to the user's file, unless the file changed since the diff was shown.
    async applyEdit(id: unknown) {
      const edit = takeEdit(id);
      if (!existsSync(edit.path) || readFileSync(edit.path, 'utf8') !== edit.before) {
        await markEdit(id as string, 'discarded', edit.threadId);
        throw new Error('That file changed since Kairo suggested this edit, so nothing was written. Ask again for a fresh diff.');
      }
      writeFileSync(edit.path, edit.after);
      await markEdit(id as string, 'applied', edit.threadId);
    },
    async discardEdit(id: unknown) {
      const edit = takeEdit(id);
      await markEdit(id as string, 'discarded', edit.threadId);
    },

    // Live preview URL for a web page in one of Kairo's projects.
    async previewUrl(path: unknown) {
      const full = resolveFile(path);
      if (!full.endsWith('.html')) throw new Error('Only web pages can be previewed.');
      return preview.urlFor(full);
    },

    // A single file to hand over on export: the file itself, or a .zip of a project folder.
    async exportPath(path: unknown) {
      const full = resolveFile(path);
      return statSync(full).isDirectory() ? zipFolder(full) : full;
    },

    close: () => preview.close(),

    resolveFile,
  };
}
export type Kairo = ReturnType<typeof createKairo>;
