import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAgent, type ChatMessage, type Router, type Tool } from '@kairo/core';
import { asksNew, saveRecipe } from '../packages/core/src/revise';
import { tempDir } from './helpers';

describe('asking for something new after a file', () => {
  it('knows a new request from a change', () => {
    for (const s of ['make a super mario game', 'make super mario game', 'super mario game', 'now a snake game please', 'i want a website for my shop'])
      expect(asksNew(s, 'deck'), s).toBe(true);
    for (const s of ['make it blue', 'make the game harder', 'add a game to the last slide', 'make it look like a game', 'make a better ppt'])
      expect(asksNew(s, 'deck'), s).toBe(false);
    expect(asksNew('make the ppt darker', 'deck')).toBe(false);
    expect(asksNew('now a ppt about tides', 'game')).toBe(true);
  });

  it('never offers the deck maker, or shows the old deck, when a game is asked for', async () => {
    const outDir = tempDir();
    mkdirSync(join(outDir, 'x'), { recursive: true });
    saveRecipe(outDir, { kind: 'deck', args: { title: 'Tides', slides: [{ layout: 'bullets', title: 'Moon pull' }] } });
    const tool = (name: string): Tool => ({ name, description: name, parameters: { type: 'object', properties: {} }, label: () => name, run: async () => ({ content: 'ok' }) });
    let seen: { messages: ChatMessage[]; tools: string[] } | undefined;
    // The game builder gets nothing usable (as when limits run out), so the request reaches the general model.
    const router = {
      chat: async ({ messages, tools }: Parameters<Router['chat']>[0]) => {
        if (tools?.length) seen = { messages, tools: tools.map((t) => t.function.name) };
        return { message: { role: 'assistant' as const, content: 'I could not build it.' }, provider: 'groq' as const, model: 'm' };
      },
    } as unknown as Router;
    await runAgent({
      request: 'make a super mario game',
      history: [{ role: 'user', content: 'make a ppt on tides' }, { role: 'assistant', content: 'Done.\n[Files made: Tides.pptx]' }],
      router,
      tools: ['make_presentation', 'make_pdf', 'make_document', 'write_project', 'run_code'].map(tool),
      ctx: { outDir, fetch },
      emit: () => {},
      studio: true,
      hasProject: true,
    });
    expect(seen!.tools).toContain('write_project');
    expect(seen!.tools.filter((n) => n.startsWith('make_'))).toEqual([]);
    expect(seen!.messages[0].content).not.toContain('Moon pull');
  });
});
