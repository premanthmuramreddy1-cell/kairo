import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { createKairo, createRadar, type KairoEvent } from '@kairo/core';
import { modelReply, tempDir, testCipher } from './helpers';

const until = (kairo: ReturnType<typeof createKairo>, type: KairoEvent['type']) =>
  new Promise<KairoEvent>((resolve) => {
    const off = kairo.onEvent((e) => e.type === type && (off(), resolve(e)));
  });

describe('kairo service', () => {
  it('makes a deck end to end, switches to Groq when the Gemini key is revoked, and keeps the thread on disk', async () => {
    const dataDir = tempDir();
    const outRoot = tempDir();
    const cipher = testCipher();
    const deck = {
      title: 'Photosynthesis',
      slides: [
        { layout: 'title', title: 'Photosynthesis' },
        { layout: 'bullets', title: 'Basics', bullets: ['Light to sugar'] },
      ],
    };
    let groqStep = 0;
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('googleapis'))
        return new Response('{"error":"API key revoked"}', { status: 401 });
      return groqStep++ === 0
        ? modelReply({ calls: [['make_presentation', deck]] })
        : modelReply({ content: 'Your deck is ready.' });
    });
    const kairo = createKairo({
      dataDir,
      outRoot,
      cipher,
      fetch: fetch as typeof globalThis.fetch,
    });
    await kairo.setKey('gemini', 'revoked-key');
    await kairo.setKey('groq', 'groq-key');

    const events: KairoEvent[] = [];
    kairo.onEvent((e) => events.push(e));
    const done = until(kairo, 'done');
    const { threadId } = await kairo.send(null, 'Make a 2-slide PPT on photosynthesis');
    await done;

    expect(events.some((e) => e.type === 'error')).toBe(false); // the user never sees the Gemini failure
    expect(events.filter((e) => e.type === 'model').map((e: any) => e.provider)).toEqual([
      'groq',
      'groq',
    ]);
    const file = events.find((e) => e.type === 'file') as Extract<KairoEvent, { type: 'file' }>;
    expect(file.file.path.startsWith(join(outRoot, 'Make a 2-slide PPT on photosynthesis'))).toBe(
      true,
    );
    expect(kairo.resolveFile(file.file.path)).toBe(file.file.path);

    // "Close and reopen": a fresh service over the same folder sees the whole thread.
    const reopened = createKairo({
      dataDir,
      outRoot,
      cipher,
      fetch: fetch as typeof globalThis.fetch,
    });
    expect((await reopened.listThreads()).map((t) => t.id)).toEqual([threadId]);
    const thread = await reopened.getThread(threadId);
    expect(thread!.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(thread!.messages[1]).toMatchObject({
      text: 'Your deck is ready.',
      model: 'openai/gpt-oss-120b',
    });
    expect(thread!.messages[1].files).toHaveLength(1);
    expect(thread!.messages[1].steps!.map((s) => s.type)).toContain('tool:end');
  });

  it('never sends saved profile values to the model in ordinary chats', async () => {
    const bodies: string[] = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return modelReply({ content: 'Hello!' });
    });
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: fetch as typeof globalThis.fetch,
    });
    await kairo.setKey('groq', 'groq-key');
    const markers = {
      fullName: 'Zyxa Qorvanti',
      college: 'Plimsollmere Institute',
      email: 'zq7@example.test',
      address: '7 Wexbury Lane',
    };
    await kairo.setProfile(markers);
    for (const text of ['hi', 'Explain how tides work']) {
      const done = until(kairo, 'done');
      await kairo.send(null, text);
      await done;
    }
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    for (const b of bodies) for (const v of Object.values(markers)) expect(b).not.toContain(v);
  });

  it('lets only one of two simultaneous sends into a chat, and keeps both messages of the first', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetch = vi.fn(async () => (await gate, modelReply({ content: 'ok' })));
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: fetch as any,
    });
    await kairo.setKey('groq', 'k');
    release();
    let done = until(kairo, 'done');
    const { threadId } = await kairo.send(null, 'first');
    await done;
    done = until(kairo, 'done');
    const both = await Promise.allSettled([
      kairo.send(threadId, 'second'),
      kairo.send(threadId, 'third'),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(
      (both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message,
    ).toContain('Still working');
    await done;
    const texts = (await kairo.getThread(threadId))!.messages.map((m) => m.text);
    expect(texts).toHaveLength(4); // first, its reply, one of second/third, its reply
  });

  it('gives a reconnecting page every running task and what it showed so far', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetch = vi.fn(async () => (await gate, modelReply({ content: 'ok' })));
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: fetch as any,
    });
    await kairo.setKey('groq', 'k');
    const started = until(kairo, 'start');
    const { threadId, runId } = await kairo.send(null, 'hello');
    await started;
    const snap = kairo.snapshot() as Extract<KairoEvent, { type: 'snapshot' }>;
    expect(snap.runs).toHaveLength(1);
    expect(snap.runs[0]).toMatchObject({ runId, threadId });
    expect(snap.runs[0].steps[0]).toMatchObject({ type: 'start', runId });
    const done = until(kairo, 'done');
    release();
    await done;
    expect((kairo.snapshot() as any).runs).toEqual([]);
  });

  it('shows one plain error when no provider works, and saves it in the thread', async () => {
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: vi.fn() as any,
    });
    const err = until(kairo, 'error');
    const done = until(kairo, 'done');
    const { threadId } = await kairo.send(null, 'hello');
    expect(((await err) as any).message).toContain(
      'Add a free Gemini, Groq, OpenRouter or NVIDIA key',
    );
    await done;
    expect((await kairo.getThread(threadId))!.messages).toHaveLength(2);
  });

  it("writes a change to the user's file only after Approve, and records the decision on the card", async () => {
    const dir = join(homedir(), `kairo-approve-test-${Date.now()}`);
    mkdirSync(dir);
    try {
      const file = join(dir, 'app.py');
      writeFileSync(file, 'print(1/0)\n');
      let step = 0;
      const fetch = vi.fn(async () =>
        step++ === 0
          ? modelReply({
              calls: [['edit_code', { path: file, edits: [{ find: '1/0', replace: '1/1' }] }]],
            })
          : modelReply({ content: 'Approve the fix to stop the ZeroDivisionError.' }),
      );
      const kairo = createKairo({
        dataDir: tempDir(),
        outRoot: tempDir(),
        cipher: testCipher(),
        fetch: fetch as any,
      });
      await kairo.setKey('groq', 'k');
      const fileEvent = until(kairo, 'file');
      const done = until(kairo, 'done');
      const { threadId } = await kairo.send(null, 'fix my script');
      const card = ((await fileEvent) as Extract<KairoEvent, { type: 'file' }>).file;
      await done;

      expect(card).toMatchObject({ kind: 'edit', status: 'pending' });
      expect(readFileSync(file, 'utf8')).toBe('print(1/0)\n'); // nothing written before approval
      await kairo.applyEdit(card.editId);
      expect(readFileSync(file, 'utf8')).toBe('print(1/1)\n');
      const saved = (await kairo.getThread(threadId))!.messages[1].files![0];
      expect(saved).toMatchObject({ status: 'applied' });
      await expect(kairo.applyEdit(card.editId)).rejects.toThrow('expired'); // one approval, one write
    } finally {
      rmSync(dir, { recursive: true }); // only the folder this test made
    }
  });

  it('refuses to apply an approved edit if the file changed since the diff was shown', async () => {
    const dir = join(homedir(), `kairo-stale-test-${Date.now()}`);
    mkdirSync(dir);
    try {
      const file = join(dir, 'a.js');
      writeFileSync(file, 'let a = 1;\n');
      let step = 0;
      const fetch = vi.fn(async () =>
        step++ === 0
          ? modelReply({ calls: [['edit_code', { path: file, content: 'let a = 2;\n' }]] })
          : modelReply({ content: 'ok' }),
      );
      const kairo = createKairo({
        dataDir: tempDir(),
        outRoot: tempDir(),
        cipher: testCipher(),
        fetch: fetch as any,
      });
      await kairo.setKey('groq', 'k');
      const fileEvent = until(kairo, 'file');
      const done = until(kairo, 'done');
      await kairo.send(null, 'change it');
      const card = ((await fileEvent) as Extract<KairoEvent, { type: 'file' }>).file;
      await done;
      writeFileSync(file, 'let a = 99;\n'); // the user edited it meanwhile
      await expect(kairo.applyEdit(card.editId)).rejects.toThrow('changed since');
      expect(readFileSync(file, 'utf8')).toBe('let a = 99;\n');
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('exports a project folder as a zip and previews only its own pages', async () => {
    const outRoot = tempDir();
    const project = join(outRoot, 'Chat', 'Todo app');
    mkdirSync(join(project, '.runs'), { recursive: true });
    writeFileSync(join(project, 'index.html'), '<h1>hi</h1>');
    writeFileSync(join(project, '.runs', 'junk.txt'), 'x');
    const kairo = createKairo({ dataDir: tempDir(), outRoot, cipher: testCipher() });
    const zipPath = await kairo.exportPath(project);
    expect(zipPath.endsWith('Todo app.zip')).toBe(true);
    const zip = await JSZip.loadAsync(readFileSync(zipPath));
    expect(Object.keys(zip.files)).toEqual(['index.html']);
    const url = await kairo.previewUrl(join(project, 'index.html'));
    expect(await (await fetch(url)).text()).toBe('<h1>hi</h1>');
    await expect(kairo.previewUrl('/etc/hosts')).rejects.toThrow('not one Kairo made');
    expect(existsSync(project)).toBe(true);
    await kairo.close();
  });

  it('refuses symlinks that lead out of the output folder and removes the export zip once released', async () => {
    const outRoot = tempDir();
    const outside = tempDir();
    writeFileSync(join(outside, 'secret.txt'), 'x');
    const project = join(outRoot, 'Chat', 'Trip');
    mkdirSync(project, { recursive: true });
    symlinkSync(outside, join(project, 'notes'));
    symlinkSync(join(outside, 'secret.txt'), join(project, 'secret-link.txt'));
    const kairo = createKairo({ dataDir: tempDir(), outRoot, cipher: testCipher() });
    expect(() => kairo.resolveFile(join(project, 'notes'))).toThrow('not one Kairo made');
    expect(() => kairo.resolveFile(join(project, 'secret-link.txt'))).toThrow('not one Kairo made');
    const zipPath = await kairo.exportPath(project);
    expect(existsSync(zipPath)).toBe(true);
    await kairo.releaseExport(zipPath);
    expect(existsSync(zipPath)).toBe(false);
    await kairo.close();
  });

  it('validates input and refuses files outside the output folder', async () => {
    const kairo = createKairo({ dataDir: tempDir(), outRoot: tempDir(), cipher: testCipher() });
    await expect(kairo.send(null, '   ')).rejects.toThrow('Type a message');
    await expect(kairo.send('../../etc/passwd', 'hi')).rejects.toThrow('Unknown thread');
    expect(() => kairo.resolveFile('/etc/passwd')).toThrow('not one Kairo made');
  });

  it('gives two chats with the same opening prompt separate output folders', async () => {
    const deck = {
      title: 'Photosynthesis',
      slides: [{ layout: 'title', title: 'Photosynthesis' }],
    };
    let step = 0;
    const fetch = vi.fn(async () =>
      step++ % 2 === 0
        ? modelReply({ calls: [['make_presentation', deck]] })
        : modelReply({ content: 'Your deck is ready.' }),
    );
    const outRoot = tempDir();
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot,
      cipher: testCipher(),
      fetch: fetch as any,
    });
    await kairo.setKey('groq', 'groq-key');
    const paths: string[] = [];
    kairo.onEvent(
      (e) =>
        e.type === 'file' && paths.push((e as Extract<KairoEvent, { type: 'file' }>).file.path),
    );
    for (let run = 0; run < 2; run++) {
      const done = until(kairo, 'done');
      await kairo.send(null, 'Make a 2-slide PPT on photosynthesis');
      await done;
    }
    expect(paths).toHaveLength(2);
    expect(dirname(paths[0])).not.toBe(dirname(paths[1]));
    expect(paths[1].startsWith(join(outRoot, 'Make a 2-slide PPT on photosynthesis'))).toBe(true);
    await kairo.close();
  });
});

