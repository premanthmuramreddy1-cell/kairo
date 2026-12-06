import { randomInt } from 'node:crypto';
import type { Provider } from './config.js';

// Pictures from a text prompt on NVIDIA's API, which a free build.nvidia.com key can use.
// FLUX.2 klein 4B: the hosted flux.1-schnell stopped answering in 2026 (it returned 422 for us).
// (Gemini's image models have no free API tier, so a Gemini key alone cannot make pictures.)
export const DRAW_URL = 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.2-klein-4b';
export const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'] as const;
export type Ratio = (typeof RATIOS)[number];
// Per ratio: the exact size (multiples of 16), then the nearest size in NVIDIA's published list if that is refused.
const SIZES: Record<Ratio, [number, number][]> = {
  '1:1': [[1024, 1024]],
  '16:9': [
    [1280, 720],
    [1344, 768],
  ],
  '9:16': [
    [720, 1280],
    [768, 1344],
  ],
  '4:3': [[1280, 960]],
  '3:4': [[960, 1280]],
  '3:2': [[1344, 896]],
  '2:3': [[896, 1344]],
};

// NVIDIA's validation answer (FastAPI style): which fields it refused, and its own words for the user.
type Detail = { loc?: unknown[]; msg?: string; type?: string };
async function refusal(res: Response): Promise<{ text: string; items: Detail[] }> {
  const body = await res.text().catch(() => '');
  try {
    const d = (JSON.parse(body) as { detail?: unknown }).detail;
    if (Array.isArray(d)) {
      const items = d as Detail[];
      const text = items
        .map((x) => x?.msg)
        .filter(Boolean)
        .join('; ');
      return { text: text.slice(0, 200), items };
    }
    if (typeof d === 'string') return { text: d.slice(0, 200), items: [] };
  } catch {
    // not JSON
  }
  return { text: body.slice(0, 200), items: [] };
}
const isExtra = (d: Detail) => d.type === 'extra_forbidden' || /extra inputs/i.test(d.msg ?? '');
// Fields this model said it does not take; remembered so later pictures skip the failed first try.
const refused = new Set<string>();

export async function drawImage(
  prompt: string,
  ratio: Ratio,
  opts: {
    getKey: (p: Provider) => Promise<string | undefined>;
    fetch?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<{ data: Buffer; mime: 'image/png' | 'image/jpeg'; size?: [number, number] }> {
  const key = await opts.getKey('nvidia');
  if (!key)
    throw new Error(
      'Making pictures needs an NVIDIA key (free at build.nvidia.com). Add it in Settings → Keys.',
    );
  const doFetch = opts.fetch ?? fetch;
  const ask = (fields: Record<string, number>) =>
    doFetch(DRAW_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${key}`,
      },
      signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(opts.signal ? [opts.signal] : [])]),
      body: JSON.stringify({ prompt: prompt.slice(0, 10_000), ...fields }),
    });
  // Only prompt is required. NVIDIA's published schema has been wrong before, so its 422 answer decides:
  // fields it names are left out; an answer naming none drops optional fields until only the prompt is left.
  const sizes = [...(SIZES[ratio] ?? SIZES['1:1'])];
  const [width, height] = sizes.shift()!;
  // A fresh seed each time: the model takes 0 literally, so every picture would come out the same.
  const fields: Record<string, number> = { width, height, seed: randomInt(1, 2_147_483_647) };
  for (const f of refused) delete fields[f];
  let res = await ask(fields);
  let why = '';
  let whyOf: Response | undefined; // the response `why` was read from
  for (let tries = 0; res.status === 422 && tries < 5; tries++) {
    const { text, items } = await refusal(res);
    why = text;
    whyOf = res;
    const named = items.filter((d) => {
      const f = d.loc?.at(-1);
      return typeof f === 'string' && f in fields;
    });
    const sizeValue = named.some(
      (d) => !isExtra(d) && ['width', 'height'].includes(d.loc!.at(-1) as string),
    );
    // A size it does not take (not a field it does not take): the nearest listed size keeps the shape.
    if ((sizeValue || !named.length) && sizes.length && fields.width !== undefined)
      [fields.width, fields.height] = sizes.shift()!;
    else if (named.length)
      for (const d of named) {
        const f = d.loc!.at(-1) as string;
        delete fields[f];
        if (isExtra(d)) refused.add(f);
      }
    else if (fields.width !== undefined && (fields.width !== 1024 || fields.height !== 1024))
      fields.width = fields.height = 1024; // the only size the schema promises
    else if (fields.seed !== undefined) delete fields.seed;
    else if (fields.width !== undefined || fields.height !== undefined) {
      delete fields.width;
      delete fields.height;
    } else break; // the prompt alone was refused: nothing left to leave out
    res = await ask(fields);
  }
  if (res.status === 401 || res.status === 403)
    throw new Error('NVIDIA did not accept the saved key. Check it in Settings → Keys.');
  if (res.status === 429)
    throw new Error('The picture service is busy right now. Try again in a minute.');
  if (!res.ok) {
    const text = res.status === 422 && whyOf === res ? why : (await refusal(res)).text; // the last answer's own reason
    throw new Error(
      `The picture service refused the request (HTTP ${res.status})${text ? `: ${text}` : ''}.`,
    );
  }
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
  const size: [number, number] | undefined =
    fields.width !== undefined && fields.height !== undefined
      ? [fields.width, fields.height]
      : undefined;
  return { data, mime: png ? 'image/png' : 'image/jpeg', size };
}
