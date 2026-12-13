import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildWeb, checkKeys, isChange, loadRecipe, recompose, reviseWeb, type Router } from '@kairo/core';
import { toolCtx } from './helpers';

const reply = (content: string) => ({ message: { role: 'assistant' as const, content }, provider: 'groq' as const, model: 'm' });
const game = (speed: number) => `NAME: Comet Run\n\`\`\`js\nconst speed = ${speed};\nKit.game({ title: "Comet Run", update() {}, draw() {} });\n\`\`\``;
const router = (text: string) => ({ chat: vi.fn(async () => reply(text)) }) as unknown as Router;

describe('telling a change from a new request', () => {
  it.each(['make the enemies faster', 'add a second level', 'change slide 3 to a timeline', 'the jump is broken', 'use a sunset theme'])(
    'reads "%s" as a change',
    (text) => expect(isChange(text)).toBe(true),
  );
  it.each(['make a ppt on tides', 'build another game', 'what is a timeline?', 'hello'])('reads "%s" as something else', (text) =>
    expect(isChange(text)).toBe(false),
  );
});

describe('changing a game Kairo made', () => {
  const made = async (testPage?: (f: string) => Promise<string[]>) => {
    const { ctx } = toolCtx({ testPage });
    await buildWeb({ kind: 'game', request: 'make a comet game', router: router(game(1)), ctx, emit: () => {} });
    const recipe = loadRecipe(ctx.outDir) as { kind: 'game'; name: string; dir: string };
    return { ctx, recipe };
  };

  it('updates the same project', async () => {
    const { ctx, recipe } = await made();
    const out = await reviseWeb({ recipe, request: 'make it faster', router: router(game(9)), ctx, emit: () => {} });
    expect(out!.result.file!.path).toBe(recipe.dir);
    expect(readFileSync(join(recipe.dir, 'game.js'), 'utf8')).toContain('speed = 9');
    expect(existsSync(`${recipe.dir} (2)`)).toBe(false);
  });

  it('keeps the old version when the new one does not run', async () => {
    let calls = 0;
    const { ctx, recipe } = await made(async () => (calls++ ? ['ReferenceError: boom'] : []));
    const out = await reviseWeb({ recipe, request: 'make it faster', router: router(game(9)), ctx, emit: () => {} });
    expect(out!.note).toContain('as it was');
    expect(readFileSync(join(recipe.dir, 'game.js'), 'utf8')).toContain('speed = 1');
  });
});

describe('changing a deck Kairo made', () => {
  it('returns the whole recipe with the change applied', async () => {
    const args = { title: 'Tides', theme: 'ocean', slides: [{ layout: 'title', title: 'Tides' }], sources: ['a'] };
    const next = await recompose({ kind: 'deck', args, request: 'use sunset', router: router('{"title":"Tides","theme":"sunset","slides":[{"layout":"title","title":"Tides"}]}'), emit: () => {} });
    expect(next).toMatchObject({ theme: 'sunset', sources: ['a'] });
  });
});

describe('checking saved keys', () => {
  it('says which work, which are rejected and which are over their limit, without running a model', async () => {
    const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      new Response('{}', { status: String(url).includes('groq') ? 200 : String(url).includes('google') ? 429 : 401 }),
    );
    const out = await checkKeys(async (p) => ({ groq: 'a', gemini: 'b', openrouter: 'c' })[p as 'groq'], fetch);
    expect(out.map((o) => [o.provider, o.state])).toEqual([
      ['gemini', 'busy'],
      ['groq', 'working'],
      ['openrouter', 'rejected'],
    ]);
    expect(fetch.mock.calls.every((c) => !String(c[0]).includes('chat/completions'))).toBe(true);
  });
});
