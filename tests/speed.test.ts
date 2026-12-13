import { describe, expect, it, vi } from 'vitest';
import {
  createRouter,
  asksForFile,
  grounded,
  compose,
  parseJson,
  relevant,
  tidy,
  researchTopic,
  checkWeb,
  deckGaps,
  pdfHtml,
  THEMES,
  understand,
  readStream,
  repairSlide,
  withSpare,
  runAgent,
  selectTools,
  systemPrompt,
  TOOLS,
  type ChatMessage,
  type Router,
  type Tool,
} from '@kairo/core';

const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
const reply = () =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
const keys = (only: Record<string, string>) => async (p: string) => only[p];
const bodies = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls
    .filter((c) => (c[1] as RequestInit | undefined)?.body)
    .map((c) => ({ url: String(c[0]), ...JSON.parse(String((c[1] as RequestInit).body)) }));
const names = (request: string, history: ChatMessage[] = []) =>
  selectTools(TOOLS, request, history).map((t) => t.name);

describe('a rejected key', () => {
  it('is asked once, then skipped for every model, and named in the error', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{}', { status: 401 }));
    const router = createRouter({ getKey: keys({ groq: 'gsk_dead1234' }), fetch });
    for (const _ of [1, 2])
      await expect(router.chat({ messages: msgs, tier: 'smart' })).rejects.toThrow(/groq key …1234 was rejected/);
    expect(bodies(fetch)).toHaveLength(1);
  });

  it('is tried again once the user replaces it', async () => {
    let key = 'old';
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      (init?.headers as Record<string, string> | undefined)?.authorization === 'Bearer new'
        ? reply()
        : new Response('{}', { status: 401 }),
    );
    const router = createRouter({ getKey: async (p) => (p === 'groq' ? key : undefined), fetch });
    await expect(router.chat({ messages: msgs, tier: 'smart' })).rejects.toThrow(/rejected/);
    key = 'new';
    await expect(router.chat({ messages: msgs, tier: 'smart' })).resolves.toMatchObject({ provider: 'groq' });
  });
});

describe('free limits', () => {
  const both = keys({ groq: 'g', gemini: 'm' });

  it('shares new requests between providers, and keeps one task on one provider', async () => {
    const router = createRouter({ getKey: both, fetch: vi.fn(async () => reply()) });
    const ask = async (prefer?: 'groq') => (await router.chat({ messages: msgs, tier: 'smart', prefer })).provider;
    expect([await ask(), await ask(), await ask()]).toEqual(['groq', 'gemini', 'groq']);
    expect([await ask('groq'), await ask('groq')]).toEqual(['groq', 'groq']);
  });

  it('sends a request too big for Groq to another provider without spending a Groq call', async () => {
    const fetch = vi.fn(async () => reply());
    const router = createRouter({ getKey: both, fetch });
    const big: ChatMessage[] = [{ role: 'user', content: 'x'.repeat(28_000) }];
    await expect(router.chat({ messages: big, tier: 'smart' })).resolves.toMatchObject({ provider: 'gemini' });
    expect(bodies(fetch).filter((b) => b.url.includes('groq'))).toHaveLength(0);
  });

  it('still asks Groq for a big request when nobody else can answer', async () => {
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('googleapis')) return new Response('{}', { status: 401 });
      if (String(url).includes('11434')) throw new Error('no local model');
      return reply();
    });
    const router = createRouter({ getKey: both, fetch });
    const big: ChatMessage[] = [{ role: 'user', content: 'x'.repeat(28_000) }];
    await expect(router.chat({ messages: big, tier: 'smart' })).resolves.toMatchObject({ provider: 'groq' });
  });
});

