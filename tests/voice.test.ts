import { describe, expect, it } from 'vitest';
import { createKairo, transcribe, TRANSCRIBE_URL } from '@kairo/core';
import { buildServer } from '../apps/web/src/server.ts';
import { sentences, speechText, waAlertSpeech } from '../packages/ui/src/speech.ts';
import { tempDir, testCipher } from './helpers';

const audio = new Uint8Array([1, 2, 3, 4]);
const withKey = { getKey: async () => 'groq-key' };

// voice.ts reads window at import time (api.ts), so give node a stub before loading it.
(globalThis as { window?: unknown }).window ??= {};
// api.ts also calls webToken() at import time, which reads location, sessionStorage and history.
const g = globalThis as Record<string, unknown>;
g.location ??= { hash: '', pathname: '/' };
g.history ??= { replaceState() {} };
g.sessionStorage ??= { getItem: () => null, setItem() {} };
const { acquireMic, createPressMachine, startCapture } =
  await import('../packages/ui/src/voice.ts');

describe('voice: push-to-talk release during mic permission', () => {
  const fakeStream = () => {
    let stopped = 0;
    const track = { stop: () => stopped++ };
    return {
      stream: { getTracks: () => [track] } as unknown as MediaStream,
      stopped: () => stopped,
    };
  };

  it('drops the stream when the key was let go while permission was pending', async () => {
    const m = createPressMachine();
    m.press();
    const { stream, stopped } = fakeStream();
    const pending = acquireMic(
      () => m.held.current,
      () => Promise.resolve(stream),
    );
    m.letGo(); // released before the prompt was answered
    expect(await pending).toBeNull();
    expect(stopped()).toBe(1);
  });

  it('keeps the stream when the key is still held once permission arrives', async () => {
    const m = createPressMachine();
    m.press();
    const { stream, stopped } = fakeStream();
    expect(
      await acquireMic(
        () => m.held.current,
        async () => stream,
      ),
    ).toBe(stream);
    expect(stopped()).toBe(0);
  });

  it('normal hold: the release stops the attempt it started', () => {
    const m = createPressMachine();
    expect(m.press()).toBe(true);
    m.recording();
    const id = m.letGo();
    expect(id).not.toBeNull();
    expect(m.shouldStop(id!)).toBe(true);
    m.done();
    expect(m.letGo()).toBeNull(); // nothing active any more
  });

  it('blur during the prompt: the late stream is dropped and nothing records', async () => {
    const m = createPressMachine();
    m.press();
    const { stream, stopped } = fakeStream();
    const pending = acquireMic(
      () => m.held.current,
      () => Promise.resolve(stream),
    );
    expect(m.cancel()).toBe(false); // still a prompt, nothing to discard yet
    expect(await pending).toBeNull();
    expect(stopped()).toBe(1);
    m.done();
    expect(m.held.current).toBe(false);
  });

  it('unmount during recording: the recording is discarded', () => {
    const m = createPressMachine();
    m.press();
    m.recording();
    expect(m.cancel()).toBe(true);
    expect(m.held.current).toBe(false);
    expect(m.letGo()).toBeNull();
  });

  it('release then re-press during the prompt: the stale release cannot stop the new hold', async () => {
    const m = createPressMachine();
    m.press();
    const staleId = m.letGo()!;
    expect(m.press()).toBe(false); // same attempt continues, no second prompt
    expect(m.shouldStop(staleId)).toBe(false);
    const { stream, stopped } = fakeStream();
    expect(
      await acquireMic(
        () => m.held.current,
        async () => stream,
      ),
    ).toBe(stream);
    expect(stopped()).toBe(0);
    m.recording();
    expect(m.letGo()).toBe(staleId);
    expect(m.shouldStop(staleId)).toBe(true);
  });

  it('a fresh press after a finished attempt starts a new one with a new id', () => {
    const m = createPressMachine();
    m.press();
    const first = m.letGo()!;
    m.done();
    expect(m.press()).toBe(true);
    expect(m.shouldStop(first)).toBe(false);
  });

  it('mic refused after the key was let go: the release is still clean', async () => {
    const m = createPressMachine();
    m.press();
    m.letGo();
    await expect(
      acquireMic(
        () => m.held.current,
        () => Promise.reject(new Error('denied')),
      ),
    ).rejects.toThrow('denied');
    expect(m.held.current).toBe(false); // the hook uses this to stay quiet about the mic error
    m.done();
  });

  it('a never-settling prompt, then cancel, then press works again', () => {
    const m = createPressMachine();
    expect(m.press()).toBe(true);
    m.cancel(); // the getUserMedia prompt never settles
    expect(m.letGo()).toBeNull();
    expect(m.press()).toBe(true);
    expect(m.held.current).toBe(true);
  });

  it('a stale permission resolve after cancel is dropped, even when pressed again', async () => {
    const m = createPressMachine();
    m.press();
    const id = m.current();
    const keep = () => m.held.current && m.current() === id;
    const { stream, stopped } = fakeStream();
    let grant!: (s: MediaStream) => void;
    const pending = acquireMic(keep, () => new Promise<MediaStream>((r) => (grant = r)));
    m.cancel();
    m.press(); // a new hold while the old prompt is still open
    grant(stream);
    expect(await pending).toBeNull();
    expect(stopped()).toBe(1);
  });

  it('a throw after the mic is acquired stops the tracks and frees the machine', () => {
    const m = createPressMachine();
    m.press();
    const { stream, stopped } = fakeStream();
    const boom = new Error('no encoder');
    let thrown: unknown;
    try {
      startCapture(stream, {
        recorder: () => {
          throw boom;
        },
        context: () => fakeCtx(),
      });
    } catch (e) {
      thrown = e;
      m.done(); // what the hook does on failure
    }
    expect(thrown).toBe(boom);
    expect(stopped()).toBe(1);
    expect(m.press()).toBe(true); // machine is back to idle
  });

  it('a throw while wiring the analyser closes the context and stops the tracks', () => {
    const { stream, stopped } = fakeStream();
    let closed = 0;
    const ctx = {
      createAnalyser: () => ({ fftSize: 0 }),
      createMediaStreamSource: () => {
        throw new Error('bad source');
      },
      close: () => (closed++, Promise.resolve()),
    } as unknown as AudioContext;
    expect(() =>
      startCapture(stream, {
        recorder: () => fakeRecorder(),
        context: () => ctx,
      }),
    ).toThrow('bad source');
    expect(stopped()).toBe(1);
    expect(closed).toBe(1);
  });

  it('unmount during the prompt: the late stream is dropped and the machine stays idle', async () => {
    const m = createPressMachine();
    m.press();
    const id = m.current();
    const keep = () => m.held.current && m.current() === id;
    const { stream, stopped } = fakeStream();
    let grant!: (s: MediaStream) => void;
    const pending = acquireMic(keep, () => new Promise<MediaStream>((r) => (grant = r)));
    expect(m.cancel()).toBe(false); // nothing was recording
    grant(stream);
    expect(await pending).toBeNull();
    expect(stopped()).toBe(1);
    expect(m.letGo()).toBeNull();
  });
});

