// e2e cortex: приложение в процессе, база `cortex_test` пересоздаётся в globalSetup.
const base = require('../jest.config.js');

module.exports = {
  ...base,
  rootDir: '..',
  roots: ['<rootDir>/test'],
  testRegex: '.*\\.e2e-spec\\.ts$',
  setupFiles: ['<rootDir>/test/setup/env.ts'],
  globalSetup: '<rootDir>/test/setup/global-setup.ts',
  transformIgnorePatterns: ['/node_modules/(?!.*(uuid|path-to-regexp|jose)/)'],
  maxWorkers: 1,
  testTimeout: 30000,
};