describe('kairo service: forms', () => {
  it("pauses a run for the user's submit approval, keeps the profile and tracker, and never saves screenshots", async () => {
    let step = 0;
    const replies = [
      modelReply({ calls: [['browser_open', { url: 'demo:microsoft' }]] }),
      modelReply({ calls: [['browser_submit', { id: 'k5' }]] }),
      modelReply({ content: 'Sent with your approval.' }),
    ];
    const fetch = vi.fn(async () => replies[step++]);
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch: fetch as any,
      headlessBrowser: true,
    });
    try {
      await kairo.setKey('groq', 'groq-key');
      expect(await kairo.setProfile({ email: 'asha@example.com' })).toEqual({
        email: 'asha@example.com',
      });
      expect(await kairo.getProfile()).toEqual({ email: 'asha@example.com' });
      expect(await kairo.listApplications()).toEqual([]);
      await expect(kairo.answerWait('nope', 'approved')).rejects.toThrow('already finished');

      const wait = until(kairo, 'wait');
      const done = until(kairo, 'done');
      const { threadId } = await kairo.send(null, 'Fill the sample Microsoft form');
      const w = (await wait) as Extract<KairoEvent, { type: 'wait' }>;
      expect(w.kind).toBe('submit');
      expect(kairo.waitKind(w.id)).toBe('submit');
      await kairo.answerWait(w.id, 'approved');
      await done;

      const reply = (await kairo.getThread(threadId))!.messages[1];
      expect(reply.text).toBe('Sent with your approval.');
      const types = reply.steps!.map((s) => s.type);
      expect(types).toEqual(expect.arrayContaining(['form', 'wait', 'wait:end']));
      expect(types).not.toContain('screenshot');
    } finally {
      await kairo.close();
    }
  }, 60_000);

  it('keeps a due reminder until a window subscribes, then alerts once', async () => {
    const dataDir = tempDir();
    const cipher = testCipher();
    const base = Date.now() - 3_600_000;
    // Written while no window existed: the service's own radar would be the one to fire it.
    await createRadar({
      file: join(dataDir, 'radar.enc'),
      cipher,
      alert: () => false,
      now: () => base,
    }).addReminder('Submit the form', base + 60_000);
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher, background: false });
    expect((await kairo.listRadar()).reminders).toHaveLength(1);
    const alerts: KairoEvent[] = [];
    kairo.onEvent((e) => {
      if (e.type !== 'alert') return;
      alerts.push(e);
      return true; // delivered
    });
    await vi.waitFor(async () => expect((await kairo.listRadar()).reminders).toEqual([]));
    expect(alerts.map((e: any) => e.body)).toEqual(['Submit the form']);
    await kairo.close();
  });
  it('keeps a due reminder when no listener takes it, and a listener that returns nothing does not count', async () => {
    const dataDir = tempDir();
    const cipher = testCipher();
    const base = Date.now() - 3_600_000;
    await createRadar({
      file: join(dataDir, 'radar.enc'),
      cipher,
      alert: () => false,
      now: () => base,
    }).addReminder('Pay the fee', base + 60_000);
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher }); // background radar on, no UI yet
    await vi.waitFor(async () => expect((await kairo.listRadar()).reminders).toHaveLength(1));
    const seen: KairoEvent[] = [];
    const off = kairo.onEvent((e) => {
      if (e.type === 'alert') seen.push(e); // returns undefined: heard, not delivered
    });
    await vi.waitFor(() => expect(seen).toHaveLength(1)); // the tick reached the listener
    expect((await kairo.listRadar()).reminders).toHaveLength(1);
    off();
    kairo.onEvent((e) => e.type === 'alert' || undefined); // a real window now
    await vi.waitFor(async () => expect((await kairo.listRadar()).reminders).toEqual([]));
    await kairo.close();
  });
});

