import { describe, expect, it, vi } from 'vitest';
import { pickTier, runAgent, selectTools, TOOLS, type KairoEvent, type Router } from '@kairo/core';
import { tempDir, types } from './helpers';

// A router that plays back a fixed script of model replies.
const scripted = (
  replies: Awaited<ReturnType<Router['chat']>>['message'][],
): Router & { calls: any[] } => {
  const calls: any[] = [];
  return {
    calls,
    async chat(req) {
      calls.push(structuredClone(req.messages));
      const message = replies.shift();
      if (!message) throw new Error('script ran out');
      return { message, provider: 'groq', model: 'test-model' };
    },
  };
};
const call = (name: string, args: object | string, id = name) => ({
  id,
  type: 'function' as const,
  function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
});

describe('agent loop', () => {
  it('runs tools, feeds results back and finishes with text', async () => {
    const router = scripted([
      { role: 'assistant', content: null, tool_calls: [call('plan', { steps: ['a', 'b', 'c'] })] },
      { role: 'assistant', content: 'All done.' },
    ]);
    const events: any[] = [];
    const r = await runAgent({
      request: 'hi',
      history: [],
      router,
      tools: TOOLS,
      ctx: { outDir: tempDir(), fetch },
      emit: (e) => events.push(e),
    });
    expect(r.text).toBe('All done.');
    expect(types(events)).toEqual([
      'thinking',
      'model',
      'tool:start',
      'plan',
      'tool:end',
      'thinking',
      'model',
      'final',
    ]);
    expect(router.calls[1].at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'plan' });
  });

  it('does not dispatch later tool calls once the run was stopped', async () => {
    const controller = new AbortController();
    const router = scripted([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          call('plan', { steps: ['a'] }, 'first'),
          call('plan', { steps: ['b'] }, 'second'),
        ],
      },
    ]);
    const events: KairoEvent[] = [];
    const tools = TOOLS.map((t) =>
      t.name === 'plan'
        ? {
            ...t,
            run: async (args: any, ctx: any) => {
              controller.abort(); // stop arrives while the first tool is running
              return t.run(args, ctx);
            },
          }
        : t,
    );
    await expect(
      runAgent({
        request: 'x',
        history: [],
        router,
        tools: tools as typeof TOOLS,
        ctx: { outDir: tempDir(), fetch },
        emit: (e: any) => events.push(e),
        signal: controller.signal,
      }),
    ).rejects.toThrow('Stopped');
    expect(events.filter((e) => e.type === 'tool:start').map((e) => e.id)).toEqual(['first']);
  });

  it('reports bad JSON and unknown tools to the model instead of crashing', async () => {
    const router = scripted([
      {
        role: 'assistant',
        content: null,
        tool_calls: [call('plan', '{oops', 'a'), call('delete_file', {}, 'b')],
      },
      { role: 'assistant', content: 'ok' },
    ]);
    const events: KairoEvent[] = [];
    await runAgent({
      request: 'x',
      history: [],
      router,
      tools: TOOLS,
      ctx: { outDir: tempDir(), fetch },
      emit: (e: any) => events.push(e),
    });
    const toolMsgs = router.calls[1]
      .filter((m: any) => m.role === 'tool')
      .map((m: any) => m.content);
    expect(toolMsgs).toEqual([
      'Error: the tool arguments were not valid JSON. Try again.',
      'Error: there is no tool called "delete_file".',
    ]);
  });

  it('sends a pasted traceback back once to be reproduced before answering', async () => {
    const router = scripted([
      { role: 'assistant', content: 'It divides by zero.' },
      { role: 'assistant', content: 'Reproduced, fixed and re-ran: it divides by zero.' },
    ]);
    const tb =
      'Traceback (most recent call last):\n  File "g.py", line 2\nZeroDivisionError: division by zero';
    const r = await runAgent({
      request: tb,
      history: [],
      router,
      tools: TOOLS,
      ctx: { outDir: tempDir(), fetch },
      emit: () => {},
    });
    expect(r.text).toContain('Reproduced');
    expect(router.calls[1].at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('run_code'),
    });
  });

  it('clips huge tool results and stops after 24 steps', async () => {
    const loop = Array.from({ length: 40 }, () => ({
      role: 'assistant' as const,
      content: null,
      tool_calls: [call('plan', { steps: ['x'] })],
    }));
    const router = scripted(loop);
    const r = await runAgent({
      request: 'x',
      history: [],
      router,
      tools: TOOLS,
      ctx: { outDir: tempDir(), fetch },
      emit: () => {},
    });
    expect(router.calls).toHaveLength(24);
    expect(r.text).toContain('Stopped after 24 steps');
  });

  it('keeps the whole history up to the summary limit, so nothing is dropped unsummarized', async () => {
    const router = scripted([{ role: 'assistant', content: 'ok' }]);
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: 'user' as const,
      content: `m${i}`,
    }));
    await runAgent({
      request: 'new',
      history,
      router,
      tools: [],
      ctx: { outDir: tempDir(), fetch },
      emit: () => {},
    });
    expect(router.calls[0]).toHaveLength(1 + 30 + 1);
    expect(router.calls[0][1].content).toBe('m0');
  });

  it('ends the turn on ask_user', async () => {
    const router = scripted([
      {
        role: 'assistant',
        content: null,
        tool_calls: [call('ask_user', { questions: ['Which class?'] })],
      },
    ]);
    const r = await runAgent({
      request: 'x',
      history: [],
      router,
      tools: TOOLS,
      ctx: { outDir: tempDir(), fetch },
      emit: () => {},
    });
    expect(r.text).toBe('Quick questions before I start:\n- Which class?');
  });

  it('stops when aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const router = scripted([]);
    await expect(
      runAgent({
        request: 'x',
        history: [],
        router,
        tools: [],
        ctx: { outDir: tempDir(), fetch },
        emit: vi.fn(),
        signal: ac.signal,
      }),
    ).rejects.toThrow('Stopped');
  });

  it('picks the smart tier for files and long asks', () => {
    expect(pickTier('hey')).toBe('fast');
    expect(pickTier('how are you doing today?')).toBe('fast');
    expect(pickTier('Make a 6-slide PPT on photosynthesis')).toBe('smart');
    expect(pickTier('Build an app')).toBe('smart');
    expect(pickTier('Fill a form')).toBe('smart');
    expect(pickTier('analyse this data and compare the two options')).toBe('smart');
  });
});

