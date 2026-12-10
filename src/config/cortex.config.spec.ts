import cortexConfig from './cortex.config';

describe('cortexConfig observability & stand settings', () => {
  const savedEnv = { ...process.env };
  const baseEnv = {
    CORTEX_TENANT: 'acme',
    CORTEX_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('uses safe defaults when optional observability variables are omitted', async () => {
    process.env = { ...savedEnv, ...baseEnv };
    delete process.env.CORTEX_KAFKA_BROKERS;
    delete process.env.KAFKA_BROKERS;
    delete process.env.CORTEX_SPACE_URL;
    delete process.env.CORTEX_SPACE_TOKEN;
    delete process.env.CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART;

    const cfg = await cortexConfig();
    expect(cfg.kafkaBrokers).toEqual([]);
    expect(cfg.space).toBeNull();
    expect(cfg.observabilityConsumerAutostart).toBe(true);
  });

  it('parses comma-separated kafka brokers, space URL/token and autostart=false', async () => {
    process.env = {
      ...savedEnv,
      ...baseEnv,
      CORTEX_KAFKA_BROKERS: ' 127.0.0.1:19092 , redpanda:9092 ',
      CORTEX_SPACE_URL: 'http://127.0.0.1:18480/',
      CORTEX_SPACE_TOKEN: 'secret-token',
      CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART: 'false',
    };

    const cfg = await cortexConfig();
    expect(cfg.kafkaBrokers).toEqual(['127.0.0.1:19092', 'redpanda:9092']);
    expect(cfg.space).toEqual({
      url: 'http://127.0.0.1:18480',
      token: 'secret-token',
    });
    expect(cfg.observabilityConsumerAutostart).toBe(false);
  });

  it('rejects invalid CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART value', () => {
    process.env = {
      ...savedEnv,
      ...baseEnv,
      CORTEX_OBSERVABILITY_CONSUMER_AUTOSTART: 'yes',
    };

    expect(() => cortexConfig()).toThrow();
  });
});
