// Lint rules aimed at real bugs (floating promises, unused code, unsafe
// patterns), not style – formatting is left to the existing code style.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'examples/**', 'release/**', 'samples/**', '**/*.d.ts', 'desktop/node_modules/**', 'desktop/core/**', 'desktop/release/**', 'desktop/test-output/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-control-regex': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  },
  {
    files: ['scripts/**/*.mjs', 'bin/**/*.js', 'eslint.config.js'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly' } },
  },
  {
    // Kurultay's own part in OpenCode: OpenCode runs it (Bun)
    files: ['agents/**/*.js'],
    languageOptions: { globals: { process: 'readonly', structuredClone: 'readonly' } },
    rules: { '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }] },
  },
  {
    // the desktop window: a browser page (no Node), talking to the app through window.kurultay
    files: ['desktop/renderer/**/*.js'],
    languageOptions: { sourceType: 'module', globals: { window: 'readonly', document: 'readonly', location: 'readonly', history: 'readonly', Node: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', console: 'readonly', Blob: 'readonly', FileReader: 'readonly', Image: 'readonly', OffscreenCanvas: 'readonly', TextDecoder: 'readonly', createImageBitmap: 'readonly' } },
  },
  {
    // the desktop app's main process, its scripts and its UI test (Node, Electron)
    files: ['desktop/*.mjs', 'desktop/*.cjs', 'desktop/scripts/**/*.mjs', 'desktop/test/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly', globalThis: 'readonly', setTimeout: 'readonly', require: 'readonly', // in page.evaluate callbacks of the UI test
      document: 'readonly', location: 'readonly', window: 'readonly', Blob: 'readonly', Image: 'readonly', OffscreenCanvas: 'readonly' } },
  },
  {
    files: ['desktop/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
