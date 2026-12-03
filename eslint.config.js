import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Architecture checks for packages/core (Req 6.7, 15.11, 16.12, 17.1).
// The core must stay free of cloud SDKs, network access, and direct wall-clock reads.
const NETWORK_MODULES = [
  'http',
  'https',
  'net',
  'node:http',
  'node:https',
  'node:net',
  'undici',
  'axios',
  'node-fetch',
];

const bannedPaths = NETWORK_MODULES.map((name) => ({
  name,
  message: 'packages/core must not use network libraries; go through a port (Req 16.12).',
}));

// Anything that is not a relative import, `node:crypto`, or `temporal-polyfill` is a third-party
// package or adapter and is denied (`temporal-polyfill` is handled separately below).
const THIRD_PARTY_REGEX = '^(?!\\.{1,2}(/|$)|node:crypto$|temporal-polyfill$)';

const thirdPartyPattern = {
  regex: THIRD_PARTY_REGEX,
  message:
    'packages/core may only import relative modules, node:crypto, and (in time/) temporal-polyfill.',
};

const awsPattern = {
  group: [
    '@aws-sdk/*',
    'aws-sdk',
    '@smithy/*',
    '@aws-lambda-powertools/*',
    'aws-cdk-lib',
    'aws-cdk-lib/*',
  ],
  message: 'packages/core must not import the AWS SDK; use StoragePort (Req 16.12).',
};

const temporalPattern = {
  group: ['temporal-polyfill', 'temporal-polyfill/*'],
  message: 'Only packages/core/src/time/** may import temporal-polyfill (ADR 0011, Req 15.11).',
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/cdk.out/**', '**/node_modules/**', 'BookBone icons/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // General core restrictions.
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: bannedPaths, patterns: [awsPattern, temporalPattern, thirdPartyPattern] },
      ],
    },
  },

  // time/ is the only place that may import temporal-polyfill. A later block replaces the rule
  // options for these files, so the temporal pattern is simply omitted here.
  {
    files: ['packages/core/src/time/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: bannedPaths, patterns: [awsPattern, thirdPartyPattern] },
      ],
    },
  },

  // No direct wall-clock reads or network calls in domain logic and the engine (Req 17.1).
  {
    files: ['packages/core/src/domain/**/*.ts', 'packages/core/src/engine.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Network access is not allowed in the core (Req 16.12).' },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Date',
          property: 'now',
          message: 'Use ClockPort instead of Date.now (Req 17.1).',
        },
        {
          object: 'globalThis',
          property: 'fetch',
          message: 'Network access is not allowed in the core (Req 16.12).',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Use ClockPort instead of new Date() (Req 17.1).',
        },
      ],
    },
  },

  // Adapters, tests, and test helpers may use stdout, fake clocks, and dev dependencies.
  {
    files: [
      'packages/core/src/adapters/**/*.ts',
      'packages/core/src/test/**/*.ts',
      'packages/core/src/**/*.test.ts',
      'packages/core/src/**/*.property.test.ts',
    ],
    rules: {
      'no-restricted-imports': 'off',
      'no-restricted-globals': 'off',
      'no-restricted-properties': 'off',
      'no-restricted-syntax': 'off',
    },
  },
);
