import { fetchIcon, privateAddress } from './catalog-icon';

const ok = (type: string, size = 10) =>
  (() =>
    Promise.resolve(
      new Response(new Uint8Array(size), {
        status: 200,
        headers: { 'content-type': type },
      }),
    )) as unknown as typeof fetch;

describe('иконки каталога: безопасная загрузка', () => {
  it('частные, локальные и служебные адреса — запрещены', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
    ])
      expect(privateAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '93.184.216.34', '2606:4700::1111'])
      expect(privateAddress(ip)).toBe(false);
  });

  it('только https, публичный адрес, картинка и не больше 256 КБ', async () => {
    expect(
      await fetchIcon('http://93.184.216.34/i.png', ok('image/png')),
    ).toBeNull();
    expect(
      await fetchIcon('https://10.0.0.1/i.png', ok('image/png')),
    ).toBeNull();
    expect(
      await fetchIcon('https://169.254.169.254/i.png', ok('image/png')),
    ).toBeNull();
    expect(
      await fetchIcon('https://93.184.216.34/i.png', ok('text/html')),
    ).toBeNull();
    expect(
      await fetchIcon('https://93.184.216.34/i.png', ok('image/png', 300_000)),
    ).toBeNull();
    const icon = await fetchIcon(
      'https://93.184.216.34/i.svg',
      ok('image/svg+xml; charset=utf-8', 100),
    );
    expect(icon?.type).toBe('image/svg+xml');
    expect(icon?.body.length).toBe(100);
  });

  it('перенаправление не выполняется', async () => {
    const redirect = (() =>
      Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: 'https://10.0.0.1/x.png' },
        }),
      )) as unknown as typeof fetch;
    expect(await fetchIcon('https://93.184.216.34/i.png', redirect)).toBeNull();
  });
});
