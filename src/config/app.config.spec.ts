import appConfig from './app.config';

// APP_HOST is the address main.ts binds the HTTP server to. It has to keep
// defaulting to 0.0.0.0: a container that listens on 127.0.0.1 cannot be
// reached through its published port, so a wrong default here breaks every
// local stack and the CI e2e run rather than one endpoint.
describe('app.config APP_HOST', () => {
  const originalEnv = process.env;

  // registerAs types the factory as possibly async, so its result is
  // `AppConfig | Promise<AppConfig>`; this one is synchronous.
  const load = () => appConfig() as unknown as { host: string; port: number };

  beforeEach(() => {
    process.env = {
      // required by the validator, unrelated to the host
      MOBILE_APP_DEEP_LINK: 'com.test.test://deeplink',
    } as NodeJS.ProcessEnv;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('defaults to every interface when APP_HOST is not set', () => {
    expect(load().host).toBe('0.0.0.0');
  });

  it('binds where APP_HOST says', () => {
    process.env.APP_HOST = '127.0.0.1';

    expect(load().host).toBe('127.0.0.1');
  });

  // The deploy workflow writes the variable unconditionally, so an Environment
  // that does not define it produces `APP_HOST=` in .env. That must read as
  // "unset", not as an empty bind address.
  it('treats an empty APP_HOST as unset', () => {
    process.env.APP_HOST = '';

    expect(load().host).toBe('0.0.0.0');
  });

  it('leaves the port alone', () => {
    process.env.APP_HOST = '127.0.0.1';
    process.env.APP_PORT = '8080';

    expect(load().port).toBe(8080);
  });
});