describe('agent: smarter routing and faster look-ups', () => {
  it('sends explanation questions to the strong model and keeps chit-chat quick', () => {
    expect(pickTier('explain why the sky is blue')).toBe('smart');
    expect(pickTier('how does photosynthesis work?')).toBe('smart');
    expect(pickTier('what is the difference between mitosis and meiosis')).toBe('smart');
    expect(pickTier('hi')).toBe('fast');
    expect(pickTier('how are you doing today?')).toBe('fast');
    for (const chat of ['Thanks, I understand now', 'Why not?', 'How do you do?', 'thanks for the example!'])
      expect(pickTier(chat)).toBe('fast');
    expect(pickTier('how do you find the area of a circle')).toBe('smart');
    // Short real questions are not chit-chat: they used to get the small model and shallow answers.
    for (const q of ['what is photosynthesis?', 'whats my name', 'who won the 2011 world cup'])
      expect(pickTier(q)).toBe('smart');
  });

  it('keeps code tools when an explanation question also asks for something to be written', () => {
    const names = (r: string) => selectTools(TOOLS, r, []).map((t) => t.name);
    expect(names('How do I set up an nginx reverse proxy? Write the config for me.')).toContain('write_project');
    expect(names('Explain the water cycle')).not.toContain('write_project');
  });

  it('runs read-only look-ups at the same time and keeps their results in call order', async () => {
    const slow = (name: string) => ({
      name,
      description: name,
      parameters: { type: 'object', properties: {} },
      label: () => name,
      run: async () => (await new Promise((r) => setTimeout(r, 150)), { content: `${name} result` }),
    });
    const router = scripted([
      { role: 'assistant', content: null, tool_calls: [call('web_search', {}, 'a'), call('fetch_page', {}, 'b')] },
      { role: 'assistant', content: 'done' },
    ]);
    const events: KairoEvent[] = [];
    const t0 = Date.now();
    await runAgent({
      request: 'look it up',
      history: [],
      router,
      tools: [slow('web_search'), slow('fetch_page')] as any,
      ctx: { outDir: tempDir(), fetch },
      emit: (e) => events.push(e as KairoEvent),
    });
    expect(Date.now() - t0).toBeLessThan(280);
    const tools = router.calls[1].filter((m: any) => m.role === 'tool');
    expect(tools.map((m: any) => m.content)).toEqual(['web_search result', 'fetch_page result']);
    expect(events.filter((e) => e.type === 'tool:end').map((e: any) => e.id)).toEqual(['a', 'b']);
  });

  it('tells the user when an answer was cut off by the length cap', async () => {
    const events: KairoEvent[] = [];
    const router = {
      async chat() {
        return { message: { role: 'assistant' as const, content: 'long answer' }, provider: 'groq' as const, model: 'm', truncated: true };
      },
    };
    const r = await runAgent({
      request: 'hi',
      history: [],
      router,
      tools: [],
      ctx: { outDir: tempDir(), fetch },
      emit: (e) => events.push(e as KairoEvent),
    });
    expect(r.text).toMatch(/^long answer\n\n.*length limit.*continue/s);
  });
});

describe('agent: greetings do not hide real questions', () => {
  it('sends a question after a greeting or thanks to the strong model', () => {
    for (const q of ['hi, why is the sky blue', 'thanks! how does photosynthesis work', 'ok so what is 12% of 80'])
      expect(pickTier(q)).toBe('smart');
    expect(pickTier('hi there')).toBe('fast');
  });
});
