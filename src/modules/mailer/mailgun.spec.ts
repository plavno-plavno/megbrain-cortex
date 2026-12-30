import { MailgunService } from './mailgun';
const key = 'test-credential';
const settings = {
  region: 'us',
  domain: 'sandbox.mailgun.org',
  key,
  from: 'meridian@sandbox.mailgun.org',
  system: false,
};
const message = { to: 'recipient@example.org', subject: 'Test', text: 'Hello' };
function setup() {
  let stored: unknown = null;
  const vault = {
    configured: true,
    get: () => Promise.resolve(stored),
    put: (_path: string, c: unknown) => {
      stored = c;
      return Promise.resolve();
    },
  };
  const service = new MailgunService(vault as never);
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
    Response.json({
      domain: { name: settings.domain, state: 'active', type: 'sandbox' },
    }),
  );
  return { service, fetch };
}
afterEach(() => jest.restoreAllMocks());
test('save checks a fixed regional host, masks secrets and keeps system email opt-in', async () => {
  const { service, fetch } = setup();
  const result = await service.configure(settings);
  expect(result).toMatchObject({
    configured: true,
    sandbox: true,
    system: false,
  });
  expect(JSON.stringify(await service.status())).not.toContain(key);
  expect(await service.sendSystem(message)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(Response.json({ id: 'queued' }));
  expect(await service.manual(message)).toEqual({ accepted: true });
  const [url, init] = fetch.mock.calls[1];
  expect(url).toBe('https://api.mailgun.net/v3/sandbox.mailgun.org/messages');
  expect((init?.body as FormData).get('to')).toBe(message.to);
});
test('invalid host, sender, extra recipients and header injection are rejected', async () => {
  const { service, fetch } = setup();
  await expect(
    service.configure({ ...settings, region: 'unknown' }),
  ).rejects.toThrow();
  await expect(
    service.configure({ ...settings, from: 'test@example.com' }),
  ).rejects.toThrow();
  await service.configure(settings);
  await expect(
    service.manual({ ...message, to: 'a@example.com,b@example.com' }),
  ).rejects.toThrow();
  await expect(
    service.manual({ ...message, subject: 'one\ntwo' }),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});
test('system HTML delivery and sanitized errors', async () => {
  const { service, fetch } = setup();
  await service.configure({ ...settings, system: true });
  fetch.mockResolvedValueOnce(Response.json({ id: 'ok' }));
  expect(await service.sendSystem({ ...message, html: '<p>Hello</p>' })).toBe(
    true,
  );
  expect((fetch.mock.calls[1][1]?.body as FormData).get('html')).toBe(
    '<p>Hello</p>',
  );
  fetch.mockResolvedValueOnce(new Response(key, { status: 403 }));
  await expect(service.manual(message)).rejects.toThrow(
    'Mailgun did not confirm acceptance',
  );
});

test('approval emails use their own switch, a plain-text version and an HTTPS download link', async () => {
  const { service, fetch } = setup();
  await service.configure({ ...settings, approvals: true });
  expect(await service.sendSystem(message)).toBe(false);
  fetch.mockResolvedValueOnce(Response.json({ id: 'ok' }));
  expect(
    await service.notifyApproval(
      message.to,
      'https://meridian.example.org/anything?secret=ignored',
    ),
  ).toBe('queued');
  const form = fetch.mock.calls[1][1]?.body as FormData;
  expect(form.get('to')).toBe(message.to);
  expect(form.get('html')).toContain('href="https://meridian.example.org/"');
  expect(form.get('text')).toContain('Войти через Google');
  expect(form.get('text')).not.toContain('secret');
  fetch.mockResolvedValueOnce(Response.json({ id: 'ok' }));
  expect(
    await service.notifyApproval(
      message.to,
      'https://meridian.example.org',
      true,
    ),
  ).toBe('queued');
  expect((fetch.mock.calls[2][1]?.body as FormData).get('text')).toContain(
    'Добро пожаловать',
  );
  fetch.mockRejectedValueOnce(new Error('timeout'));
  expect(
    await service.notifyApproval(message.to, 'https://meridian.example.org'),
  ).toBe('unconfirmed');
});
test('no approval email when disabled', async () => {
  const { service, fetch } = setup();
  await service.configure(settings);
  expect(await service.notifyApproval(message.to, 'https://example.org')).toBe(
    'disabled',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});
