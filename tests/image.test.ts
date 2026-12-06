import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { selectTools, TOOLS } from '@kairo/core';
import { drawImage, DRAW_URL } from '../packages/core/src/draw';
import { imageTool } from '../packages/core/src/tools/image';
import { tempDir } from './helpers';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const ok = () =>
  new Response(
    JSON.stringify({
      artifacts: [{ base64: JPEG.toString('base64'), finishReason: 'SUCCESS', seed: 7 }],
    }),
  );
const keys = (k?: string) => async (p: string) => (p === 'nvidia' ? k : undefined);

describe('drawImage', () => {
  it('asks NVIDIA FLUX with the NVIDIA key and the chosen shape, and returns the JPEG', async () => {
    const fetch = vi.fn(async () => ok());
    const out = await drawImage('a red fox in snow', 'landscape', {
      getKey: keys('nv-test'),
      fetch: fetch as any,
    });
    expect(out.equals(JPEG)).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DRAW_URL);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer nv-test');
    expect(JSON.parse(String(init.body))).toMatchObject({
      prompt: 'a red fox in snow',
      width: 1344,
      height: 768,
      steps: 4,
    });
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

describe('make_image', () => {
  it('saves a .jpg in the chat folder and shows it inline in the card', async () => {
    const outDir = tempDir();
    const draw = vi.fn(async () => JPEG);
    const r = await imageTool.run(
      { prompt: 'a lighthouse at dusk', title: 'Lighthouse', shape: 'odd' },
      { outDir, draw } as any,
    );
    expect(draw).toHaveBeenCalledWith('a lighthouse at dusk', 'square'); // unknown shape -> square
    expect(r.file).toMatchObject({ kind: 'image', name: 'Lighthouse.jpg' });
    expect(r.file!.image).toBe(`data:image/jpeg;base64,${JPEG.toString('base64')}`);
    expect(readFileSync(r.file!.path).equals(JPEG)).toBe(true);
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
