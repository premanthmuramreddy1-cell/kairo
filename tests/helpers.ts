import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aesCipher, type KairoEvent, type ToolContext } from '@kairo/core';

export const tempDir = () => mkdtempSync(join(tmpdir(), 'kairo-t-'));
export const testCipher = () => aesCipher(join(tempDir(), 'device.key'));

export function toolCtx(overrides: Partial<ToolContext> = {}) {
  const events: any[] = [];
  const ctx: ToolContext = { outDir: tempDir(), emit: (e) => events.push(e), fetch, plan: [], ...overrides };
  return { ctx, events };
}

// A fake OpenAI-compatible reply: text, or tool calls.
export const modelReply = (msg: { content?: string; calls?: [string, object][] }) =>
  new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            role: 'assistant',
            content: msg.content ?? null,
            tool_calls: msg.calls?.map(([name, args], i) => ({ id: `call_${i}_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })),
          },
        },
      ],
    }),
  );

export const types = (events: KairoEvent[]) => events.map((e) => e.type);