describe('small requests', () => {
  it('keeps a plain question light enough for the free limits', () => {
    const picked = selectTools(TOOLS, 'what is a hash table?', []);
    const sent = new Set(picked.map((t) => t.name));
    const prompt = systemPrompt(new Date(), 'darwin', [], [], [], sent);
    const tokens = (JSON.stringify(picked.map((t) => [t.name, t.description, t.parameters])).length + prompt.length) / 4;
    expect(tokens).toBeLessThan(3_500);
    expect(sent.has('web_search')).toBe(true);
    expect(sent.has('make_presentation')).toBe(false);
    expect(prompt).not.toContain('Filling forms');
    expect(prompt).toContain('Also worth knowing');
  });

  it.each([
    ['make a deck about tides', 'make_presentation'],
    ['remind me to submit the lab on friday', 'set_reminder'],
    ['open my downloads folder', 'open_on_computer'],
    ['what did I get on whatsapp today?', 'whatsapp_inbox'],
    ['what is in my sales.csv?', 'analyze_data'],
  ])('keeps the tool that "%s" needs', (request, tool) => {
    expect(names(request)).toContain(tool);
  });

  it('keeps every everyday tool for a follow-up, which may accept an offer', () => {
    const history: ChatMessage[] = [{ role: 'assistant', content: 'Shall I make the deck?' }];
    expect(names('ok', history)).toContain('make_presentation');
  });
});

describe('live thinking', () => {
  it('reports reasoning as it streams, apart from the answer', async () => {
    const events = [
      { choices: [{ delta: { reasoning: 'First, ' } }] },
      { choices: [{ delta: { reasoning: 'then.' } }] },
      { choices: [{ delta: { content: 'Answer' } }] },
    ];
    const stream = new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')).body!;
    const thoughts: string[] = [];
    const { message } = await readStream(stream, () => {}, () => {}, undefined, (t) => thoughts.push(t));
    expect(thoughts).toEqual(['First, ', 'First, then.']);
    expect(message.content).toBe('Answer');
  });
});

describe('the time limit', () => {
  const time = { budgetMs: 200, wrapUpMs: 50 };
  const run = (router: Partial<Router>, tools: Tool[] = [], extra = {}) => {
    const events: any[] = [];
    const done = runAgent({
      request: 'hello there, how does this work?',
      history: [],
      router: router as Router,
      tools,
      ctx: { outDir: '.', fetch, ...extra },
      emit: (e) => events.push(e),
      time,
    });
    return { done, events };
  };
  const hang = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));

  it('shows what had streamed when time runs out', async () => {
    const { done } = run({ chat: async ({ onText, signal }) => (onText?.('Half an answer'), hang(signal)) });
    await expect(done).resolves.toMatchObject({ text: expect.stringMatching(/^Half an answer[\s\S]*limit/) });
  });

  it('stops looking things up once it is time to wrap up', async () => {
    const offered: string[][] = [];
    let step = 0;
    const search: Tool = {
      name: 'web_search',
      description: 'search',
      parameters: { type: 'object', properties: {} },
      label: () => 'search',
      run: async () => (await new Promise((r) => setTimeout(r, 80)), { content: 'found' }),
    };
    const { done } = run(
      {
        chat: async ({ tools }) => {
          offered.push((tools ?? []).map((t) => t.function.name));
          const message = step++
            ? { role: 'assistant' as const, content: 'Answer' }
            : { role: 'assistant' as const, content: null, tool_calls: [{ id: '1', type: 'function' as const, function: { name: 'web_search', arguments: '{}' } }] };
          return { message, provider: 'groq', model: 'm' };
        },
      },
      [search],
    );
    await expect(done).resolves.toMatchObject({ text: 'Answer' });
    expect(offered).toEqual([['web_search'], []]);
  });

  it('ends on time even when a step never notices the limit', async () => {
    const stuck: Tool = {
      name: 'find_files',
      description: 'find',
      parameters: { type: 'object', properties: {} },
      label: () => 'find',
      run: () => new Promise<never>(() => {}), // ignores the signal and never returns
    };
    const { done, events } = run(
      {
        chat: async () => ({
          message: { role: 'assistant' as const, content: null, tool_calls: [{ id: '1', type: 'function' as const, function: { name: 'find_files', arguments: '{}' } }] },
          provider: 'nvidia',
          model: 'm',
        }),
      },
      [stuck],
    );
    await expect(done).resolves.toMatchObject({ text: expect.stringContaining('limit') });
    expect(events.at(-1)).toMatchObject({ type: 'final' });
  });

  it('does not count the time the user takes to approve', async () => {
    let step = 0;
    const ask: Tool = {
      name: 'routine_add',
      description: 'add',
      parameters: { type: 'object', properties: {} },
      label: () => 'add',
      run: async (_args, ctx) => ({ content: await ctx.confirm!({} as never) }),
    };
    const { done } = run(
      {
        chat: async () => ({
          message: step++
            ? { role: 'assistant' as const, content: 'Added' }
            : { role: 'assistant' as const, content: null, tool_calls: [{ id: '1', type: 'function' as const, function: { name: 'routine_add', arguments: '{}' } }] },
          provider: 'groq',
          model: 'm',
        }),
      },
      [ask],
      { confirm: async () => (await new Promise((r) => setTimeout(r, 400)), 'approved') },
    );
    await expect(done).resolves.toMatchObject({ text: 'Added' });
  });
});

