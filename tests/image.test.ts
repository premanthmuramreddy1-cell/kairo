import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { selectTools, TOOLS } from '@kairo/core';
import { drawImage, DRAW_URL } from '../packages/core/src/draw';
import { imageTool } from '../packages/core/src/tools/image';
import { tempDir } from './helpers';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ok = () =>
  new Response(
    JSON.stringify({
      artifacts: [{ base64: JPEG.toString('base64'), finishReason: 'SUCCESS', seed: 7 }],
    }),
  );
const keys = (k?: string) => async (p: string) => (p === 'nvidia' ? k : undefined);

describe('drawImage', () => {
  it('asks NVIDIA FLUX.2 klein with the NVIDIA key, the chosen shape and a fresh seed, and returns the picture', async () => {
    const fetch = vi.fn(async () => ok());
    const out = await drawImage('a red fox in snow', 'landscape', {
      getKey: keys('nv-test'),
      fetch: fetch as any,
    });
    expect(out.data.equals(JPEG)).toBe(true);
    expect(out.mime).toBe('image/jpeg');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DRAW_URL);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer nv-test');
    expect(url).toContain('flux.2-klein-4b');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ prompt: 'a red fox in snow', width: 1344, height: 768 });
    expect(body).not.toHaveProperty('steps'); // the hosted model rejects extra fields
    expect(body.seed).toBeGreaterThan(0);
  });

  it('says plainly when there is no NVIDIA key, without calling anything', async () => {
    const fetch = vi.fn();
    await expect(drawImage('x', 'square', { getKey: keys(), fetch: fetch as any })).rejects.toThrow(
      /NVIDIA key/,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to a square picture when NVIDIA rejects the size', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 422 }))
      .mockResolvedValueOnce(ok());
    await drawImage('x', 'portrait', { getKey: keys('k'), fetch: fetch as any });
    expect(JSON.parse(String((fetch.mock.calls[1] as any)[1].body))).toMatchObject({
      width: 1024,
      height: 1024,
    });
  });

  it('reads PNG pictures and OpenAI-style b64_json answers', async () => {
    const res = new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }));
    const out = await drawImage('x', 'square', { getKey: keys('k'), fetch: (async () => res) as any });
    expect(out).toMatchObject({ mime: 'image/png' });
    expect(out.data.equals(PNG)).toBe(true);
  });

  it("quotes NVIDIA's reason, and stops, when even the prompt alone is refused", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ detail: [{ loc: ['body', 'prompt'], msg: 'String too long' }] }), { status: 422 }),
    );
    await expect(drawImage('x', 'square', { getKey: keys('k'), fetch: fetch as any })).rejects.toThrow(
      'refused the request (HTTP 422): String too long',
    );
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(5);
    expect(JSON.parse(String((fetch.mock.calls.at(-1) as any)[1].body))).toEqual({ prompt: 'x' });
  });

  it("reports the last refusal's own reason when every try is refused", async () => {
    // Unnamed, then seed, width and height named one by one (not as extra fields), then a new reason.
    const answers = [['body'], ['body', 'seed'], ['body', 'width'], ['body', 'height'], ['body']];
    let n = 0;
    const fetch = vi.fn(async () => {
      const loc = answers[Math.min(n, answers.length - 1)];
      n++;
      return new Response(JSON.stringify({ detail: [{ loc, msg: `reason ${n}`, type: 'value_error' }] }), { status: 422 });
    });
    const err = await drawImage('x', 'landscape', { getKey: keys('k'), fetch: fetch as any }).catch((e: Error) => e);
    expect(n).toBe(5);
    expect(String(err)).toContain('(HTTP 422): reason 5.');
  });

  it('explains a refused prompt and a rejected key', async () => {
    const filtered = new Response(
      JSON.stringify({ artifacts: [{ base64: '', finishReason: 'CONTENT_FILTERED' }] }),
    );
    await expect(
      drawImage('x', 'square', { getKey: keys('k'), fetch: (async () => filtered) as any }),
    ).rejects.toThrow(/refused/);
    await expect(
      drawImage('x', 'square', {
        getKey: keys('k'),
        fetch: (async () => new Response('', { status: 401 })) as any,
      }),
    ).rejects.toThrow(/did not accept/);
  });
});

