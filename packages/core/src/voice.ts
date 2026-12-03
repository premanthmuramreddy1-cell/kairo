import type { Provider } from './config.js';

export const TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MAX_AUDIO = 20 * 1024 * 1024; // Groq's free tier takes up to 25 MB; a 2-minute clip is well under 2 MB

// Speech to text through Groq's free Whisper. English only, per the spec.
// shortcut: Groq only; local Whisper (transformers.js) is the optional offline upgrade the spec allows later.
export async function transcribe(
  audio: Uint8Array,
  mime: string,
  opts: {
    getKey: (p: Provider) => Promise<string | undefined>;
    fetch?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<string> {
  if (!audio.byteLength) throw new Error("I didn't hear anything. Hold the mic button and speak.");
  if (audio.byteLength > MAX_AUDIO)
    throw new Error('That recording is too long. Keep voice messages under two minutes.');
  const key = await opts.getKey('groq');
  if (!key) throw new Error('Add a free Groq key in Settings to use voice.');
  const form = new FormData();
  const ext = /ogg/.test(mime)
    ? 'ogg'
    : /mp4|m4a|aac/.test(mime)
      ? 'm4a'
      : /wav/.test(mime)
        ? 'wav'
        : 'webm';
  form.append(
    'file',
    new Blob([new Uint8Array(audio)], { type: mime || 'audio/webm' }),
    `speech.${ext}`,
  );
  form.append('model', 'whisper-large-v3-turbo');
  form.append('language', 'en');
  form.append('response_format', 'json');
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(TRANSCRIBE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(opts.signal ? [opts.signal] : [])]),
    });
  } catch {
    throw new Error("Couldn't reach the speech service. Check your internet and try again.");
  }
  if (res.status === 401) throw new Error('Groq did not accept your key. Check it in Settings.');
  if (res.status === 429)
    throw new Error('Groq hit its free voice limit. Try again in a minute, or type instead.');
  if (!res.ok) throw new Error('The speech service had a problem. Try again, or type instead.');
  const text = String((await res.json())?.text ?? '').trim();
  if (!text)
    throw new Error("I couldn't make out any words. Try again a little closer to the mic.");
  return text;
}
