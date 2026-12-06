import { ENDPOINTS, type Provider } from './config.js';

// Image attachments: a vision model writes out the text and describes the picture, so the
// (text-only) chat model can work with photos of notes, screenshots, charts and diagrams.
// Tried in order; each provider is used only when its key is saved.
const VISION: { provider: Provider; model: string }[] = [
  { provider: 'gemini', model: 'gemini-flash-latest' },
  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' },
];

const PROMPT =
  'A student attached this image. First copy out ALL text in it exactly (handwriting too), keeping its layout; ' +
  'write tables as Markdown tables and equations in plain notation. Then describe what the image shows ' +
  '(diagram, chart values and labels, photo contents) in a few precise sentences. Do not add anything that is not in the image.';

export const imageMime = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
};

export async function seeImage(
  data: Buffer,
  mime: string,
  opts: {
    getKey: (p: Provider) => Promise<string | undefined>;
    fetch?: typeof fetch;
    signal?: AbortSignal; // the chat's Stop: no request, and no fallback provider, after it
  },
): Promise<string> {
  const doFetch = opts.fetch ?? fetch;
  let lastError = 'no Gemini, NVIDIA or OpenRouter key is saved';
  for (const { provider, model } of VISION) {
    opts.signal?.throwIfAborted();
    const key = await opts.getKey(provider);
    if (!key) continue;
    opts.signal?.throwIfAborted();
    try {
      const res = await doFetch(ENDPOINTS[provider], {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal: AbortSignal.any([
          AbortSignal.timeout(60_000),
          ...(opts.signal ? [opts.signal] : []),
        ]),
        body: JSON.stringify({
          model,
          max_tokens: 2000,
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: PROMPT },
                {
                  type: 'image_url',
                  image_url: { url: `data:${mime};base64,${data.toString('base64')}` },
                },
              ],
            },
          ],
        }),
      });
      if (!res.ok) {
        lastError = `${provider} answered ${res.status}`;
        continue;
      }
      const text = (await res.json())?.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) return text.trim();
      lastError = `${provider} gave an empty answer`;
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      lastError = `${provider}: ${(e as Error).message}`;
    }
  }
  throw new Error(lastError);
}
