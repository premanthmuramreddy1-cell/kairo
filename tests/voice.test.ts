import { describe, expect, it } from 'vitest';
import { createKairo, transcribe, TRANSCRIBE_URL } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { sentences, speechText } from '../packages/ui/src/speech.ts';
import { tempDir, testCipher } from './helpers';

const audio = new Uint8Array([1, 2, 3, 4]);
const withKey = { getKey: async () => 'groq-key' };

describe('voice: speech to text', () => {
  it('sends the clip to Groq Whisper in English and returns the words', async () => {
    let seen: { url: string; auth: string; form: FormData } | undefined;
    const fetch = (async (url: string, init: RequestInit) => {
      seen = {
        url,
        auth: (init.headers as Record<string, string>).authorization,
        form: init.body as FormData,
      };
      return new Response(JSON.stringify({ text: '  Make a PDF of my notes on DBMS. ' }));
    }) as typeof globalThis.fetch;
    expect(await transcribe(audio, 'audio/webm;codecs=opus', { ...withKey, fetch })).toBe(
      'Make a PDF of my notes on DBMS.',
    );
    expect(seen!.url).toBe(TRANSCRIBE_URL);
    expect(seen!.auth).toBe('Bearer groq-key');
    expect(seen!.form.get('language')).toBe('en');
    expect(seen!.form.get('model')).toBe('whisper-large-v3-turbo');
    expect((seen!.form.get('file') as File).name).toBe('speech.webm');
  });

  it('asks for a Groq key in plain words, and never calls out without one', async () => {
    let called = false;
    const fetch = (async () => ((called = true), new Response('{}'))) as typeof globalThis.fetch;
    await expect(
      transcribe(audio, 'audio/webm', { getKey: async () => undefined, fetch }),
    ).rejects.toThrow('Add a free Groq key in Settings to use voice.');
    expect(called).toBe(false);
  });

  it('turns provider failures and silence into plain messages', async () => {
    const status = (code: number) =>
      (async () => new Response('{}', { status: code })) as typeof globalThis.fetch;
    await expect(
      transcribe(audio, 'audio/webm', { ...withKey, fetch: status(401) }),
    ).rejects.toThrow('Groq did not accept your key');
    await expect(
      transcribe(audio, 'audio/webm', { ...withKey, fetch: status(429) }),
    ).rejects.toThrow('free voice limit');
    const silent = (async () =>
      new Response(JSON.stringify({ text: ' ' }))) as typeof globalThis.fetch;
    await expect(transcribe(audio, 'audio/webm', { ...withKey, fetch: silent })).rejects.toThrow(
      "couldn't make out any words",
    );
    await expect(transcribe(new Uint8Array(), 'audio/webm', withKey)).rejects.toThrow(
      "didn't hear anything",
    );
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof globalThis.fetch;
    await expect(transcribe(audio, 'audio/webm', { ...withKey, fetch: offline })).rejects.toThrow(
      'Check your internet',
    );
  });

  it('web shell accepts raw audio at /api/transcribe and needs the token', async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ text: 'hello there' }))) as typeof globalThis.fetch;
    const kairo = createKairo({
      dataDir: tempDir(),
      outRoot: tempDir(),
      cipher: testCipher(),
      fetch,
    });
    const app = buildServer('t0ken', kairo);
    const post = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/api/transcribe',
        headers: { 'content-type': 'audio/webm', ...headers },
        payload: Buffer.from(audio),
      });
    expect((await post({})).statusCode).toBe(401);
    expect((await post({ 'x-kairo-token': 't0ken' })).json()).toEqual({
      error: 'Add a free Groq key in Settings to use voice.',
    });
    await kairo.setKey('groq', 'groq-key');
    expect((await post({ 'x-kairo-token': 't0ken' })).json()).toEqual({ text: 'hello there' });
  });
});

describe('voice: spoken replies', () => {
  it('speaks the first sentence on its own so it can start at once', () => {
    expect(sentences('Done! I made the PDF. It has 6 pages. Open it below.')).toEqual([
      'Done! I made the PDF.',
      'It has 6 pages.',
      'Open it below.',
    ]);
    expect(sentences('Version 2.5 is out. Try it.')).toEqual(['Version 2.5 is out.', 'Try it.']);
    expect(sentences('')).toEqual([]);
  });

  it('reads markdown as speech, not symbols', () => {
    expect(
      speechText(
        '## Notes\n**Bold** see [the docs](https://x.y/z) or https://a.b\n```js\nlet a = 1;\n```\n- one\n- two',
      ),
    ).toBe('Notes Bold see the docs or the link The code is in the reply. one two');
  });
});
