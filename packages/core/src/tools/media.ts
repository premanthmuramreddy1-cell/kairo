import { need } from './util.js';
import { fetchPublic } from './web.js';

const MAX_BYTES = 5 * 1024 * 1024;
const UA = { 'user-agent': 'Kairo/1.0 (student study assistant)' };
const MIME: Record<
  string,
  { mime: 'image/png' | 'image/jpeg' | 'image/gif'; ext: 'png' | 'jpg' | 'gif' }
> = {
  'image/png': { mime: 'image/png', ext: 'png' },
  'image/jpeg': { mime: 'image/jpeg', ext: 'jpg' },
  'image/gif': { mime: 'image/gif', ext: 'gif' },
};

export interface FetchedImage {
  data: Buffer;
  mime: 'image/png' | 'image/jpeg' | 'image/gif';
  ext: 'png' | 'jpg' | 'gif';
  width: number;
  height: number;
}

// Downloads one public PNG/JPEG/GIF. Each redirect hop is re-checked (DNS included) so a redirect cannot reach a private address.
export async function fetchImage(
  ctx: { fetch: typeof fetch; signal?: AbortSignal },
  url: string,
): Promise<FetchedImage> {
  const res = await fetchPublic(ctx, url, UA);
  need(res.ok, `image server answered ${res.status}`);
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const kind = MIME[type];
  need(
    kind,
    type.startsWith('image/')
      ? `${type} images are not supported; use PNG, JPEG or GIF`
      : 'that link is not an image',
  );
  need(Number(res.headers.get('content-length') ?? 0) <= MAX_BYTES, 'image is larger than 5 MB');
  const data = await readCapped(res);
  const { width, height } = imageSize(data, kind.mime);
  return { data, ...kind, width, height };
}

async function readCapped(res: Response): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error('image is larger than 5 MB');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// Reads width/height from the header bytes and checks the file really is the type it claims.
function imageSize(b: Buffer, mime: string): { width: number; height: number } {
  const bad = () =>
    'the image file is damaged or not a valid ' + mime.replace('image/', '').toUpperCase();
  if (mime === 'image/png') {
    need(
      b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR',
      bad(),
    );
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (mime === 'image/gif') {
    need(b.length >= 10 && /^GIF8[79]a/.test(b.toString('ascii', 0, 6)), bad());
    return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  }
  need(b.length > 4 && b[0] === 0xff && b[1] === 0xd8, bad());
  // JPEG: walk the marker segments until a start-of-frame marker carries the size.
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) break;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      need(i + 9 <= b.length, bad());
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error(bad());
}