function fakeCtx(): AudioContext {
  return {
    createAnalyser: () => ({ fftSize: 0 }),
    createMediaStreamSource: () => ({ connect() {} }),
    close: () => Promise.resolve(),
  } as unknown as AudioContext;
}

function fakeRecorder(): MediaRecorder {
  return { start() {} } as unknown as MediaRecorder;
}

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

describe('reading WhatsApp alerts aloud', () => {
  it('says who it is from without reading the phone number digit by digit', () => {
    expect(waAlertSpeech('WhatsApp: Principal (+919000000001)', 'Pay the fee by Friday')).toBe(
      'Important WhatsApp message from Principal. Pay the fee by Friday',
    );
    expect(waAlertSpeech('WhatsApp: CS Batch 2027', 'exam moved')).toBe(
      'Important WhatsApp message from CS Batch 2027. exam moved',
    );
  });
});

describe("Kairo's voice", () => {
  const v = (name: string, lang = 'en-US', extra: object = {}) =>
    ({ name, lang, default: false, localService: true, voiceURI: name, ...extra }) as SpeechSynthesisVoice;
  it('picks a soft natural voice over the default or a novelty voice', async () => {
    const { pickVoice, VOICE_STYLE } = await import('../packages/ui/src/voice.ts');
    const voices = [v('Bubbles'), v('Fred', 'en-US', { default: true }), v('Daniel', 'en-GB'), v('Ava (Premium)'), v('Amélie', 'fr-CA')];
    expect(pickVoice(voices)?.name).toBe('Ava (Premium)');
    expect(pickVoice([v('Bubbles'), v('Daniel', 'en-GB')])?.name).toBe('Daniel');
    expect(pickVoice([v('Karen', 'en-AU'), v('Moira', 'en-IE'), v('Samantha (English (US))')])?.name).toBe('Samantha (English (US))');
    expect(pickVoice([v('Amélie', 'fr-CA')])).toBeUndefined();
    expect(VOICE_STYLE.rate).toBeLessThan(1); // calm: a little slower
    expect(VOICE_STYLE.pitch).toBeGreaterThan(1); // sweet: a little higher
  });
});