describe('files arrive inside the limit', () => {
  const call = (name: string, args = '{}') => ({
    message: { role: 'assistant' as const, content: null, tool_calls: [{ id: '1', type: 'function' as const, function: { name, arguments: args } }] },
    provider: 'groq' as const,
    model: 'm',
  });
  const spec = (name: string) => ({ type: 'function' as const, function: { name, description: '', parameters: {} } });
  const request = { messages: msgs, tools: [spec('make_presentation')], tier: 'smart' as const };
  const clock = () => {
    const from = Date.now();
    return () => Date.now() - from;
  };
  // The strong model answers after `fullMs`, the fast one after `spareMs`.
  const router = (fullMs: number, spareMs: number, spareArgs = '{"v":"short"}') => {
    const chat = vi.fn(
      ({ lane, signal }: Parameters<Router['chat']>[0]) =>
        new Promise<Awaited<ReturnType<Router['chat']>>>((done, fail) => {
          const t = setTimeout(
            () => done(call('make_presentation', lane ? spareArgs : '{"v":"full"}')),
            lane ? spareMs : fullMs,
          );
          signal?.addEventListener('abort', () => (clearTimeout(t), fail(signal.reason)));
        }),
    );
    return { chat } as unknown as Router & { chat: typeof chat };
  };
  const got = async (r: Router) =>
    (await withSpare(r, request, clock(), { startAt: 40, holdUntil: 150 })).message.tool_calls![0].function.arguments;

  it('asks only the strong model when it is quick', async () => {
    const r = router(10, 10);
    expect(await got(r)).toBe('{"v":"full"}');
    expect(r.chat).toHaveBeenCalledTimes(1);
  });
  it('still prefers the full file when it lands before the hold time', async () => {
    expect(await got(router(100, 10))).toBe('{"v":"full"}');
  });
  it('uses the second model when the first is far too slow', async () => {
    expect(await got(router(5_000, 10))).toBe('{"v":"short"}');
  });
  it('ignores a compact file that was cut off', async () => {
    expect(await got(router(200, 10, '{"v":'))).toBe('{"v":"full"}');
  });

  it('never swaps out an answer that is already streaming into the chat', async () => {
    const chat = vi.fn(async ({ lane, onText }: Parameters<Router['chat']>[0]) => {
      if (lane) return call('make_presentation', '{"v":"short"}');
      onText?.('def reverse(');
      await new Promise((r) => setTimeout(r, 250));
      return { message: { role: 'assistant' as const, content: 'the code' }, provider: 'groq' as const, model: 'm' };
    });
    const reply = await withSpare({ chat } as unknown as Router, request, clock(), { startAt: 40, holdUntil: 150 });
    expect(reply.message.content).toBe('the code');
  });

  it.each(['make a ppt on black holes', 'ppt on tides', 'i need a website for my cafe', 'create a pdf about DNA'])(
    'treats "%s" as a file to deliver',
    (text) => expect(asksForFile(text)).toBe(true),
  );
  it.each(['what is a pdf?', 'fix the bug in my website', 'explain how to make a website'])(
    'does not treat "%s" as one',
    (text) => expect(asksForFile(text)).toBe(false),
  );

  it('repairs a slide instead of refusing the deck', () => {
    const [fixed] = repairSlide({ layout: 'two-column', title: 'T', left: ['only one side'] } as never);
    expect(fixed).toMatchObject({ layout: 'bullets', bullets: ['only one side'] });
  });

  it('splits an overfull slide rather than dropping points', () => {
    const points = Array.from({ length: 8 }, (_, i) => `point ${i} ${'detail '.repeat(i === 0 ? 40 : 1)}`.trim());
    const pages = repairSlide({ layout: 'bullets', title: 'T', bullets: points } as never);
    expect(pages.length).toBeGreaterThan(1);
    const words = pages.flatMap((p) => p.bullets ?? []).join(' ');
    expect(words.split(/\s+/)).toEqual(points.join(' ').split(/\s+/));
  });
});

