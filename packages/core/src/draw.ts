import type { Provider } from './config.js';

// Pictures from a text prompt: FLUX.1-schnell on NVIDIA's API, which a free build.nvidia.com key can use.
// (Gemini's image models have no free API tier, so a Gemini key alone cannot make pictures.)
export const DRAW_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell';
export type Shape = 'square' | 'landscape' | 'portrait';
const SIZES: Record<Shape, [number, number]> = {
  square: [1024, 1024],
  landscape: [1344, 768],
  portrait: [768, 1344],
};

export async function drawImage(
  prompt: string,
  shape: Shape,
  opts: {
    getKey: (p: Provider) => Promise<string | undefined>;
    fetch?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<Buffer> {
  const key = await opts.getKey('nvidia');
  if (!key)
    throw new Error(
      'Making pictures needs an NVIDIA key (free at build.nvidia.com). Add it in Settings → Keys.',
    );
  const doFetch = opts.fetch ?? fetch;
  const ask = (size: [number, number]) =>
    doFetch(DRAW_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${key}`,
      },
      signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(opts.signal ? [opts.signal] : [])]),
      body: JSON.stringify({
        prompt: prompt.slice(0, 10_000),
        width: size[0],
        height: size[1],
        steps: 4,
        seed: 0,
      }),
    });
  let res = await ask(SIZES[shape]);
  // NVIDIA's docs list several sizes but also say only 1024 is supported: fall back to square once.
  if (res.status === 422 && shape !== 'square') res = await ask(SIZES.square);
  if (res.status === 401 || res.status === 403)
    throw new Error('NVIDIA did not accept the saved key. Check it in Settings → Keys.');
  if (res.status === 429)
    throw new Error('The picture service is busy right now. Try again in a minute.');
  if (!res.ok) throw new Error(`The picture service failed (HTTP ${res.status}). Try again later.`);
  const art = ((await res.json()) as { artifacts?: { base64?: string; finishReason?: string }[] })
    .artifacts?.[0];
  if (art?.finishReason === 'CONTENT_FILTERED')
    throw new Error('The picture service refused this prompt as unsafe. Describe something else.');
  if (art?.finishReason !== 'SUCCESS' || !art.base64)
    throw new Error('The picture service returned no picture.');
  return Buffer.from(art.base64, 'base64');
}