describe('voice mode', async () => {
  const { createVad, VOICE_ON, VOICE_OFF } = await import('../packages/ui/src/handsfree.ts');
  // Feeds one loudness value every 40 ms, as the mic meter does.
  const run = (levels: number[]) => {
    const vad = createVad();
    return levels.map((l, i) => vad.step(l, i * 40)).filter(Boolean);
  };
  it('hears a sentence: starts on speech and ends after a second of quiet', () => {
    const speech = [...Array(3).fill(0), ...Array(20).fill(0.4), ...Array(5).fill(0.1), ...Array(30).fill(0.01)];
    expect(run(speech)).toEqual(['start', 'end']);
  });
  it('keeps listening through short pauses between words', () => {
    const words = [...Array(10).fill(0.4), ...Array(15).fill(0.01), ...Array(10).fill(0.4), ...Array(40).fill(0.01)];
    expect(run(words)).toEqual(['start', 'end']);
  });
  it('drops a cough or a click, and ignores a single loud blip', () => {
    expect(run([0.5, ...Array(40).fill(0)])).toEqual([]);
    expect(run([...Array(4).fill(0.5), ...Array(40).fill(0)])).toEqual(['start', 'short']);
  });
  it('knows when to turn voice mode on and off', () => {
    for (const on of ['activate voice mode', 'Activate voice mode.', 'hey Kairo, start voice mode', 'turn on voice only mode'])
      expect(VOICE_ON.test(on)).toBe(true);
    for (const not of ['how do I activate voice mode on my phone?', 'what is voice mode', 'activate the lab booking'])
      expect(VOICE_ON.test(not)).toBe(false);
    expect(VOICE_OFF.test('ok exit voice mode')).toBe(true);
    expect(VOICE_OFF.test('turn off voice mode please')).toBe(true);
    expect(VOICE_OFF.test('how do I turn off voice mode on my iPhone?')).toBe(false);
  });
});

describe('voice mode phrases', async () => {
  const { phrases } = await import('../packages/ui/src/components/VoiceMode.tsx');
  it('splits an answer into short phrases the particles can spell, without markdown', () => {
    const out = phrases('**Photosynthesis** turns light into food. Plants use water, carbon dioxide and sunlight to make glucose!');
    expect(out[0]).toBe('Photosynthesis turns light into food.');
    expect(out.every((p) => p.length <= 42)).toBe(true);
    expect(out.join(' ')).toContain('make glucose!');
    expect(out.join(' ')).not.toContain('**');
    expect(phrases('')).toEqual([]);
  });
});

