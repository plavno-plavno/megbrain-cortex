import { ConfigService } from '@nestjs/config';
import { AllConfigType } from '@config/config.type';
import { TypeOrmConfigService } from './typeorm-config.service';

describe('TypeOrmConfigService', () => {
  const makeService = (overrides: Record<string, unknown> = {}) => {
    const values: Record<string, unknown> = {
      'database.type': 'postgres',
      'database.host': 'localhost',
      'database.port': 5432,
      'database.username': 'postgres',
      'database.password': 'secret',
      'database.name': 'cortex',
      'database.synchronize': false,
      'database.sslEnabled': false,
      ...overrides,
    };

    const configService = {
      get: jest.fn((key: string) => values[key]),
    } as unknown as ConfigService<AllConfigType>;

    return new TypeOrmConfigService(configService);
  };

  it('passes configured maxConnections and pool timeouts into extra', () => {
    const service = makeService({
      'database.maxConnections': 40,
      'database.idleTimeoutMillis': 45_000,
      'database.connectionTimeoutMillis': 7_500,
    });

    const options = service.createTypeOrmOptions() as {
      extra: Record<string, unknown>;
    };

    expect(options.extra.max).toBe(40);
    expect(options.extra.idleTimeoutMillis).toBe(45_000);
    expect(options.extra.connectionTimeoutMillis).toBe(7_500);
    expect(options.extra.ssl).toBeUndefined();
  });

  it('uses positive defaults and preserves ssl configuration in extra', () => {
    const service = makeService({
      'database.sslEnabled': true,
      'database.rejectUnauthorized': true,
      'database.ca': 'CA_PEM',
      'database.key': 'KEY_PEM',
      'database.cert': 'CERT_PEM',
    });

    const options = service.createTypeOrmOptions() as {
      extra: Record<string, unknown>;
    };

    expect(options.extra.max).toBe(100);
    expect(options.extra.idleTimeoutMillis).toBe(30_000);
    expect(options.extra.connectionTimeoutMillis).toBe(5_000);
    expect(options.extra.ssl).toEqual({
      rejectUnauthorized: true,
      ca: 'CA_PEM',
      key: 'KEY_PEM',
      cert: 'CERT_PEM',
    });
  });
});
