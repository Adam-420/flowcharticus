import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// The core takes the time and randomness through ports, so that it can be tested
const noAmbientInputs = {
  'no-restricted-globals': [
    'error',
    { name: 'Date', message: 'Take the time through a port.' },
    { name: 'crypto', message: 'Take randomness through a port.' },
  ],
  'no-restricted-properties': [
    'error',
    { object: 'Math', property: 'random', message: 'Take randomness through a port.' },
    { object: 'globalThis', property: 'Date', message: 'Take the time through a port.' },
    { object: 'globalThis', property: 'crypto', message: 'Take randomness through a port.' },
  ],
};

/** Stops a layer importing from the layers outside it. */
const noImportsFrom = (...layers) => [
  'error',
  {
    patterns: layers.map((layer) => ({
      regex: `(^|/)${layer}(/|$)`,
      message: `This layer must not depend on ${layer}.`,
    })),
  },
];

export default defineConfig(
  globalIgnores(['dist/', 'coverage/']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      // A leading underscore marks a parameter as deliberately unused
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['src/domain/**/*.ts'],
    rules: {
      ...noAmbientInputs,
      'no-restricted-imports': noImportsFrom('application', 'adapters'),
    },
  },
  {
    files: ['src/application/**/*.ts'],
    rules: { ...noAmbientInputs, 'no-restricted-imports': noImportsFrom('adapters') },
  },
  // Last, so formatting is left to Prettier
  prettier,
);
