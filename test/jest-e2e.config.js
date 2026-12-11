// e2e cortex: in-process application, `cortex_test` database is recreated in globalSetup.
const base = require('../jest.config.js');

module.exports = {
  ...base,
  rootDir: '..',
  roots: ['<rootDir>/test'],
  testRegex: '.*\\.e2e-spec\\.ts$',
  setupFiles: ['<rootDir>/test/setup/env.ts'],
  globalSetup: '<rootDir>/test/setup/global-setup.ts',
  transformIgnorePatterns: [
    '/node_modules/(?!.*(uuid|path-to-regexp|jose|ai|@ai-sdk|@standard-schema|eventsource-parser|@vercel|zod|@workflow/serde)/)',
  ],
  maxWorkers: 1,
  testTimeout: 30000,
};
