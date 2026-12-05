import { describe, expect, it, vi } from 'vitest';
import { AGENT_LIMITS, createKairo, runAgent, systemPrompt, type KairoEvent, type Router, type Tool } from '@kairo/core';
import { modelReply, tempDir, testCipher } from './helpers';

const stub = (name: string): Tool => ({
  name,
  description: `${name} stub`,
  parameters: { type: 'object', properties: {} },
  label: () => `${name} stub`,
  async run() {
    return { content: 'ok' };
  },
});

describe('systemPrompt profile and skills', () => {
  it('always names Prem Reddy as founder and Jatin Batchu as co-founder, and shows memories', () => {
    const prompt = systemPrompt(new Date(), 'darwin', [], [], {}, ['Studies ECE.']);
    expect(prompt).toMatch(/founded and created by Prem Reddy, its founder and your boss; the co-founder is Jatin Batchu/);
    expect(prompt).toContain('- Studies ECE.');
    expect(prompt).toMatch(/call remember/);
    expect(systemPrompt(new Date(), 'darwin')).not.toContain('from earlier chats (');
  });

  it('gives Kairo opinions, mood reading and scannable formatting', () => {
    const prompt = systemPrompt(new Date(), 'darwin', [], [], { name: 'Asha' });
    expect(prompt).toContain('The user\'s name is "Asha"');
    expect(prompt).toMatch(/bad idea/);
    expect(prompt).toMatch(/mood/);
    expect(prompt).toMatch(/bullet list for any 2\+ items/);
    expect(systemPrompt(new Date(), 'darwin')).not.toContain('About the user');
  });

  it('lists saved profile field names but never their values', () => {
    const prompt = systemPrompt(new Date(), 'darwin', [], ['fullName', 'email']);
    expect(prompt).toContain('fullName, email');
    expect(prompt).toContain('profile:<key>');
    expect(prompt).not.toContain('priya@example.com');
  });

  it('sends profile field names and only the name and college values to the model', async () => {
    const dataDir = tempDir();
    const sent: string[] = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(String(init?.body ?? ''));
      return modelReply({ content: 'ok' });
    });
    const kairo = createKairo({ dataDir, outRoot: tempDir(), cipher: testCipher(), fetch: fetch as any });
    await kairo.setKey('groq', 'groq-test-key');
    await kairo.setProfile({ fullName: 'Priya Sharma', email: 'priya@example.com', college: 'NIT Trichy', rollNumber: 'CS21B042' } as any);
    const done = new Promise((resolve) => {
      const off = kairo.onEvent((e) => e.type === 'done' && (off(), resolve(e)));
    });
    await kairo.send(null, 'hello');
    await done;
    const system = JSON.stringify(
      JSON.parse(sent[0]).messages.filter((m: { role: string }) => m.role === 'system'),
    );
    expect(system).toContain('fullName, email');
    // So "what is my name?" works; IDs and contact details still never reach the model.
    expect(system).toContain('Priya Sharma');
    expect(system).toContain('NIT Trichy');
    expect(system).not.toContain('priya@example.com');
    expect(system).not.toContain('CS21B042');
  });

  it('lists custom skill names in the prompt', () => {
    const prompt = systemPrompt(new Date(), 'darwin', [{ name: 'Lab report', description: 'format lab reports' }]);
    expect(prompt).toContain('"Lab report" (format lab reports)');
  });

  it('includes the Honest Mode rule', () => {
    const prompt = systemPrompt(new Date(), 'darwin');
    expect(prompt).toContain('Honest Mode');
    expect(prompt).toContain('save_skill');
    expect(prompt).toContain('Never pretend');
  });
});

describe('step cap', () => {
  it('is 24 steps', () => {
    expect(AGENT_LIMITS.maxSteps).toBe(24);
  });

  it('stops after 24 model requests with a continue message', async () => {
    let requests = 0;
    const router: Router = {
      async chat() {
        requests++;
        return {
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: `c${requests}`,
                type: 'function' as const,
                function: { name: 'browser_open', arguments: '{}' },
              },
            ],
          },
          provider: 'groq',
          model: 'test-model',
        };
      },
    };
    const events: KairoEvent[] = [];
    const r = await runAgent({
      request: 'what is gravity?',
      history: [],
      router,
      tools: [stub('browser_open')],
      ctx: { outDir: tempDir(), fetch },
      emit: (e) => events.push(e),
    });
    expect(requests).toBe(24);
    expect(r.text).toContain('Stopped after 24 steps');
    expect(r.text).toContain('Tell me which part to finish first');
    expect(r.text).not.toMatch(/continue|pick up/i);
    expect(events.find((e) => e.type === 'final')).toMatchObject({ text: r.text });
  });
});
