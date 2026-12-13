import { describe, expect, it, vi } from 'vitest';
import { createRouter, toClaude, type ChatMessage, type ToolSpec } from '@kairo/core';

const CLAUDE = 'https://api.anthropic.com/v1/messages';
const msgs: ChatMessage[] = [
  { role: 'system', content: 'You are Kairo.' },
  { role: 'user', content: 'hi' },
];
const tools: ToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'research',
      description: 'look it up',
      parameters: {
        type: 'object',
        properties: { topic: { type: 'string' } },
        required: ['topic'],
      },
    },
  },
];
const claudeOnly = async (p: string) => (p === 'anthropic' ? 'sk-ant-test' : undefined);
const claudeThenGroq = async (p: string) =>
  p === 'anthropic' ? 'sk-ant-test' : p === 'groq' ? 'groq-key' : undefined;

// A Claude streaming response in the real wire format.
function sse(
  blocks: (
    { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: object }
  )[],
  stop = 'end_turn',
) {
  const ev = (type: string, data: object) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev('message_start', {
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [],
      stop_reason: null,
      usage: { input_tokens: 10, output_tokens: 0 },
    },
  });
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const piece of b.text.match(/.{1,4}/g) ?? [])
        out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: piece } });
    } else {
      out += ev('content_block_start', {
        index,
        content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} },
      });
      out += ev('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) },
      });
    }
    out += ev('content_block_stop', { index });
  });
  out += ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 20 } });
  out += ev('message_stop', {});
  return new Response(out, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const groqOk = (content: string) =>
  Response.json({ choices: [{ message: { role: 'assistant', content } }] });

describe('Claude through the official SDK', () => {
  it('sends a native Messages request: adaptive thinking, effort, caching, refusal fallback and tools', async () => {
    let seen: { url: string; body: any; headers: Headers } | undefined;
    const fetch = vi.fn(async (u: unknown, init?: RequestInit) => {
      seen = {
        url: String(u),
        body: JSON.parse(String(init!.body)),
        headers: new Headers(init!.headers),
      };
      return sse([{ type: 'text', text: 'Hello from Claude.' }]);
    });
    const shown: string[] = [];
    const r = await createRouter({ getKey: claudeOnly, fetch: fetch as any }).chat({
      messages: msgs,
      tools,
      tier: 'smart',
      onText: (t) => shown.push(t),
    });
    expect(r).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(r.message.content).toBe('Hello from Claude.');
    expect(shown.at(-1)).toBe('Hello from Claude.');
    expect(shown.length).toBeGreaterThan(1); // it streamed
    expect(seen!.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    expect(seen!.headers.get('authorization')).toBe('Bearer sk-ant-test'); // how SDK 1.20 sends an API key
    expect(seen!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(seen!.body).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'You are Kairo.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      fallbacks: 'default',
      stream: true,
      tools: [
        { name: 'research', description: 'look it up', input_schema: tools[0].function.parameters },
      ],
    });
  });

  it('uses Haiku at low effort for quick chat, with no fallback field', async () => {
    let body: any;
    const fetch = vi.fn(
      async (_u: unknown, init?: RequestInit) => (
        (body = JSON.parse(String(init!.body))),
        sse([{ type: 'text', text: 'hey' }])
      ),
    );
    await createRouter({ getKey: claudeOnly, fetch: fetch as any }).chat({
      messages: msgs,
      tier: 'fast',
    });
    expect(body).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'low' } });
    expect(body.fallbacks).toBeUndefined();
  });

  it('turns tool_use blocks into tool calls and keeps the native blocks for the next turn', async () => {
    const fetch = vi.fn(async () =>
      sse(
        [
          { type: 'text', text: 'Looking it up.' },
          { type: 'tool_use', id: 'toolu_1', name: 'research', input: { topic: 'black holes' } },
        ],
        'tool_use',
      ),
    );
    const r = await createRouter({ getKey: claudeOnly, fetch: fetch as any }).chat({
      messages: msgs,
      tools,
      tier: 'smart',
    });
    expect(r.message.tool_calls).toEqual([
      {
        id: 'toolu_1',
        type: 'function',
        function: { name: 'research', arguments: '{"topic":"black holes"}' },
      },
    ]);
    expect(r.message.native?.map((b) => b.type)).toEqual(['text', 'tool_use']);
  });

  it('replays native blocks unchanged and sends all results of one step in a single user message', () => {
    const native = [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'tool_use', id: 'a', name: 'x', input: {} },
      { type: 'tool_use', id: 'b', name: 'x', input: {} },
    ] as any;
    const history: ChatMessage[] = [
      ...msgs,
      { role: 'assistant', content: null, tool_calls: [], native },
      { role: 'tool', tool_call_id: 'a', content: 'A' },
      { role: 'tool', tool_call_id: 'b', content: 'B' },
      // an assistant turn from another provider: rebuilt from its text and tool calls
      {
        role: 'assistant',
        content: 'Next.',
        tool_calls: [{ id: 'c', type: 'function', function: { name: 'x', arguments: '{"q":1}' } }],
      },
      { role: 'tool', tool_call_id: 'c', content: 'C' },
    ];
    const { system, messages } = toClaude(history);
    expect(system).toBe('You are Kairo.');
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    expect(messages[1].content).toEqual(native); // unchanged content
    expect((messages[2].content as any[]).map((b) => [b.type, b.tool_use_id])).toEqual([
      ['tool_result', 'a'],
      ['tool_result', 'b'],
    ]);
    expect(messages[3].content).toEqual([
      { type: 'text', text: 'Next.' },
      { type: 'tool_use', id: 'c', name: 'x', input: { q: 1 } },
    ]);
    expect(toClaude(history, false).messages[1].content).toEqual(native.slice(1)); // without thinking
  });

  it('never runs a tool call cut off by the length cap', async () => {
    const fetch = vi.fn(async () =>
      sse(
        [
          { type: 'text', text: 'Writing the file' },
          { type: 'tool_use', id: 't', name: 'research', input: { topic: 'half' } },
        ],
        'max_tokens',
      ),
    );
    const r = await createRouter({ getKey: claudeOnly, fetch: fetch as any }).chat({
      messages: msgs,
      tools,
      tier: 'smart',
    });
    expect(r.message.tool_calls).toBeUndefined();
    expect(r.truncated).toBe(true);
  });

  it('falls back to another provider when Claude declines, and benches it on a rate limit as long as asked', async () => {
    const refusal = vi.fn(async (u: unknown) =>
      String(u).startsWith(CLAUDE)
        ? sse([{ type: 'text', text: '' }], 'refusal')
        : groqOk('from groq'),
    );
    const r = await createRouter({ getKey: claudeThenGroq, fetch: refusal as any }).chat({
      messages: msgs,
      tier: 'smart',
    });
    expect(r).toMatchObject({ provider: 'groq', message: { content: 'from groq' } });

    let t = 0;
    const limited = vi.fn(async (u: unknown) =>
      String(u).startsWith(CLAUDE)
        ? new Response(
            JSON.stringify({
              type: 'error',
              error: { type: 'rate_limit_error', message: 'slow down' },
            }),
            { status: 429, headers: { 'retry-after': '30', 'content-type': 'application/json' } },
          )
        : groqOk('from groq'),
    );
    const router = createRouter({ getKey: claudeThenGroq, fetch: limited as any, now: () => t });
    expect((await router.chat({ messages: msgs, tier: 'smart' })).provider).toBe('groq');
    const claudeCalls = () =>
      limited.mock.calls.filter(([u]) => String(u).startsWith(CLAUDE)).length;
    expect(claudeCalls()).toBe(1);
    t += 10_000;
    await router.chat({ messages: msgs, tier: 'smart' });
    expect(claudeCalls()).toBe(1); // still benched
    t += 25_000;
    await router.chat({ messages: msgs, tier: 'smart' });
    expect(claudeCalls()).toBe(2); // asked again after the 30s it asked for
  });
});