// A fake NVIDIA that answers like the real one: 422 with FastAPI details for fields it does not take.
const strictNvidia = (allowed: string[], named = true) =>
  vi.fn(async (_url: string, init: RequestInit) => {
    const extra = Object.keys(JSON.parse(String(init.body))).filter((k) => !allowed.includes(k));
    if (!extra.length) return ok();
    const detail = named
      ? extra.map((k) => ({ type: 'extra_forbidden', loc: ['body', k], msg: 'Extra inputs are not permitted' }))
      : [{ type: 'value_error', loc: ['body'], msg: 'Extra inputs are not permitted' }];
    return new Response(JSON.stringify({ detail }), { status: 422 });
  });
const sent = (fetch: ReturnType<typeof strictNvidia>) =>
  fetch.mock.calls.map((c) => Object.keys(JSON.parse(String((c as any)[1].body))).sort().join(','));

describe('drawImage when NVIDIA refuses fields (runs last: it remembers refused fields)', () => {
  it('works when NVIDIA names no field, ending with the prompt alone', async () => {
    const fetch = strictNvidia(['prompt'], false);
    const out = await drawImage('a fox', 'landscape', { getKey: keys('k'), fetch: fetch as any });
    expect(out.data.equals(JPEG)).toBe(true);
    expect(sent(fetch).at(-1)).toBe('prompt');
  });

  it('leaves out exactly the fields NVIDIA names, and skips them next time', async () => {
    const fetch = strictNvidia(['prompt', 'width', 'height']);
    await drawImage('a fox', 'landscape', { getKey: keys('k'), fetch: fetch as any });
    expect(sent(fetch)).toEqual(['height,prompt,seed,width', 'height,prompt,width']);
    const again = strictNvidia(['prompt', 'width', 'height']);
    await drawImage('a cat', 'portrait', { getKey: keys('k'), fetch: again as any });
    expect(sent(again)).toEqual(['height,prompt,width']); // no second refusal
  });

  it('works for every shape against a server that takes only the prompt', async () => {
    for (const shape of ['square', 'landscape', 'portrait'] as const) {
      const fetch = strictNvidia(['prompt']);
      const out = await drawImage('a fox', shape, { getKey: keys('k'), fetch: fetch as any });
      expect(out.data.equals(JPEG)).toBe(true);
      expect(sent(fetch).at(-1)).toBe('prompt');
    }
  });
});

describe('make_image', () => {
  it('saves the picture in the chat folder with the right extension and shows it inline', async () => {
    const outDir = tempDir();
    const draw = vi.fn(async () => ({ data: PNG, mime: 'image/png' as const }));
    const r = await imageTool.run(
      { prompt: 'a lighthouse at dusk', title: 'Lighthouse', shape: 'odd' },
      { outDir, draw } as any,
    );
    expect(draw).toHaveBeenCalledWith('a lighthouse at dusk', 'square'); // unknown shape -> square
    expect(r.file).toMatchObject({ kind: 'image', name: 'Lighthouse.png' });
    expect(r.file!.image).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(readFileSync(r.file!.path).equals(PNG)).toBe(true);
  });
});

describe('picking tools for picture requests', () => {
  const names = (req: string) => selectTools(TOOLS, req, []).map((t) => t.name);
  it('sends make_image (and no code tools) only when a picture is asked for', () => {
    expect(names('Draw a cat astronaut, watercolour style')).toContain('make_image');
    expect(names('make an image of a sunset over Hyderabad')).not.toContain('write_project');
    expect(names('What is photosynthesis?')).not.toContain('make_image');
    for (const req of ['Draw up a plan to refactor the billing module', 'sketch out the migration steps', "let's look at the big picture"])
      expect(names(req)).not.toContain('make_image');
  });

  it('keeps code tools for code that handles pictures', () => {
    expect(names('Write a Rust crate that reads picture metadata')).toContain('write_project');
    expect(names('Write a Go service that caches thumbnails of user photos')).toContain('write_project');
  });
});
