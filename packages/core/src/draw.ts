import { randomInt } from 'node:crypto';
import type { Provider } from './config.js';

// Pictures from a text prompt on NVIDIA's API, which a free build.nvidia.com key can use.
// FLUX.2 klein 4B: the hosted flux.1-schnell stopped answering in 2026 (it returned 422 for us).
// (Gemini's image models have no free API tier, so a Gemini key alone cannot make pictures.)
export const DRAW_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.2-klein-4b';
export type Shape = 'square' | 'landscape' | 'portrait';
const SIZES: Record<Shape, [number, number]> = {
  square: [1024, 1024],
  landscape: [1344, 768],
  portrait: [768, 1344],
};

// NVIDIA's own words for a rejected request (FastAPI-style detail), so the user sees why.
async function reason(res: Response) {
  const body = await res.text().catch(() => '');
  try {
    const d = (JSON.parse(body) as { detail?: unknown }).detail;
    const text = Array.isArray(d)
      ? d
          .map((x: { msg?: string }) => x?.msg)
          .filter(Boolean)
          .join('; ')
      : d;
    if (typeof text === 'string' && text) return `: ${text.slice(0, 200)}`;
  } catch {
    // not JSON
  }
  return body ? `: ${body.slice(0, 200)}` : '';
}

export async function drawImage(
  prompt: string,
  shape: Shape,
  opts: {
    getKey: (p: Provider) => Promise<string | undefined>;
    fetch?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<{ data: Buffer; mime: 'image/png' | 'image/jpeg' }> {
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
      // A fresh seed each time: the model takes 0 literally, so every picture would come out the same.
      body: JSON.stringify({
        prompt: prompt.slice(0, 10_000),
        width: size[0],
        height: size[1],
        seed: randomInt(1, 2_147_483_647),
      }),
    });
  let res = await ask(SIZES[shape]);
  if (res.status === 422 && shape !== 'square') res = await ask(SIZES.square); // in case a size is refused
  if (res.status === 401 || res.status === 403)
    throw new Error('NVIDIA did not accept the saved key. Check it in Settings → Keys.');
  if (res.status === 429)
    throw new Error('The picture service is busy right now. Try again in a minute.');
  if (!res.ok)
    throw new Error(
      `The picture service refused the request (HTTP ${res.status})${await reason(res)}.`,
    );
  const json = (await res.json()) as {
    artifacts?: { base64?: string; finishReason?: string }[];
    data?: { b64_json?: string }[];
  };
  const art = json.artifacts?.[0];
  if (art?.finishReason === 'CONTENT_FILTERED')
    throw new Error('The picture service refused this prompt as unsafe. Describe something else.');
  const b64 = art?.base64 || json.data?.[0]?.b64_json;
  if (!b64) throw new Error('The picture service returned no picture.');
  const data = Buffer.from(b64, 'base64');
  const png = data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return { data, mime: png ? 'image/png' : 'image/jpeg' };
}
