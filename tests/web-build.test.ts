import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildWeb, checkWeb, createRouter, fenced, GAME_KIT, siteFiles, webKind, type ChatMessage, type Router } from '@kairo/core';
import { toolCtx } from './helpers';

const reply = (content: string) => ({ message: { role: 'assistant' as const, content }, provider: 'groq' as const, model: 'm' });
const game = 'NAME: Comet Run\n```js\nKit.game({ title: "Comet Run", update(g) {}, draw(g, ctx) {} });\n```';

describe('what counts as a web build', () => {
  it.each([
    ['make a super mario game', 'game'],
    ['build a website for my cafe', 'site'],
    ['make a todo app', 'app'],
  ])('%s → %s', (text, kind) => expect(webKind(text)).toBe(kind));
  it.each(['write a python snake game', 'build a react app', 'make a ppt on tides', 'what is a hash table?'])(
    'leaves "%s" to the usual path',
    (text) => expect(webKind(text)).toBeUndefined(),
  );
  it('never takes code from a block that was cut off', () => {
    expect(fenced('```js\nlet a = 1;\n```', 'js')).toBe('let a = 1;');
    expect(fenced('```js\nlet a = 1;', 'js')).toBeUndefined();
  });
});

describe('the shipped engine and design system', () => {
  it('parses', () => expect(() => new Script(GAME_KIT)).not.toThrow());
  it('has every helper the writing model is told about', () => {
    for (const name of ['rand', 'randInt', 'chance', 'lerp', 'angle', 'hsl', 'pick', 'clamp', 'overlap', 'dist', 'rect', 'circle', 'glow', 'text', 'gradient', 'backdrop'])
      expect(GAME_KIT).toMatch(new RegExp(`\\b${name}(:|\\()`));
  });
  it('builds a site that passes the page check and escapes what the model wrote', () => {
    const files = siteFiles({ brand: '<script>x</script>', theme: 'ocean', hero: { headline: 'Hello there', sub: 'A "site"', image: { url: 'javascript:alert(1)' } }, features: { items: [{ title: 'One', text: 'Two' }] }, faq: [{ q: 'Q', a: 'A' }] });
    expect(checkWeb(files)).toEqual([]);
    expect(files[0].content).not.toContain('<script>x');
    expect(files[0].content).not.toContain('javascript:alert');
  });
});

describe('building a game', () => {
  const run = async (replies: string[], testPage?: (f: string) => Promise<string[]>) => {
    // The second designer answers beside the builder and takes none of the builder's replies.
    const chat = vi.fn(async (o: { messages: { content: string }[] }) => reply(o.messages[0].content.includes('"ideas"') ? '{"ideas":["Add a power-up"]}' : (replies.shift() ?? '')));
    const { ctx } = toolCtx({ testPage });
    const built = await buildWeb({ kind: 'game', request: 'make a comet game', router: { chat } as unknown as Router, ctx, emit: () => {} });
    return { built, chat };
  };

  it('writes the engine, the page and the game, then asks once for a polish', async () => {
    const { built, chat } = await run([game]);
    const dir = built!.result.file!.path;
    expect(['index.html', 'kit.js', 'game.js'].every((f) => existsSync(join(dir, f)))).toBe(true);
    expect(chat).toHaveBeenCalledTimes(3); // written, ideas beside it, polished with them
    expect(chat.mock.calls.some(([o]) => o.messages.at(-1)!.content.includes('Add a power-up'))).toBe(true);
  });

  it('asks again when the reply holds no usable game', async () => {
    const { built, chat } = await run(['sorry, no', game]);
    expect(built).toBeDefined();
    expect(chat).toHaveBeenCalledTimes(4);
  });

  it('runs the game and repairs it once when it throws', async () => {
    const errors = [['ReferenceError: speed is not defined'], []];
    const { built, chat } = await run([game, game.replace('update(g) {}', 'update(g) { g.add(1) }')], async () => errors.shift() ?? []);
    expect(chat).toHaveBeenCalledTimes(4); // written, ideas, repaired, then offered a polish
    expect(readFileSync(join(built!.result.file!.path, 'game.js'), 'utf8')).toContain('g.add(1)');
    expect(built!.note).not.toContain('still reports');
  });

  it('says it made an original game when a famous one is named', async () => {
    const chat = vi.fn(async () => reply(game));
    const { ctx } = toolCtx();
    const built = await buildWeb({ kind: 'game', request: 'make a super mario game', router: { chat } as unknown as Router, ctx, emit: () => {} });
    expect(built!.note).toContain('original game');
  });
});

describe('Gemini tool history', () => {
  it('sends a signature to Gemini for calls made elsewhere, and none to others', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] })));
    const history: ChatMessage[] = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'f', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: '1', content: 'done' },
    ];
    for (const provider of ['gemini', 'groq']) {
      await createRouter({ getKey: async (p) => (p === provider ? 'k' : undefined), fetch }).chat({ messages: history, tier: 'smart' });
    }
    const [gemini, groq] = fetch.mock.calls.map((c) => JSON.parse(String(c[1]!.body)).messages[1].tool_calls[0]);
    expect(gemini.extra_content.google.thought_signature).toBeTruthy();
    expect(groq.extra_content).toBeUndefined();
  });
});

describe('a build with a login, or a second version', () => {
  const app = 'NAME: Study Hub\n```html\n<main><h1 id="hi">Hub</h1></main>\n```\n```css\nbody{color:#000}\n```\n```js\nKairo.auth({ title: "Study Hub", onIn(u) { document.getElementById("hi").textContent = u.name; } });\n```';
  it('writes the four files into one folder', async () => {
    const chat = vi.fn(async (o: { messages: { content: string }[] }) => reply(o.messages[0].content.includes('"ideas"') ? '{"ideas":["x"]}' : app));
    const { ctx } = toolCtx();
    const built = await buildWeb({ kind: 'app', request: 'build an app with login for my study group', router: { chat } as unknown as Router, ctx, emit: () => {} });
    const dir = built!.result.file!.path;
    expect(['index.html', 'app.js', 'auth.js', 'style.css'].every((f) => existsSync(join(dir, f)))).toBe(true);
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('auth.js');
    // the polish rewrote this folder rather than making another
    expect(readdirSync(ctx.outDir).filter((f) => !f.startsWith('.'))).toEqual(['Study Hub']);
  });
});
