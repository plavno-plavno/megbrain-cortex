import databaseConfig from './database.config';
import { DatabaseConfig } from './config.type';

describe('database.config', () => {
  const originalEnv = process.env;

  const load = () => databaseConfig() as unknown as DatabaseConfig;

  beforeEach(() => {
    process.env = {
      DATABASE_TYPE: 'postgres',
      DATABASE_HOST: 'localhost',
      DATABASE_NAME: 'cortex',
      DATABASE_USERNAME: 'postgres',
    } as NodeJS.ProcessEnv;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('parses DATABASE_MAX_CONNECTIONS in base 10 ("40" -> 40, not 80)', () => {
    process.env.DATABASE_MAX_CONNECTIONS = '40';

    expect(load().maxConnections).toBe(40);
  });

  it('uses safe defaults when pool env vars are unset', () => {
    const cfg = load();

    expect(cfg.maxConnections).toBe(100);
    expect(cfg.idleTimeoutMillis).toBe(30_000);
    expect(cfg.connectionTimeoutMillis).toBe(5_000);
  });

  it('parses optional idle and connection timeouts in base 10', () => {
    process.env.DATABASE_MAX_CONNECTIONS = '60';
    process.env.DATABASE_IDLE_TIMEOUT_MS = '45000';
    process.env.DATABASE_CONNECTION_TIMEOUT_MS = '8000';

    const cfg = load();
    expect(cfg.maxConnections).toBe(60);
    expect(cfg.idleTimeoutMillis).toBe(45_000);
    expect(cfg.connectionTimeoutMillis).toBe(8_000);
  });

  it('rejects DATABASE_MAX_CONNECTIONS outside [1, 1000]', () => {
    process.env.DATABASE_MAX_CONNECTIONS = '0';
    expect(() => load()).toThrow();

    process.env.DATABASE_MAX_CONNECTIONS = '1001';
    expect(() => load()).toThrow();
  });

  it('rejects non-positive timeout values', () => {
    process.env.DATABASE_IDLE_TIMEOUT_MS = '0';
    expect(() => load()).toThrow();

    delete process.env.DATABASE_IDLE_TIMEOUT_MS;
    process.env.DATABASE_CONNECTION_TIMEOUT_MS = '-10';
    expect(() => load()).toThrow();
  });
});
