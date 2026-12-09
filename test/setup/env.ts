// Окружение e2e: переменные из `.env`, но своя база (по умолчанию `cortex_test`) — рабочая не трогается.
import dotenv from 'dotenv';

dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);
process.env.DATABASE_NAME = process.env.DATABASE_TEST_NAME ?? 'cortex_test';
process.env.CORTEX_OPERATOR_EMAIL ??= 'operator@megabrain.local';
process.env.CORTEX_OPERATOR_PASSWORD ??= 'operator-e2e-password';
process.env.CORTEX_TENANT ??= 'acme';
process.env.CORTEX_KEY_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString(
  'base64',
);
process.env.NODE_ENV ??= 'test';
// Синхронизация с AD по расписанию в тестах не запускается: тесты вызывают её явно.
process.env.CORTEX_DIRECTORY_SCHEDULE = 'off';