describe('kairo service: erasure, export scope and routine outcomes', () => {
  const until2 = (kairo: ReturnType<typeof createKairo>, type: KairoEvent['type']) =>
    new Promise<KairoEvent>((resolve) => {
      const off = kairo.onEvent((e) => e.type === type && (off(), resolve(e)));
    });

  it('exports and erases only the chat folders this store owns in the shared output root', async () => {
    const dataDir = tempDir();
    const outRoot = tempDir();
    const cipher = testCipher();
    const fetch = vi.fn(async () => modelReply({ content: 'Hello.' }));
    const kairo = createKairo({
      dataDir,
      outRoot,
      cipher,
      fetch: fetch as typeof globalThis.fetch,
      background: false,
    });
    await kairo.setKey('groq', 'groq-key');
    const done = until2(kairo, 'done');
    const { threadId } = await kairo.send(null, 'Say hello');
    await done;

    const own = `Say hello ${threadId}`;
    mkdirSync(join(outRoot, own), { recursive: true });
    writeFileSync(join(outRoot, own, 'mine.txt'), 'mine');
    mkdirSync(join(outRoot, 'Other shell chat'), { recursive: true });
    writeFileSync(join(outRoot, 'Other shell chat', 'theirs.txt'), 'theirs');

    const zip = await JSZip.loadAsync(await kairo.exportEverything());
    const names = Object.keys(zip.files);
    expect(names).toContain(`files/${own}/mine.txt`);
    expect(names.some((n) => n.includes('Other shell chat'))).toBe(false);

    await kairo.deleteEverything();
    expect(existsSync(join(outRoot, own))).toBe(false);
    expect(readFileSync(join(outRoot, 'Other shell chat', 'theirs.txt'), 'utf8')).toBe('theirs');
  });

  it('erasing everything removes routines, form templates and the browser profile, and nothing comes back', async () => {
    const dataDir = tempDir();
    const outRoot = tempDir();
    const cipher = testCipher();
    let call = 0;
    const fetch = vi.fn(async () =>
      call++ === 0
        ? modelReply({
            calls: [['routine_add', { task: 'Check my notices', when: 'every day at 8am' }]],
          })
        : modelReply({ content: 'Routine set.' }),
    );
    const kairo = createKairo({
      dataDir,
      outRoot,
      cipher,
      fetch: fetch as typeof globalThis.fetch,
      background: false,
    });
    await kairo.setKey('groq', 'groq-key');
    kairo.onEvent((e) => {
      if (e.type === 'wait') void kairo.answerWait((e as any).id, 'approved');
    });
    const done = until2(kairo, 'done');
    await kairo.send(null, 'Remind me every day');
    await done;
    expect(await kairo.listRoutines()).toHaveLength(1);

    mkdirSync(join(dataDir, 'browser', 'Default'), { recursive: true });
    writeFileSync(join(dataDir, 'browser', 'Default', 'Cookies'), 'x');
    writeFileSync(join(dataDir, 'form-templates.enc'), await cipher.encrypt('{}'));

    await kairo.deleteEverything();
    expect(await kairo.listRoutines()).toEqual([]);
    expect(existsSync(join(dataDir, 'browser'))).toBe(false);
    expect(existsSync(join(dataDir, 'form-templates.enc'))).toBe(false);
    expect(await kairo.listThreads()).toEqual([]);
  });

  it('a routine whose run fails is recorded as failed and never reports Routine ran', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 4, 7, 0));
      let call = 0;
      const fetch = vi.fn(async () => {
        const n = call++;
        if (n === 0)
          return modelReply({
            calls: [['routine_add', { task: 'Check notices', when: 'every 2 hours' }]],
          });
        if (n === 1) return modelReply({ content: 'Routine set.' });
        return new Response('{"error":"provider down"}', { status: 500 });
      });
      const kairo = createKairo({
        dataDir: tempDir(),
        outRoot: tempDir(),
        cipher: testCipher(),
        fetch: fetch as typeof globalThis.fetch,
        background: false,
      });
      await kairo.setKey('groq', 'groq-key');
      const alerts: string[] = [];
      kairo.onEvent((e) => {
        if (e.type === 'wait') void kairo.answerWait((e as any).id, 'approved');
        if (e.type === 'alert') alerts.push((e as any).title);
        return true;
      });
      const done = until2(kairo, 'done');
      await kairo.send(null, 'Check notices every 2 hours');
      await done;

      vi.setSystemTime(new Date(2026, 11, 4, 9, 30));
      kairo.onEvent(() => {}); // a listener opening triggers the routine check
      await vi.waitFor(async () => expect((await kairo.listRoutines())[0].failures).toBe(1), {
        timeout: 20_000,
      });
      expect(alerts).not.toContain('Routine ran');
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);
});