describe('understanding while typing', () => {
  it.each([
    ['make a ppt on tides', 'make a slide deck'],
    ['create a ppt and a pdf on tides', 'make a slide deck and a PDF'],
    ['build a snake game', 'build it as code'],
    ['latest news on AI', 'research it with sources'],
    ['hi', null],
  ])('reads "%s"', (text, label) => expect(understand(text)).toBe(label));

  it('writes two files side by side, not one after the other', async () => {
    let running = 0;
    let most = 0;
    const events: any[] = [];
    const file = (name: string): Tool => ({
      name,
      description: name,
      parameters: { type: 'object', properties: {} },
      label: () => name,
      run: async () => ({ content: 'saved', file: { name, path: name, kind: 'pdf', size: 1, summary: '1 page' } }),
    });
    let asked = 0;
    const chat = async ({ tools }: Parameters<Router['chat']>[0]) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 30));
      running--;
      const call = ++asked <= 2;
      return {
        message: call
          ? { role: 'assistant' as const, content: null, tool_calls: [{ id: 'a', type: 'function' as const, function: { name: tools![0].function.name, arguments: '{}' } }] }
          : { role: 'assistant' as const, content: 'Both are ready.' },
        provider: 'groq' as const,
        model: 'm',
      };
    };
    const result = await runAgent({
      request: 'make a ppt and a pdf on tides',
      history: [],
      router: { chat } as unknown as Router,
      tools: [file('make_presentation'), file('make_pdf')],
      ctx: { outDir: '.', fetch },
      emit: (e) => events.push(e),
    });
    expect(most).toBe(2);
    expect(result.files.map((f) => f.name)).toEqual(['make_presentation', 'make_pdf']);
  });
});

