import { describe, expect, it } from 'vitest';
import {
  pickTier,
  runAgent,
  selectTools,
  systemPrompt,
  TOOLS,
  type KairoEvent,
  type Router,
  type Tool,
} from '@kairo/core';
import { tempDir, types } from './helpers';

const names = (tools: Tool[]) => tools.map((t) => t.name);
const call = (name: string, args: object, id = name) => ({
  id,
  type: 'function' as const,
  function: { name, arguments: JSON.stringify(args) },
});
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
const stub = (name: string, reply: string): Tool => ({
  name,
  description: `${name} stub`,
  parameters: { type: 'object', properties: {} },
  label: () => `${name} stub`,
  async run() {
    return { content: reply };
  },
});

describe('selectTools', () => {
  it('sends only core tools for a plain question', () => {
    const picked = names(selectTools(TOOLS, 'What is photosynthesis?', []));
    expect(picked).toContain('plan');
    expect(picked).toContain('web_search');
    expect(picked).not.toContain('write_project');
    expect(picked.some((n) => n.startsWith('browser_'))).toBe(false);
    expect(picked).not.toContain('email_draft');
    expect(picked).not.toContain('github_push');
  });

  it('shrinks the tool spec JSON a lot for a plain question', () => {
    const size = (tools: Tool[]) =>
      JSON.stringify(
        tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
      ).length;
    const plain = size(selectTools(TOOLS, 'What is photosynthesis?', []));
    expect(plain).toBeLessThan(size(TOOLS) * 0.6);
  });

  it('adds the code group for building and debugging requests', () => {
    expect(names(selectTools(TOOLS, 'Build me a todo app in JavaScript', []))).toEqual(
      expect.arrayContaining(['write_project', 'run_code', 'edit_code', 'read_code']),
    );
    expect(names(selectTools(TOOLS, 'fix this python bug', []))).toContain('run_code');
  });

  it.each([
    'Make me a habit tracker web page',
    'Make a quiz page',
    'Create a tip calculator',
    'Make me a game',
    'Build a dashboard for my expenses',
    'Design a landing page for my club',
    'Make a portfolio site',
    'Build a chrome extension that blocks ads',
    'Write a Discord bot',
    'Make an API for my notes',
    'Make a todo list app',
  ])('sends the code group for the build request "%s"', (request) => {
    expect(names(selectTools(TOOLS, request, []))).toContain('write_project');
  });

  it('sends the code group for a pasted traceback', () => {
    const tb = 'Traceback (most recent call last):\n  File "a.py", line 3\nKeyError: "x"';
    expect(names(selectTools(TOOLS, tb, []))).toContain('run_code');
  });

  it('leaves out the code group for a plain question and a document-only request', () => {
    expect(names(selectTools(TOOLS, 'What is photosynthesis?', []))).not.toContain('write_project');
    expect(names(selectTools(TOOLS, 'Explain the water cycle', []))).not.toContain('write_project');
    expect(names(selectTools(TOOLS, 'Make a 5-slide deck on photosynthesis', []))).not.toContain(
      'write_project',
    );
    expect(names(selectTools(TOOLS, 'Create a spreadsheet of my budget', []))).not.toContain(
      'write_project',
    );
  });

  it('keeps the code group when an earlier tool in this chat used it', () => {
    expect(names(selectTools(TOOLS, 'and now?', [], ['write_project']))).toContain('run_code');
  });

  it('keeps the code group when the chat output folder already has a project', () => {
    expect(
      names(selectTools(TOOLS, 'change the colour to blue', [], [], { hasProject: true })),
    ).toContain('edit_code');
  });

  it('keeps a form group used earlier in this chat (usedTools)', () => {
    expect(names(selectTools(TOOLS, 'and then what?', [], ['browser_open']))).toContain(
      'browser_fill',
    );
  });

  it('adds forms, google and github groups by keyword', () => {
    expect(names(selectTools(TOOLS, 'Fill my admission form', []))).toContain('browser_open');
    expect(names(selectTools(TOOLS, 'Register me for the club', []))).toContain('browser_open');
    expect(names(selectTools(TOOLS, 'https://forms.gle/abc123 help me with this', []))).toContain(
      'browser_open',
    );
    expect(names(selectTools(TOOLS, 'https://forms.office.com/r/xyz please', []))).toContain(
      'browser_open',
    );
    expect(names(selectTools(TOOLS, 'Help me enroll in the course', []))).toContain('browser_open');
    expect(names(selectTools(TOOLS, 'Apply for the scholarship', []))).toContain('browser_open');
    expect(names(selectTools(TOOLS, 'Add a calendar event for Friday', []))).toContain(
      'calendar_add',
    );
    expect(names(selectTools(TOOLS, 'Draft an email to my teacher', []))).toContain('email_draft');
    expect(names(selectTools(TOOLS, 'Push this to my github repo', []))).toContain('github_push');
  });

  it('keeps a group that an earlier assistant message used', () => {
    const history = [
      {
        role: 'assistant' as const,
        content: null,
        tool_calls: [call('browser_open', { url: 'x' })],
      },
    ];
    expect(names(selectTools(TOOLS, 'and then what?', history))).toContain('browser_fill');
  });

  it('adds forms when a form is in progress', () => {
    expect(
      names(selectTools(TOOLS, 'yes, use the 2025 intake', [], [], { formInProgress: true })),
    ).toContain('browser_click');
  });

  it('always sends tools that belong to no group', () => {
    const extra = stub('mystery_tool', 'x');
    expect(names(selectTools([extra], 'hello', []))).toEqual(['mystery_tool']);
  });
});

