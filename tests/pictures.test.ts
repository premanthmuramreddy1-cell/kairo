import { describe, expect, it } from 'vitest';
import { findImage } from '../packages/core/src/tools/web';

const page = (index: number, title: string) => ({
  index,
  title: `File:${title}.jpg`,
  imageinfo: [{ thumburl: `https://upload.wikimedia.org/${title.replace(/ /g, '_')}.jpg`, extmetadata: { LicenseShortName: { value: 'CC BY 4.0' } } }],
});
const ctx = { fetch: (async () => new Response(JSON.stringify({ query: { pages: { a: page(1, 'Office building'), b: page(2, 'Coral reef fish'), c: page(3, 'Coral reef at night') } } }))) as typeof fetch };

describe('pictures for a file', () => {
  it('match the subject and are never used twice', async () => {
    const taken = new Set<string>();
    const first = await findImage(ctx, 'coral reef', taken);
    const second = await findImage(ctx, 'coral reef', taken);
    expect(first!.url).toContain('Coral_reef_fish');
    expect(second!.url).toContain('Coral_reef_at_night');
    // Only an unrelated picture is left: better none than a wrong one.
    expect(await findImage(ctx, 'coral reef', taken)).toBeUndefined();
  });
});