describe('quality checks', () => {
  const page = (body: string) => [{ path: 'index.html', content: `<!doctype html><html><body>${body}</body></html>` }];
  it('passes a page whose scripts parse and whose ids exist, including ids made by script', () => {
    expect(checkWeb(page('<ul id="list"></ul><script>document.getElementById("list").innerHTML = \'<li id="one"></li>\'; document.querySelector("#one")</script>'))).toEqual([]);
  });
  it.each([
    ['<script>document.getElementById("gone")</script>', /#gone/],
    ['<script>function x( {</script>', /index\.html: /],
    ['<script>let a = 1;', /never closed/],
  ])('reports %s', (body, problem) => expect(checkWeb(page(body)).join('\n')).toMatch(problem));

  it('sends a deck back only when most of its slides are nearly empty', () => {
    const of = (bullets: string[]) => Array.from({ length: 6 }, () => ({ layout: 'bullets', title: 'T', bullets })) as never;
    expect(deckGaps(of(['one'])).join(' ')).toMatch(/6 of 6/);
    expect(deckGaps(of(['one', 'two', 'three']))).toEqual([]);
  });

  it('escapes everything it prints into the PDF page', () => {
    const html = pdfHtml({ title: '<script>x</script>', palette: THEMES.ocean, sections: [{ heading: '<img src=x>', callout: '"q"' } as never], images: new Map(), refs: [], date: 'today' });
    expect(html).not.toContain('<script>x');
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain("default-src 'none'");
  });
});

describe('facts before writing', () => {
  it.each([
    ['make a ppt on black holes', 'black holes'],
    ['create a detailed pdf about quantum computing', 'quantum computing'],
    ['what is a hash table?', 'hash table'],
    ['make a ppt and a pdf on tides', 'tides'],
  ])('looks up the topic of "%s"', (text, topic) => expect(researchTopic(text)).toBe(topic));
  it.each(['hi', 'what is 17% of 2340?', 'build a snake game', 'what is in my downloads folder?', 'who made you?', 'briefly, what is DNA?'])(
    'looks nothing up for "%s"',
    (text) => expect(researchTopic(text)).toBeUndefined(),
  );

  it('hands the research to the first reply, with no extra model call', async () => {
    const seen: ChatMessage[][] = [];
    const research: Tool = { name: 'research', description: 'r', parameters: { type: 'object', properties: {} }, label: () => 'Researching', run: async () => ({ content: '[1] Tides come from gravity.' }) };
    const router = { chat: async ({ messages }: Parameters<Router['chat']>[0]) => (seen.push([...messages]), { message: { role: 'assistant' as const, content: 'Answer [1]' }, provider: 'groq' as const, model: 'm' }) };
    await runAgent({ request: 'what is a tide?', history: [], router: router as unknown as Router, tools: [research], ctx: { outDir: '.', fetch }, emit: () => {}, factsFirst: true });
    expect(seen).toHaveLength(1);
    expect(seen[0].at(-2)!.content).toContain('Tides come from gravity');
    expect(seen[0].at(-1)!.content).toBe('what is a tide?');
  });
});

describe('writing a deck in parallel pieces', () => {
  const reply = (content: string) => ({ message: { role: 'assistant' as const, content }, provider: 'groq' as const, model: 'm' });
  const outline = JSON.stringify({ title: 'Black holes', slides: Array.from({ length: 6 }, (_, i) => ({ title: `S${i}`, layout: 'bullets' })) });

  it('plans once, writes the groups side by side, and reports them as they land', async () => {
    let running = 0;
    let most = 0;
    const events: any[] = [];
    const router = {
      chat: async ({ messages }: Parameters<Router['chat']>[0]) => {
        if (String(messages[0].content).includes('presentation director')) return reply(outline);
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
        const asked = JSON.parse(String(messages[1].content).split('cover:\n')[1].split('\n\n')[0]);
        return reply(JSON.stringify({ slides: asked.map((p: any) => ({ layout: 'bullets', title: p.title, bullets: ['a', 'b', 'c'] })) }));
      },
    } as unknown as Router;
    const deck = await compose({ kind: 'deck', request: 'make a ppt on black holes', router, notes: Promise.resolve(undefined), emit: (e) => events.push(e) });
    expect(most).toBe(2);
    expect(deck!.slides).toHaveLength(7); // the cover and six written slides, in order
    expect(deck!.slides[6].title).toBe('S5');
    const last = events.filter((e) => e.type === 'live').at(-1);
    expect(last.items.every((i: any) => i.done && i.lines.length)).toBe(true);
  });

  it('gives up cleanly when no outline can be had, so the usual path takes over', async () => {
    const router = { chat: async () => reply('sorry') } as unknown as Router;
    await expect(compose({ kind: 'deck', request: 'x', router, notes: Promise.resolve(undefined), emit: () => {} })).resolves.toBeUndefined();
  });

  it('reads JSON wrapped in chatter or with a trailing comma', () => {
    expect(parseJson('Here you go:\n```json\n{"a":[1,2,],}\n```')).toEqual({ a: [1, 2] });
  });

  it('turns word-statistics and decorative numbers into real slides', () => {
    expect(tidy({ layout: 'kpi', kpis: [{ value: 'Paradox', label: 'x' }, { value: '12', label: 'y' }] }, 's').layout).toBe('cards');
    expect(tidy({ layout: 'big-stat', stat: '100%', caption: 'c' }, 'black holes')).toMatchObject({ layout: 'image', image: { query: 'black holes' } });
  });

  it('keeps only dates and numbers the research contains', () => {
    const notes = 'Launched in 2021. The mirror is 6.5 m wide with 18 segments.';
    const timeline = { layout: 'timeline', events: [{ label: '1996' }, { label: '2021' }, { label: '2025' }, { label: '2021' }] };
    expect(grounded(timeline, notes)!.events.map((e: any) => e.label)).toEqual(['1996', '2021', '2021']);
    expect(grounded({ layout: 'kpi', kpis: [{ value: '6.5 m' }, { value: '18' }, { value: '900' }] }, notes)!.kpis).toHaveLength(2);
    expect(grounded({ layout: 'big-stat', stat: '42%' }, notes)).toBeUndefined();
    expect(grounded({ layout: 'big-stat', stat: '42%' }, undefined)).toBeDefined();
  });

  it('drops sources that only share one word with the subject', () => {
    expect(relevant(['Black hole — https://w/Black_hole', 'Black | Description — https://b/black-color'], 'Black Holes')).toEqual(['Black hole — https://w/Black_hole']);
  });
});
