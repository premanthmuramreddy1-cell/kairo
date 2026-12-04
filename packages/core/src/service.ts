import { randomUUID } from 'node:crypto';
import { transcribe } from './voice.js';
import { createRadar } from './radar.js';
import { createSkills } from './skills.js';
import { createRoutines, Deferred } from './routines.js';
import { createIntegrations } from './integrations.js';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import JSZip from 'jszip';
import { runAgent } from './agent.js';
import type { KairoEvent, WaitKind } from './events.js';
import { createBrowser } from './forms/browser.js';
import { createProfileStore } from './forms/profile.js';
import { createTemplateStore } from './forms/templates.js';
import { startPortal } from './forms/portal.js';
import type { Page } from 'playwright-core';
import { createKeystore, type Cipher } from './keystore.js';
import { createPreviewServer } from './preview.js';
import { createRouter, type ChatMessage } from './router.js';
import { createThreadStore, type ThreadMessage } from './store.js';
import { buildReport, type ReportEvent } from './feedback.js';
import { TOOLS, type FormsHost } from './tools/index.js';
import { safeName } from './tools/util.js';
import { chatVersions } from './versions.js';
import {
  checkStaged,
  describeAttachment,
  MAX_ATTACHMENTS,
  stageFile,
  sweepStaging,
  releaseStaged,
  takeStaged,
  type Attachment,
} from './attachments.js';

const MAX_PARALLEL_RUNS = 3;
const MAX_MESSAGE_CHARS = 20_000;

interface PendingEdit {
  path: string;
  before: string;
  after: string;
  threadId: string;
}

// Every file under a folder, with its path relative to the folder root and its size.
const listFiles = (dir: string, root = dir): { full: string; rel: string; size: number }[] =>
  !existsSync(dir)
    ? []
    : readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = join(dir, e.name);
        if (e.isDirectory()) return listFiles(full, root);
        if (!e.isFile()) return [];
        return [
          { full, rel: relative(root, full).split(sep).join('/'), size: statSync(full).size },
        ];
      });

