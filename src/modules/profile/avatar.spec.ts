import sharp from 'sharp';
import type { DataSource } from 'typeorm';
import { saveGoogleAvatar, thumbnail, uploadedAvatar } from './avatar';

describe('profile pictures', () => {
  const image = sharp({
    create: { width: 140, height: 200, channels: 3, background: 'purple' },
  });
  afterEach(() => jest.restoreAllMocks());

  it('keeps only a bounded square image without original metadata', async () => {
    const bytes = await image.clone().withMetadata().webp().toBuffer();
    const value = await uploadedAvatar(
      'data:image/webp;base64,' + bytes.toString('base64'),
    );
    expect(value!.length).toBeLessThanOrEqual(4096);
    const meta = await sharp(
      Buffer.from(value!.split(',')[1], 'base64'),
    ).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 80, height: 80 });
    expect(meta.exif).toBeUndefined();
    expect(await uploadedAvatar(null)).toBeNull();
    await expect(
      uploadedAvatar('data:image/webp;base64,dGVzdA=='),
    ).rejects.toThrow();
    await expect(uploadedAvatar('https://example.org/photo')).rejects.toThrow();
  });

  it('only imports from the Google image host and keeps the manual override', async () => {
    const bytes = await image.clone().jpeg().toBuffer();
    const fetcher = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(new Uint8Array(bytes), {
        headers: { 'content-type': 'image/jpeg' },
      }),
    );
    const query = jest.fn();
    const ds = { query } as unknown as DataSource;
    await saveGoogleAvatar(
      ds,
      12,
      'https://lh3.googleusercontent.com.invalid/avatar',
    );
    await saveGoogleAvatar(ds, 12, 'http://lh3.googleusercontent.com/photo');
    expect(fetcher).not.toHaveBeenCalled();
    await saveGoogleAvatar(
      ds,
      12,
      'https://lh3.googleusercontent.com/a/example',
    );
    expect(fetcher).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(query).toHaveBeenCalledWith(
      expect.not.stringContaining('custom_picture'),
      [12, await thumbnail(bytes)],
    );
  });
});
