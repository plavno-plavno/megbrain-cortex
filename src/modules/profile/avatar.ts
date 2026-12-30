import sharp from 'sharp';
import type { DataSource } from 'typeorm';

const MAX_GOOGLE_BYTES = 2 * 1024 * 1024;
const PREFIX = 'data:image/webp;base64,';

// Inline thumbnails fit the existing Space member contract. Never retain EXIF,
// original files or a remote URL that could track users opening a Space.
export async function thumbnail(bytes: Buffer): Promise<string> {
  const image = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'error' });
  const { format } = await image.metadata();
  if (!['png', 'jpeg', 'webp'].includes(format ?? '')) throw Error('format');
  for (const [size, quality] of [
    [80, 80],
    [64, 62],
    [48, 45],
  ]) {
    const data = await image
      .clone()
      .rotate()
      .resize(size, size, { fit: 'cover' })
      .webp({ quality })
      .toBuffer();
    const value = PREFIX + data.toString('base64');
    if (value.length <= 4096) return value;
  }
  throw Error('size');
}

export async function uploadedAvatar(value: unknown) {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length > 80000 ||
    !value.startsWith(PREFIX)
  )
    throw Error('format');
  const data = Buffer.from(value.slice(PREFIX.length), 'base64');
  if (
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WEBP'
  )
    throw Error('format');
  return thumbnail(data);
}

export async function saveGoogleAvatar(
  ds: DataSource,
  userId: number,
  picture: unknown,
) {
  if (typeof picture !== 'string' || picture.length > 2048) return;
  const url = new URL(picture);
  if (
    url.origin !== 'https://lh3.googleusercontent.com' ||
    url.username ||
    url.password
  )
    return;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(2500),
    redirect: 'error',
  });
  if (
    !res.ok ||
    !res.body ||
    !/^image\/(jpeg|png|webp)\b/i.test(res.headers.get('content-type') ?? '')
  ) {
    await res.body?.cancel();
    return;
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_GOOGLE_BYTES) return;
    parts.push(Buffer.from(chunk));
  }
  const avatar = await thumbnail(Buffer.concat(parts));
  await ds.query(
    'INSERT INTO user_avatar(user_id,google_picture) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET google_picture = EXCLUDED.google_picture WHERE user_avatar.google_picture IS DISTINCT FROM EXCLUDED.google_picture',
    [userId, avatar],
  );
}

export async function avatarView(ds: DataSource, userId: number) {
  const rows: {
    google_picture: string | null;
    custom_picture: string | null;
  }[] = await ds.query(
    'SELECT google_picture, custom_picture FROM user_avatar WHERE user_id=$1',
    [userId],
  );
  const row = rows[0];
  return {
    avatarUrl: row?.custom_picture ?? row?.google_picture ?? null,
    customAvatar: Boolean(row?.custom_picture),
  };
}
