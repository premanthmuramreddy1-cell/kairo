import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatVersions, createKairo, type KairoEvent } from '@kairo/core';
import { checkChatName, groupChats } from '../packages/ui/src/chats';
import { modelReply, tempDir, testCipher } from './helpers';
import { PDFDocument, StandardFonts } from 'pdf-lib';

type Kairo = ReturnType<typeof createKairo>;
const DAY = 24 * 60 * 60 * 1000;

// A fresh service with a Groq key and a model that answers from a queue of replies.
async function setup(fetchImpl?: typeof fetch) {
  const dataDir = tempDir();
  const outRoot = tempDir();
  const cipher = testCipher();
  const replies: string[] = [];
  const fetch = vi.fn(async () => modelReply({ content: replies.shift() ?? 'Done.' }));
  const kairo = createKairo({
    dataDir,
    outRoot,
    cipher,
    background: false,
    fetch: (fetchImpl ?? fetch) as typeof globalThis.fetch,
  });
  await kairo.setKey('groq', 'groq-key');
  return { kairo, dataDir, outRoot, cipher, replies };
}

// Resolves when the next run in this service finishes.
const finished = (kairo: Kairo) =>
  new Promise<void>((resolve) => {
    const off = kairo.onEvent((e: KairoEvent) => e.type === 'done' && (off(), resolve()));
  });

// Sends a message and waits for the reply to be saved.
async function say(kairo: Kairo, threadId: string | null, text: string, files: string[] = []) {
  const done = finished(kairo);
  const { threadId: id } = await kairo.send(threadId, text, false, files);
  await done;
  return id;
}

// Runs an action that starts a run (regenerate, editLast) and waits for it to finish.
async function again(kairo: Kairo, start: () => Promise<{ threadId: string }>) {
  const done = finished(kairo);
  const { threadId } = await start();
  await done;
  return threadId;
}

const texts = async (kairo: Kairo, id: string) =>
  (await kairo.getThread(id))!.messages.map((m) => m.text);