// Zips a project folder for export, skipping run leftovers.
async function zipFolder(dir: string) {
  const zip = new JSZip();
  const add = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (
        [
          '.runs',
          '.kairo-bin',
          '.kairo-classes',
          'node_modules',
          '__pycache__',
          '.pytest_cache',
        ].includes(e.name)
      )
        continue;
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

// Attachment and made-file names stay in history, so a file-only message is never empty and read_attachment can find it.
const toChat = (m: ThreadMessage): ChatMessage => ({
  role: m.role,
  content: [
    m.text,
    m.attachments?.length ? `[Files attached: ${m.attachments.map((a) => a.name).join(', ')}]` : '',
    m.files?.length ? `[Files made: ${m.files.map((f) => f.name).join(', ')}]` : '',
  ]
    .filter(Boolean)
    .join('\n'),
});

// The brain behind both shells: keys, threads, runs and the event stream.
export interface Application {
  title: string;
  url: string;
  proof: string;
  at: number;
}

export function createKairo(opts: {
  dataDir: string;
  outRoot: string;
  cipher: Cipher;
  fetch?: typeof fetch;
  headlessBrowser?: boolean;
  background?: boolean;
  version?: string; // shown in problem reports
}) {
  const doFetch = opts.fetch ?? fetch;
  const recent: ReportEvent[] = []; // last events for problem reports; in memory only
  let lastError: string | undefined;
  const keystore = createKeystore(join(opts.dataDir, 'keys.enc'), opts.cipher);
  const threads = createThreadStore(join(opts.dataDir, 'threads'), opts.cipher);
  // The local Ollama model picked in Settings; empty means "first chat model installed". Not a secret.
  const localModelFile = join(opts.dataDir, 'local-model.txt');
  let localModel: string | undefined;
  try {
    localModel = readFileSync(localModelFile, 'utf8').trim() || undefined;
  } catch {
    localModel = undefined; // never picked yet
  }
  const router = createRouter({
    getKey: keystore.getKey,
    fetch: doFetch,
    ollamaModel: () => localModel,
  });
  const listeners = new Set<(e: KairoEvent) => boolean | void>();
  const runs = new Map<string, AbortController>();
  const busy = new Set<string>(); // threads with a run in progress
  const active = new Map<string, { threadId: string; steps: KairoEvent[] }>(); // for clients that reconnect mid-run
  const outRoot = resolve(opts.outRoot);
  sweepStaging(outRoot);
  const preview = createPreviewServer(outRoot);
  const pendingEdits = new Map<string, PendingEdit>(); // in memory: a restart expires unapproved edits
  const decided = new Map<string, 'applied' | 'discarded'>(); // decisions made while their run was still going
  const profile = createProfileStore(join(opts.dataDir, 'profile.enc'), opts.cipher);
  const templates = createTemplateStore(join(opts.dataDir, 'form-templates.enc'), opts.cipher);
  const browser = createBrowser({
    profileDir: join(opts.dataDir, 'browser'),
    headless: opts.headlessBrowser,
  });
  let portal: ReturnType<typeof startPortal> | undefined;
  const appsFile = join(opts.dataDir, 'applications.json');
  const radar = createRadar({
    file: join(opts.dataDir, 'radar.enc'),
    cipher: opts.cipher,
    fetch: doFetch,
    alert: (a) => broadcast({ type: 'alert', runId: '', ...a }), // false when no UI is listening
  });
  const integrations = createIntegrations({
    file: join(opts.dataDir, 'integrations.enc'),
    cipher: opts.cipher,
    fetch: doFetch,
  });
  const skills = createSkills({ file: join(opts.dataDir, 'skills.enc'), cipher: opts.cipher });
  // A routine run is an ordinary chat turn, so it gets the same tools, limits and saved history.
  const routines = createRoutines({
    file: join(opts.dataDir, 'routines.enc'),
    cipher: opts.cipher,
    run: async (task: string, threadId?: string): Promise<string> => {
      const known = threadId && (await threads.get(threadId)) ? threadId : undefined;
      return (await kairo.send(known, `Routine you set up: ${task}`)).threadId;
    },
    notify: (title: string, body: string) =>
      broadcast({ type: 'alert', runId: '', kind: 'routine', title, body }),
  });
  const readApps = (): Application[] =>
    existsSync(appsFile) ? JSON.parse(readFileSync(appsFile, 'utf8')) : [];
  // Form state and browser tab per chat, so a form survives an ask_user pause between messages.
  const formsByThread = new Map<string, { state: FormsHost['state']; page?: Page }>();
  // Waits only the user's own click can answer (submit, hand-off, risky site).
  const waiters = new Map<
    string,
    { kind: WaitKind; resolve: (a: 'approved' | 'declined') => void }
  >();

  // A chat's output folder; its id keeps same-titled chats apart.
  const chatFolder = (thread: { id: string; title: string }) =>
    join(outRoot, `${safeName(thread.title, 'Untitled chat')} ${thread.id}`);
  // Undo: the version store of one chat, and the path inside its output folder (absolute paths from a file card are made relative).
  const chatVersionStore = async (threadId: unknown, path: unknown) => {
    const thread = typeof threadId === 'string' ? await threads.get(threadId) : null;
    if (!thread) throw new Error('That chat is gone.');
    const out = chatFolder(thread);
    const rel = typeof path === 'string' && isAbsolute(path) ? relative(out, resolve(path)) : path;
    return {
      store: chatVersions(join(opts.dataDir, 'versions', thread.id), out),
      rel: rel as string,
    };
  };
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
  // Zip files made for export, so each one can be removed once handed over.
  const zipsMade = new Set<string>();
  const resolveFile = (path: unknown) => {
    if (typeof path !== 'string') throw new Error('Unknown file');
    const full = resolve(path);
    if (!full.startsWith(outRoot + sep) || !existsSync(full))
      throw new Error('That file is not one Kairo made, or it was moved.');
    // A symlink inside the folder must not lead out of it (run_code can create one).
    if (!realpathSync(full).startsWith(realpathSync(outRoot) + sep))
      throw new Error('That file is not one Kairo made, or it was moved.');
    return full;
  };
  const takeEdit = (id: unknown) => {
    const edit = typeof id === 'string' ? pendingEdits.get(id) : undefined;
    if (!edit)
      throw new Error(
        'This change expired (Kairo was restarted or it was already handled). Ask Kairo to make it again.',
      );
    pendingEdits.delete(id as string);
    return edit;
  };

  // Waits only the user's own click can answer (submit, hand-off, risky site, approvals).
  const waitFor =
    (emit: (e: any) => void, signal: AbortSignal) =>
    (req: Parameters<FormsHost['waitForUser']>[0]): Promise<'approved' | 'declined'> =>
      new Promise((resolve) => {
        const id = randomUUID();
        const done = (answer: 'approved' | 'declined') => {
          if (!waiters.delete(id)) return;
          signal.removeEventListener('abort', stop);
          emit({ type: 'wait:end', id, answer });
          resolve(answer);
        };
        const stop = () => done('declined');
        waiters.set(id, { kind: req.kind, resolve: done });
        signal.addEventListener('abort', stop, { once: true });
        emit({ type: 'wait', id, ...req });
      });

  const formsHost = (threadId: string, emit: (e: any) => void, signal: AbortSignal): FormsHost => {
    let entry = formsByThread.get(threadId);
    if (!entry) formsByThread.set(threadId, (entry = { state: { filled: new Map(), pages: 0 } }));
    const e = entry;
    return {
      state: e.state,
      async page() {
        if (!e.page || e.page.isClosed()) e.page = await browser.newPage();
        return e.page;
      },
      portalUrl: async (path) => (await (portal ??= startPortal())).url(path),
      profile: profile.get,
      templates,
      waitForUser: waitFor(emit, signal),
      async logApplication(entry) {
        mkdirSync(opts.dataDir, { recursive: true });
        writeFileSync(
          appsFile,
          JSON.stringify([...readApps(), { ...entry, at: Date.now() }], null, 2),
          { mode: 0o600 },
        );
      },
    };
  };

  // True only if at least one listener returned exactly true (void, false or a throw = not delivered).
  const broadcast = (e: KairoEvent) => {
    recent.push({ type: e.type, at: Date.now() });
    if (recent.length > 50) recent.shift();
    if (e.type === 'error') lastError = e.message;
    let received = false;
    for (const l of listeners) {
      try {
        if (l(e) === true) received = true;
      } catch {
        // one broken listener must not stop the others
      }
    }
    return received;
  };

  if (opts.background !== false) {
    radar.start(); // reminders and watchers run while Kairo is open
    routines.start();
  }

  const kairo = {
    listKeys: keystore.listKeys,
    setKey: keystore.setKey,
    getUsage: async () => router.getUsage(),
    getLocalModel: async () => localModel ?? '',
    setLocalModel: async (name: string) => {
      localModel = name.trim() || undefined;
      writeFileSync(localModelFile, localModel ?? '');
      return localModel ?? '';
    },
    // Push-to-talk audio from either shell; the UI never calls the speech model itself.
    transcribe: (audio: Uint8Array, mime: string) =>
      transcribe(audio, mime, { getKey: keystore.getKey, fetch: doFetch }),
    listThreads: threads.list,
    getThread: (id: string) => threads.get(id),

    // Thumbs on one assistant reply, identified by its timestamp. Saved with the thread, nothing is sent.
    async setFeedback(threadId: unknown, at: unknown, rating: unknown, comment: unknown) {
      if (typeof threadId !== 'string') throw new Error('That reply was not found.');
      if (rating !== 'up' && rating !== 'down') throw new Error('Pick thumbs up or down.');
      const note = typeof comment === 'string' ? comment.trim().slice(0, 200) : '';
      const ok = await threads.setFeedback(
        threadId,
        Number(at),
        note ? { rating, comment: note } : { rating },
      );
      if (!ok) throw new Error('That reply was not found.');
    },

    // The text a user can preview and copy. Redacted; nothing is sent anywhere.
    problemReport: async () =>
      buildReport({
        version: opts.version ?? 'dev',
        platform: process.platform,
        events: recent,
        lastError,
      }),

    // A listener returns true once it has really delivered the event (reminders and alerts depend on it).
    onEvent(listener: (e: KairoEvent) => boolean | void) {
      listeners.add(listener);
      void radar.tick().catch(() => {}); // a UI that just opened gets reminders that came due while it was closed
      void routines.tick().catch(() => {});
      return () => void listeners.delete(listener);
    },

    snapshot: (): KairoEvent => ({
      type: 'snapshot',
      runId: '',
      runs: [...active].map(([runId, r]) => ({ runId, threadId: r.threadId, steps: [...r.steps] })),
    }),

    async stop(runId: string) {
      runs.get(runId)?.abort();
    },

    async send(threadId: unknown, text: unknown, secondOpinion?: unknown, attachmentIds?: unknown) {
      const ids = Array.isArray(attachmentIds) ? attachmentIds : [];
      if (typeof text !== 'string' || (!text.trim() && !ids.length))
        throw new Error('Type a message first.');
      if (ids.length > MAX_ATTACHMENTS)
        throw new Error(`You can attach up to ${MAX_ATTACHMENTS} files to one message.`);
      if (text.length > MAX_MESSAGE_CHARS)
        throw new Error('That message is too long. Attach it as a file instead.');
      const thread =
        typeof threadId === 'string' ? await threads.get(threadId) : threads.create(text);
      if (!thread) throw new Error('That chat no longer exists.');
      // Check and reserve with no await in between, so two quick sends can't both pass.
      if (busy.has(thread.id))
        throw new Deferred('Still working in this chat. Wait or press Stop.');
      if (runs.size >= MAX_PARALLEL_RUNS)
        throw new Deferred('Kairo is already on 3 tasks. Stop one or wait a moment.');
      const runId = randomUUID();
      const controller = new AbortController();
      runs.set(runId, controller);
      busy.add(thread.id);

      const history = thread.messages.map(toChat);
      // A form is mid-way in this chat (e.g. after ask_user): keep the strong model and say where we are.
      const form = formsByThread.get(thread.id)?.state;
      if (form?.read)
        history.push({
          role: 'user',
          content: `(Kairo status, not from the user) A form is open in the browser on page ${form.pages}: "${form.read.title}". Continue it: call browser_read_form, fill the user's answers, and do not reopen it.`,
        });
      // Tools used earlier in this chat, from the stored steps (toChat drops tool calls from history).
      const usedTools = thread.messages.flatMap((m) =>
        (m.steps ?? []).flatMap((s) => (s.type === 'tool:start' ? [s.name] : [])),
      );
      const chatOut = chatFolder(thread);
      const hasProject = (() => {
        try {
          return (
            existsSync(chatOut) &&
            readdirSync(chatOut, { withFileTypes: true }).some(
              (e) => e.isDirectory() && !e.name.startsWith('.'),
            )
          );
        } catch {
          return false; // an unreadable folder must not block the send
        }
      })();
      let files: (Attachment & { path: string })[] = [];
      try {
        checkStaged(outRoot, ids.map(String));
        files = ids.map((id) => takeStaged(outRoot, String(id), chatOut));
        const attachments = files.map((f) => ({ name: f.name, size: f.size, kind: f.kind }));
        thread.messages.push({
          role: 'user',
          text,
          at: Date.now(),
          ...(files.length ? { attachments } : {}),
        });
        thread.updatedAt = Date.now();
        await threads.save(thread);
        for (const id of ids) releaseStaged(outRoot, String(id));
      } catch (e) {
        // The message was not saved: drop the copies so a retry with the same chips does not duplicate them.
        for (const f of files) rmSync(f.path, { force: true });
        runs.delete(runId);
        busy.delete(thread.id);
        throw e;
      }
      const steps: KairoEvent[] = [];
      active.set(runId, { threadId: thread.id, steps });
      const emit = (e: any) => {
        const ev = { ...e, runId, at: Date.now() } as KairoEvent; // at: Time-Travel Log timeline
        if (ev.type !== 'thinking' && ev.type !== 'screenshot') steps.push(ev);
        broadcast(ev);
      };

      void (async () => {
        const started = Date.now();
        emit({ type: 'start', threadId: thread.id });
        let reply: ThreadMessage;
        try {
          // Attached files go to the model as untrusted text, after the user's own words.
          const attached = await Promise.all(files.map((f) => describeAttachment(f.path, f)));
          const agentRequest = files.length
            ? [text.trim() || 'The user attached these files without a message.', ...attached].join(
                '\n\n',
              )
            : text;
          const result = await runAgent({
            request: agentRequest,
            history,
            router,
            tools: TOOLS,
            ctx: {
              outDir: chatOut,
              versions: chatVersions(join(opts.dataDir, 'versions', thread.id), chatOut),
              fetch: doFetch,
              proposeEdit: (edit) => {
                const id = randomUUID();
                pendingEdits.set(id, { ...edit, threadId: thread.id });
                return id;
              },
              forms: formsHost(thread.id, emit, controller.signal),
              radar,
              skills,
              routines,
              integrations,
              confirm: waitFor(emit, controller.signal),
            },
            emit,
            signal: controller.signal,
            tier: form?.read ? 'smart' : undefined,
            formInProgress: Boolean(form?.read),
            usedTools,
            hasProject,
            secondOpinion: secondOpinion !== false,
            skills: await skills.list().catch(() => []),
            profileFields: Object.keys(await profile.get().catch(() => ({}))),
            summary: thread.summary,
            onSummary: (s) => (thread.summary = s), // saved with the reply below
          });
          for (const f of result.files)
            if (f.editId && decided.has(f.editId)) f.status = decided.get(f.editId);
          reply = { role: 'assistant', text: result.text, files: result.files, at: Date.now() };
        } catch (e) {
          const message = controller.signal.aborted ? 'Stopped.' : (e as Error).message;
          emit({ type: 'error', message });
          reply = { role: 'assistant', text: message, at: Date.now() };
        }
        const lastModel = [...steps].reverse().find((s) => s.type === 'model');
        Object.assign(reply, {
          steps,
          durationMs: Date.now() - started,
          model: lastModel?.type === 'model' ? lastModel.model : undefined,
        });
        thread.messages.push(reply);
        thread.updatedAt = Date.now();
        await threads
          .save(thread)
          .catch((e) => emit({ type: 'error', message: `Could not save this chat: ${e.message}` }));
        runs.delete(runId);
        busy.delete(thread.id);
        active.delete(runId);
        emit({ type: 'done', threadId: thread.id });
      })();

      return { threadId: thread.id, runId };
    },

    // A dropped or pasted file, held until its message is sent. The UI sends base64 data.
    async addAttachment(name: unknown, data: unknown) {
      if (typeof name !== 'string' || typeof data !== 'string')
        throw new Error('Could not read that file.');
      return stageFile(outRoot, name, Buffer.from(data, 'base64'));
    },

    // Writes an approved change to the user's file, unless the file changed since the diff was shown.
    async applyEdit(id: unknown) {
      const edit = takeEdit(id);
      if (!existsSync(edit.path) || readFileSync(edit.path, 'utf8') !== edit.before) {
        await markEdit(id as string, 'discarded', edit.threadId);
        throw new Error(
          'That file changed since Kairo suggested this edit, so nothing was written. Ask again for a fresh diff.',
        );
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
      if (!statSync(full).isDirectory()) return full;
      const zip = await zipFolder(full);
      zipsMade.add(zip);
      return zip;
    },
    // Call after the export is handed over (saved or streamed): removes a zip made by exportPath.
    async releaseExport(path: string) {
      if (zipsMade.delete(path)) rmSync(dirname(path), { recursive: true, force: true });
    },

    // Settings → Your data: what Kairo holds on this device.
    async dataSummary() {
      const [{ threads: chats, unreadable }, fields, skillList, radarData] = await Promise.all([
        threads.loadAll(),
        profile.get(),
        skills.list(),
        radar.list(),
      ]);
      const files = listFiles(outRoot);
      return {
        chats: chats.length,
        chatsUnreadable: unreadable.length,
        files: files.length,
        fileBytes: files.reduce((n, f) => n + f.size, 0),
        profileFields: Object.keys(fields).length,
        skills: skillList.length,
        applications: readApps().length,
        reminders: radarData.reminders.length,
        watches: radarData.watches.length,
      };
    },

    // One zip with everything, chats decrypted to readable JSON. Keys are never included.
    async exportEverything(): Promise<Buffer> {
      const zip = new JSZip();
      const { threads: chats, unreadable } = await threads.loadAll();
      for (const t of chats) zip.file(`chats/${t.id}.json`, JSON.stringify(t, null, 2));
      if (unreadable.length)
        zip.file(
          'chats/unreadable.txt',
          `These chats could not be read, so they are not in this export:\n${unreadable.join('\n')}\n`,
        );
      for (const f of listFiles(outRoot)) zip.file(`files/${f.rel}`, readFileSync(f.full));
      zip.file('profile.json', JSON.stringify(await profile.get(), null, 2));
      zip.file('skills.json', JSON.stringify(await skills.list(), null, 2));
      zip.file('reminders.json', JSON.stringify(await radar.list(), null, 2));
      zip.file('applications.json', JSON.stringify(readApps(), null, 2));
      return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    },

    // Wipes chats, files, profile, skills, reminders, radar, applications and connections. API keys stay unless alsoKeys.
    async deleteEverything(alsoKeys = false) {
      if (runs.size) throw new Error('Stop the tasks that are running first, then delete.');
      threads.removeAll();
      rmSync(join(opts.dataDir, 'versions'), { recursive: true, force: true }); // plaintext copies of saved versions
      for (const e of existsSync(outRoot) ? readdirSync(outRoot) : [])
        rmSync(join(outRoot, e), { recursive: true, force: true });
      await profile.set({});
      await skills.clear();
      await radar.clear();
      rmSync(appsFile, { force: true });
      await integrations.clear();
      formsByThread.clear();
      pendingEdits.clear();
      decided.clear();
      if (alsoKeys) keystore.removeAll();
    },

    // The user's answer to a submit / hand-off / risky-site card. Shells check biometrics before approving a submit.
    async answerWait(id: unknown, answer: unknown) {
      const w = typeof id === 'string' ? waiters.get(id) : undefined;
      if (!w) throw new Error('That request already finished.');
      w.resolve(answer === 'approved' ? 'approved' : 'declined');
    },
    waitKind: (id: string) => waiters.get(id)?.kind,

    // Undo: earlier versions of a file Kairo made in a chat, newest first.
    async listVersions(threadId: unknown, path: unknown) {
      const { store, rel } = await chatVersionStore(threadId, path);
      return store.list(rel);
    },
    // Undo: puts a file back to an earlier version (a created file is removed). The current state is kept as a version too.
    async restoreVersion(threadId: unknown, path: unknown, versionId: unknown) {
      const { store, rel } = await chatVersionStore(threadId, path);
      if (typeof versionId !== 'string') throw new Error('Pick a version to restore.');
      store.restore(rel, versionId);
    },

    listRadar: radar.list,
    removeRadar: radar.remove,
    listSkills: skills.list,
    removeSkill: skills.remove,
    listRoutines: routines.list,
    async setRoutinePaused(id: unknown, paused: unknown) {
      await routines.setPaused(String(id), paused === true);
    },
    integrationStatus: integrations.status,
    googleConnect: integrations.googleConnect,
    googleDisconnect: integrations.googleDisconnect,
    githubConnect: integrations.githubConnect,
    githubDeviceStart: integrations.githubDeviceStart,
    githubDisconnect: integrations.githubDisconnect,

    getProfile: profile.get,
    setProfile: profile.set,
    listApplications: async () => readApps().reverse(),

    async close() {
      radar.stop();
      routines.stop();
      integrations.close();
      preview.close();
      (await portal)?.close();
      await browser.close();
    },

    resolveFile,
  };
  return kairo;
}
export type Kairo = ReturnType<typeof createKairo>;
