// Jest config generated so the module aliases always track tsconfig.json —
// previously the mapper was hand-maintained in package.json and drifted out of
// sync (missing @cartModule, @forgotModule, … which broke unrelated suites).
const fs = require('fs');
const path = require('path');
const { pathsToModuleNameMapper } = require('ts-jest');

// tsconfig.json is JSONC (allows // and /* */ comments); strip them so the
// plain JSON.parse below succeeds regardless of comments added later.
const rawTsconfig = fs.readFileSync(path.join(__dirname, 'tsconfig.json'), 'utf8');
const strippedTsconfig = rawTsconfig
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:"'])\/\/.*$/gm, '$1');
const { compilerOptions } = JSON.parse(strippedTsconfig);

module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  roots: ['<rootDir>/src'],
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    // allowJs so ts-jest can also transpile the ESM-only deps below
    '^.+\\.(t|j)s$': ['ts-jest', { tsconfig: { allowJs: true, module: 'commonjs' } }],
  },
  // node_modules is not transformed by default, but `uuid` (v13) ships ESM only
  // and is imported by src — let ts-jest transpile it instead of choking on it.
  transformIgnorePatterns: [
    '/node_modules/(?!.*(uuid|path-to-regexp|jose|ai|@ai-sdk|@standard-schema|eventsource-parser|@vercel|zod|@workflow/serde)/)',
  ],
  collectCoverageFrom: ['src/**/*.(t|j)s'],
  coverageDirectory: '<rootDir>/coverage',
  testEnvironment: 'node',
  moduleNameMapper: {
    // bare `src/...` absolute imports (resolved via tsconfig baseUrl at build)
    '^src/(.*)$': '<rootDir>/src/$1',
    // every @alias/* from tsconfig.compilerOptions.paths
    ...pathsToModuleNameMapper(compilerOptions.paths || {}, {
      prefix: '<rootDir>/',
    }),
  },
};