describe('chat basics: delete, undo and trash', () => {
  it('moves a chat, its files and its versions to trash, and Undo brings them back', async () => {
    const { kairo, dataDir, outRoot, replies } = await setup();
    replies.push('Noted.');
    const id = await say(kairo, null, 'Notes for trip');
    const folder = join(outRoot, `Notes for trip ${id}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'plan.txt'), 'v1');
    const store = chatVersions(join(dataDir, 'versions', id), folder);
    store.before(join(folder, 'plan.txt'));

    await kairo.deleteChat(id);
    expect(existsSync(folder)).toBe(false);
    expect(await kairo.getThread(id)).toBeNull();
    expect(await kairo.listThreads()).toEqual([]);

    await kairo.restoreChat(id);
    expect(existsSync(join(folder, 'plan.txt'))).toBe(true);
    expect((await kairo.getThread(id))?.title).toBe('Notes for trip');
    expect(await kairo.listVersions(id, 'plan.txt')).toHaveLength(1);
  });

  it('purges trash after 30 days, but keeps it before that', async () => {
    const { kairo, dataDir, outRoot, cipher, replies } = await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
      replies.push('A.', 'B.');
      const a = await say(kairo, null, 'Chat A');
      const b = await say(kairo, null, 'Chat B');
      await kairo.deleteChat(a);
      await kairo.deleteChat(b);

      vi.setSystemTime(new Date('2026-01-30T12:00:00Z')); // 29 days later
      const soon = createKairo({ dataDir, outRoot, cipher, background: false });
      await soon.restoreChat(a); // still in trash
      expect((await soon.getThread(a))?.title).toBe('Chat A');

      vi.setSystemTime(new Date('2026-02-02T12:00:00Z')); // 32 days after the delete
      const later = createKairo({ dataDir, outRoot, cipher, background: false });
      await expect(later.restoreChat(b)).rejects.toThrow('gone for good');
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses ids that are not chat ids', async () => {
    const { kairo } = await setup();
    await expect(kairo.deleteChat('../../etc')).rejects.toThrow('Unknown chat');
    await expect(kairo.restoreChat('../x')).rejects.toThrow('Unknown chat');
    await expect(kairo.renameChat('not-an-id', 'Name')).rejects.toThrow('Unknown chat');
    await expect(kairo.exportChat('..')).rejects.toThrow('Unknown chat');
  });

  it('stops a running task before deleting its chat, and keeps the stop as the last reply', async () => {
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_, reject) => {
          // Like real fetch: a request that starts already stopped fails at once.
          if (init?.signal?.aborted) return reject(new Error('aborted'));
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const { kairo } = await setup(hang as unknown as typeof fetch);
    const started = new Promise<void>((resolve) => {
      const off = kairo.onEvent((e) => e.type === 'start' && (off(), resolve()));
    });
    const { threadId } = await kairo.send(null, 'Long task', false);
    await started;
    await kairo.deleteChat(threadId);
    expect(await kairo.getThread(threadId)).toBeNull();
    await kairo.restoreChat(threadId);
    expect((await kairo.getThread(threadId))!.messages.at(-1)?.text).toBe('Stopped.');
  });
});

describe('chat basics: rename, pin, export', () => {
  it('rename keeps the output folder, file paths and versions working', async () => {
    const { kairo, dataDir, outRoot, replies } = await setup();
    replies.push('Hi.');
    const id = await say(kairo, null, 'Old name');
    const folder = join(outRoot, `Old name ${id}`);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'plan.txt');
    writeFileSync(file, 'v1');
    chatVersions(join(dataDir, 'versions', id), folder).before(file);

    await kairo.renameChat(id, '  New name  ');
    const thread = (await kairo.getThread(id))!;
    expect(thread.title).toBe('New name');
    expect(thread.folder).toBe(`Old name ${id}`);
    expect(existsSync(file)).toBe(true);
    expect(kairo.resolveFile(file)).toBe(file);
    expect(await kairo.listVersions(id, file)).toHaveLength(1);

    await expect(kairo.renameChat(id, '   ')).rejects.toThrow('1 to 80 characters');
    await expect(kairo.renameChat(id, 'x'.repeat(81))).rejects.toThrow('1 to 80 characters');
  });

  it('a rename and a pin made during a run survive the run saving its reply', async () => {
    let slow = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetch = vi.fn(async () => {
      if (slow) await gate;
      return modelReply({ content: 'Late.' });
    });
    const { kairo } = await setup(fetch as unknown as typeof globalThis.fetch);
    const id = await say(kairo, null, 'Old name');
    slow = true;
    const done = finished(kairo);
    await kairo.send(id, 'Second question', false);
    await kairo.renameChat(id, 'New name');
    await kairo.setChatPinned(id, true);
    release();
    await done;
    const thread = (await kairo.getThread(id))!;
    expect(thread.title).toBe('New name');
    expect(thread.pinned).toBe(true);
    expect(thread.messages.at(-1)?.text).toBe('Late.');
  });

  it('pinned chats come first, then date groups by last activity', () => {
    const at = (day: number, hour = 9) => new Date(2026, 0, day, hour).getTime();
    const now = at(10, 15);
    const threads = [
      { id: 'a', title: 'Old', updatedAt: at(1) },
      { id: 'b', title: 'Morning', updatedAt: at(10) },
      { id: 'c', title: 'Yesterday', updatedAt: at(9) },
      { id: 'd', title: 'Pinned old', updatedAt: at(2), pinned: true },
      { id: 'e', title: 'Last week', updatedAt: at(4) },
      { id: 'f', title: 'Afternoon', updatedAt: at(10, 14) },
    ];
    const { pinned, groups } = groupChats(threads, now);
    expect(pinned.map((t) => t.id)).toEqual(['d']);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday', 'Previous 7 days', 'Older']);
    const ids = (label: string) => groups.find((g) => g.label === label)!.items.map((t) => t.id);
    expect(ids('Today')).toEqual(['f', 'b']);
    expect(ids('Yesterday')).toEqual(['c']);
    expect(ids('Previous 7 days')).toEqual(['e']);
    expect(ids('Older')).toEqual(['a']);
    expect(DAY).toBe(86_400_000);
    expect(checkChatName('  ok ')).toBeNull();
    expect(checkChatName('   ')).toContain('1 to 80');
  });

  it('exports a clean Markdown copy through the export path', async () => {
    const { kairo, replies } = await setup();
    replies.push('Sure, here is the plan.');
    const id = await say(kairo, null, 'Plan my week');
    const file = await kairo.exportChat(id);
    expect(file.endsWith('.md')).toBe(true);
    const md = readFileSync(file, 'utf8');
    expect(md).toContain('# Plan my week');
    expect(md).toContain('## You');
    expect(md).toContain('Plan my week');
    expect(md).toContain('## Kairo');
    expect(md).toContain('Sure, here is the plan.');
    expect(await kairo.exportPath(file)).toBe(file);
    await kairo.releaseExport(file);
    expect(existsSync(file)).toBe(false);
  });
});

describe('chat basics: regenerate and edit the last question', () => {
  it('regenerate replaces only the last reply', async () => {
    const { kairo, replies } = await setup();
    replies.push('First answer.');
    const id = await say(kairo, null, 'Question one');
    replies.push('Second answer.');
    await say(kairo, id, 'Question two');
    replies.push('Second answer, retried.');
    await again(kairo, () => kairo.regenerate(id));
    expect(await texts(kairo, id)).toEqual([
      'Question one',
      'First answer.',
      'Question two',
      'Second answer, retried.',
    ]);
  });

  it('editLast drops what came after the question, keeps its files, and sends it again', async () => {
    const { kairo, outRoot, replies } = await setup();
    replies.push('A1.');
    const id = await say(kairo, null, 'Question one');
    replies.push('A2.');
    const staged = await kairo.addAttachment('notes.txt', Buffer.from('hello').toString('base64'));
    await say(kairo, id, 'Question two', [staged.id]);
    expect(existsSync(join(outRoot))).toBe(true);
    replies.push('Edited answer.');
    await again(kairo, () => kairo.editLast(id, 'Question two, edited'));
    const thread = (await kairo.getThread(id))!;
    expect(thread.messages.map((m) => m.text)).toEqual([
      'Question one',
      'A1.',
      'Question two, edited',
      'Edited answer.',
    ]);
    expect(thread.messages[2].attachments?.map((a) => a.name)).toEqual(['notes.txt']);
  });
});

describe('chat basics: the model gets the contents of attached files', () => {
  it("sends a PDF's text and an image's vision reading with the question", async () => {
    const bodies: any[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push({ url, body });
      const isVision = JSON.stringify(body).includes('image_url');
      return modelReply({ content: isVision ? 'Handwritten: F = ma' : 'Read both.' });
    });
    const { kairo } = await setup(fetch as unknown as typeof globalThis.fetch);
    await kairo.setKey('gemini', 'gemini-key');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage().drawText('Assignment 2 is due on Monday', { x: 40, y: 700, font, size: 12 });
    const pdf = await kairo.addAttachment('brief.pdf', Buffer.from(await doc.save()).toString('base64'));
    const img = await kairo.addAttachment('board.png', Buffer.from('PNGBYTES').toString('base64'));
    await say(kairo, null, 'What do these say?', [pdf.id, img.id]);
    const vision = bodies.find((b) => JSON.stringify(b.body).includes('image_url'));
    expect(vision.url).toContain('generativelanguage.googleapis.com');
    const chat = bodies.find((b) => b !== vision && JSON.stringify(b.body).includes('What do these say?'));
    const sent = JSON.stringify(chat.body.messages);
    expect(sent).toContain('Assignment 2 is due on Monday');
    expect(sent).toContain('Handwritten: F = ma');
  });
});

