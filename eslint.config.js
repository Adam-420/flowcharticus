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

const folder = (name) => ({
  path: `(^|/)${name}(/|$)`,
  message: `This layer must not depend on ${name}.`,
});

// Adapters reach the application only through its ports, and the pure interaction machine
const applicationInternals = {
  path: '(^|/)application/(?!(inbound-ports|ports|interaction)([.][jt]s)?$)',
  message: 'Depend on a port, not on the store or other application code.',
};

/**
 * Stops files importing the given modules, whether by an import statement, import() or an
 * inline import('...') type.
 */
const forbidImports = (...targets) => ({
  'no-restricted-imports': [
    'error',
    { patterns: targets.map(({ path, message }) => ({ regex: path, message })) },
  ],
  'no-restricted-syntax': [
    'error',
    ...targets.flatMap(({ path, message }) => {
      // A slash would end the pattern inside a selector
      const pattern = path.replaceAll('/', '\\x2F');
      return ['ImportExpression', 'TSImportType'].map((node) => ({
        selector: `${node} Literal[value=/${pattern}/]`,
        message,
      }));
    }),
    // Otherwise a path put together at run time could not be checked
    { selector: "ImportExpression[source.type!='Literal']", message: 'Import a fixed path.' },
  ],
});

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
    rules: { ...noAmbientInputs, ...forbidImports(folder('application'), folder('adapters')) },
  },
  {
    files: ['src/application/**/*.ts'],
    rules: { ...noAmbientInputs, ...forbidImports(folder('adapters')) },
  },
  // Adapters do not depend on one another; main.ts is where they are put together
  {
    files: ['src/adapters/ui/**/*.ts'],
    rules: forbidImports(applicationInternals, folder('storage'), folder('browser')),
  },
  {
    files: ['src/adapters/storage/**/*.ts'],
    rules: forbidImports(applicationInternals, folder('ui'), folder('browser')),
  },
  {
    files: ['src/adapters/browser/**/*.ts'],
    rules: forbidImports(applicationInternals, folder('ui'), folder('storage')),
  },
  {
    files: ['src/adapters/ui-ports.ts'],
    rules: forbidImports(applicationInternals, folder('ui'), folder('storage'), folder('browser')),
  },
  // Last, so formatting is left to Prettier
  prettier,
);