describe('settings focus trap', async () => {
  const { wrapFocus } = await import('../packages/ui/src/components/Settings.tsx');
  it('wraps Tab from the last control to the first and Shift+Tab from the first to the last', () => {
    expect(wrapFocus(5, 4, false)).toBe(0);
    expect(wrapFocus(5, 0, true)).toBe(4);
    expect(wrapFocus(5, -1, true)).toBe(4); // focus outside the dialog comes back in
    expect(wrapFocus(5, 2, false)).toBeNull(); // the browser moves it normally
    expect(wrapFocus(0, 0, false)).toBeNull();
  });
});

describe('answer reveal', async () => {
  const { cutAt } = await import('../packages/ui/src/components/Markdown.tsx');
  it('never cuts a word in half while an answer types itself in', () => {
    expect(cutAt('Photosynthesis makes food', 3)).toBe('Photosynthesis');
    expect(cutAt('Photosynthesis makes food', 16)).toBe('Photosynthesis makes');
    expect(cutAt('short', 99)).toBe('short');
    expect(cutAt('', 0)).toBe('');
  });
});

describe('ask about a selection', () => {
  it('quotes every selected line so the question is about that passage', async () => {
    const { quotePrompt } = await import('../packages/ui/src/speech.ts');
    expect(quotePrompt('  Mitosis makes two cells.\nMeiosis makes four. ')).toBe('> Mitosis makes two cells.\n> Meiosis makes four.\n\n');
  });
});

describe('voice mode: say "Kairo" to interrupt', async () => {
  const { wakeFollowUp, createVad } = await import('../packages/ui/src/handsfree.ts');
  it('hears its name however speech-to-text spells it, and keeps what follows as the next question', () => {
    expect(wakeFollowUp('Kairo')).toBe('');
    expect(wakeFollowUp('Kairo, what about chapter 3?')).toBe('what about chapter 3?');
    expect(wakeFollowUp('hey Cairo, stop')).toBe('stop');
    expect(wakeFollowUp('Okay Kyro. Explain it simpler')).toBe('Explain it simpler');
    expect(wakeFollowUp('Cairo')).toBe('');
  });
  it('ignores its own voice and speech that does not start with its name', () => {
    expect(wakeFollowUp('Photosynthesis turns light into food')).toBeNull();
    expect(wakeFollowUp("I'm Kairo, your assistant")).toBeNull();
    expect(wakeFollowUp('Kairosene is a word')).toBeNull();
    expect(wakeFollowUp("Cairo's weather is hot")).toBeNull(); // the city, not a call
    expect(wakeFollowUp('Kyra asked me')).toBeNull();
  });
  it('treats "Kairo, stop" as quiet, and its own words through the speakers as an echo', async () => {
    const { HUSH, isEcho } = await import('../packages/ui/src/handsfree.ts');
    for (const w of ['stop', 'wait.', 'be quiet', 'OK']) expect(HUSH.test(w)).toBe(true);
    expect(HUSH.test('stop and explain chapter 3')).toBe(false);
    const said = 'Kairo can help with that. Photosynthesis turns light into food.';
    expect(isEcho('Kairo can help with that', said)).toBe(true);
    expect(isEcho('Kairo, what about chapter three?', said)).toBe(false);
    expect(isEcho('Kairo', said)).toBe(false); // the bare name is always the user calling
  });
  it('needs louder speech to interrupt than to start talking, so the speakers do not trigger it', () => {
    const wake = createVad({ start: 0.3, stop: 0.12, silenceMs: 900, minSpeechMs: 300, maxMs: 12_000 });
    let t = 0;
    for (; t < 500; t += 40) expect(wake.step(0.2, t)).toBeNull(); // normal talking level over the speakers
    expect([wake.step(0.4, t), wake.step(0.4, t + 80)]).toContain('start');
  });
});