describe('pickTier for the economy rules', () => {
  it('sends short real questions to the strong model, keeping chit-chat on the fast one', () => {
    expect(pickTier('what is gravity?')).toBe('smart');
    expect(pickTier('thanks!')).toBe('fast');
  });
  it('sends sources, charts and themes to the smart model', () => {
    expect(pickTier('give me sources for this')).toBe('smart');
    expect(pickTier('make a chart of the data')).toBe('smart');
  });
});

describe('system prompt', () => {
  const prompt = systemPrompt(new Date(0), 'darwin');
  it('tells the model to research first and pick a theme', () => {
    expect(prompt).toContain('research');
    for (const theme of ['midnight', 'ocean', 'forest', 'paper', 'royal'])
      expect(prompt).toContain(theme);
  });
  it('reads a pasted form first and answers non-personal questions itself', () => {
    expect(prompt).toMatch(
      /browser_open it and read every question BEFORE asking the user anything/,
    );
    expect(prompt).toMatch(/Everything else you answer yourself/);
    expect(prompt).toMatch(/Only personal details missing from the profile go to the user/);
    expect(prompt).toMatch(/Pre-filled answers .* may be wrong/);
  });
  it('asks for the browser check before saying code works', () => {
    expect(prompt).toContain('mode "browser"');
  });
  it('tells the model to read intent, answer in full by default, and research topics first', () => {
    expect(prompt).toMatch(/Read for intent/);
    expect(prompt).toMatch(/Default to complete/);
    expect(prompt).toMatch(/call research FIRST/);
    expect(prompt).toMatch(/list the controls and how to play/);
  });
  it('tells the model to calculate maths, write TeX, and fill computed or checked answers with a basis', () => {
    expect(prompt).toMatch(/calculate/);
    expect(prompt).toMatch(/solve step by step/);
    expect(prompt).toMatch(/\$\.\.\.\$/);
    expect(prompt).toMatch(/\$\$\.\.\.\$\$/);
    expect(prompt).toMatch(/"source":"computed"/);
    expect(prompt).toMatch(/"source":"checked"/);
    expect(prompt).toMatch(/never guessed/);
  });
});

describe('agent loop economy', () => {
  it('runs plan and research from one model reply in the same step', async () => {
    const router = scripted([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          call('plan', { steps: ['research', 'make deck', 'check'] }, 'p1'),
          call('research', { topic: 'photosynthesis', questions: ['what is it?'] }, 'r1'),
        ],
      },
      { role: 'assistant', content: 'Done.' },
    ]);
    const events: KairoEvent[] = [];
    const r = await runAgent({
      request: 'make a 5-slide deck on photosynthesis',
      history: [],
      router,
      tools: [
        ...TOOLS.filter((t) => t.name === 'plan'),
        stub('research', 'Facts: [1] Chlorophyll absorbs light.'),
      ],
      ctx: { outDir: tempDir(), fetch },
      emit: (e) => events.push(e),
    });
    expect(r.text).toBe('Done.');
    expect(router.calls).toHaveLength(2);
    const toolEnds = events.filter((e: any) => e.type === 'tool:end') as any[];
    expect(toolEnds.map((e) => [e.id, e.ok])).toEqual([
      ['p1', true],
      ['r1', true],
    ]);
    expect(types(events).filter((t) => t === 'thinking')).toHaveLength(2);
    expect(router.calls[1].filter((m: any) => m.role === 'tool')).toHaveLength(2);
  });

  it('runs a tool the model calls even when it was not sent', async () => {
    const router = scripted([
      {
        role: 'assistant',
        content: null,
        tool_calls: [call('browser_open', { url: 'https://x.test' })],
      },
      { role: 'assistant', content: 'Opened.' },
    ]);
    const events: any[] = [];
    const r = await runAgent({
      request: 'what is gravity?',
      history: [],
      router,
      tools: [stub('browser_open', 'Opened the page.')],
      ctx: { outDir: tempDir(), fetch },
      emit: (e) => events.push(e),
    });
    expect(r.text).toBe('Opened.');
    expect(events.find((e) => e.type === 'tool:end')).toMatchObject({ ok: true });
  });
});
