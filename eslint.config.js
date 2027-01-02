import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import { importX } from 'eslint-plugin-import-x';
import n from 'eslint-plugin-n';
import promise from 'eslint-plugin-promise';
import unicorn from 'eslint-plugin-unicorn';
import path from 'node:path';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const servedAs = {
  interfaceVersion: 3,
  name: 'fusen-served-urls',
  resolve(source) {
    const match = /^\/_fusen\/(overlay|vendor)\/(.+)$/.exec(source);
    return match ? { found: true, path: path.resolve('web', match[1], match[2]) } : { found: false };
  },
};

export default defineConfig([
  globalIgnores([
    'node_modules/',
    '.claude/',
    '.tools/',
    '.wrangler/',
    'dist/',
    'web/vendor/',
    'site/public/',
    'demo/public/',
    'site/resources/',
  ]),

  {
    files: ['**/*.{js,mjs,ts}'],
    extends: [js.configs.recommended, unicorn.configs.recommended, promise.configs['flat/recommended']],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      eqeqeq: ['error', 'always'],
      'accessor-pairs': 'error',
      'array-callback-return': 'error',
      'consistent-return': 'error',
      'guard-for-in': 'error',
      'no-constructor-return': 'error',
      'no-duplicate-imports': 'error',
      'no-eval': 'error',
      'no-extend-native': 'error',
      'no-implicit-coercion': 'error',
      'no-implied-eval': 'error',
      'no-invalid-this': 'error',
      'no-loop-func': 'error',
      'no-new-func': 'error',
      'no-new-wrappers': 'error',
      'no-param-reassign': 'error',
      'no-promise-executor-return': 'error',
      'no-proto': 'error',
      'no-return-assign': 'error',
      'no-script-url': 'error',
      'no-self-compare': 'error',
      'no-sequences': 'error',
      'no-shadow': 'error',
      'no-template-curly-in-string': 'error',
      'no-throw-literal': 'error',
      'no-unmodified-loop-condition': 'error',
      'no-unreachable-loop': 'error',
      'no-unused-expressions': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'all' }],
      'no-use-before-define': ['error', { functions: false }],
      'no-useless-assignment': 'error',
      'prefer-promise-reject-errors': 'error',
      radix: 'error',
      'require-atomic-updates': 'error',
      'require-await': 'error',
      complexity: ['error', 12],
      'max-depth': ['error', 3],
      'max-lines-per-function': ['error', { max: 70, skipBlankLines: true, skipComments: true }],
      'max-nested-callbacks': ['error', 3],
      'max-params': ['error', 4],
      'class-methods-use-this': 'error',
      'dot-notation': 'error',
      'func-names': ['error', 'as-needed'],
      'grouped-accessor-pairs': 'error',
      'logical-assignment-operators': 'error',
      'no-array-constructor': 'error',
      'no-else-return': 'error',
      'no-empty-function': 'error',
      'no-extra-bind': 'error',
      'no-implicit-globals': 'error',
      'no-inner-declarations': 'error',
      'no-labels': 'error',
      'no-lone-blocks': 'error',
      'no-lonely-if': 'error',
      'no-multi-assign': 'error',
      'no-negated-condition': 'error',
      'no-nested-ternary': 'error',
      'no-new': 'error',
      'no-object-constructor': 'error',
      'no-undef-init': 'error',
      'no-unneeded-ternary': 'error',
      'no-useless-call': 'error',
      'no-useless-computed-key': 'error',
      'no-useless-concat': 'error',
      'no-useless-constructor': 'error',
      'no-useless-rename': 'error',
      'no-useless-return': 'error',
      'no-var': 'error',
      'object-shorthand': 'error',
      'operator-assignment': 'error',
      'prefer-arrow-callback': 'error',
      'prefer-const': 'error',
      'prefer-exponentiation-operator': 'error',
      'prefer-numeric-literals': 'error',
      'prefer-object-has-own': 'error',
      'prefer-object-spread': 'error',
      'prefer-regex-literals': 'error',
      'prefer-rest-params': 'error',
      'prefer-spread': 'error',
      'prefer-template': 'error',
      'symbol-description': 'error',
      yoda: 'error',

      'unicorn/name-replacements': 'off',
      'unicorn/no-null': 'off',
    },
  },

  {
    files: ['internal/agents/**', 'test/**', 'e2e/**', 'scripts/**', 'eslint.config.js'],
    extends: [n.configs['flat/recommended-module']],
    languageOptions: { globals: globals.node },
  },

  {
    files: ['test/**', 'e2e/**', 'scripts/**'],
    rules: { 'max-lines-per-function': 'off' },
  },

  {
    files: ['web/overlay/**', 'web/viewer/**', 'site/static/**', 'demo/static/**'],
    languageOptions: { globals: globals.browser },
    rules: { 'no-console': 'error' },
  },

  {
    files: ['web/worker/**'],
    languageOptions: {
      globals: {
        ...globals.serviceworker,
        HTMLRewriter: 'readonly',
        WebSocketPair: 'readonly',
        WebSocketRequestResponsePair: 'readonly',
      },
    },
    rules: {
      'unicorn/no-invalid-response-options': 'off',
      'class-methods-use-this': ['error', { exceptMethods: ['webSocketMessage', 'webSocketClose'] }],
    },
  },

  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
  },

  {
    files: ['**/*.{js,mjs}'],
    plugins: { '@typescript-eslint': tseslint.plugin },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: './jsconfig.json' },
    },
    rules: {
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', name: ['test', 'it', 'describe'], package: 'node:test' }] },
      ],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
    },
  },

  {
    // web/worker and Playwright's configs, guard and reporter are left out: Cloudflare and Playwright import them. So are
    // the demo's two files that the overlay imports through an import map.
    files: ['web/overlay/**', 'web/viewer/**', 'site/static/**', 'demo/static/**', 'test/**', 'e2e/**', 'scripts/**'],
    ignores: [
      'e2e/playwright.config.js',
      'e2e/demo.config.js',
      'e2e/guard.js',
      'e2e/report/status.js',
      'demo/static/standin/api.js',
      'demo/static/standin/live.js',
    ],
    plugins: { 'import-x': importX },
    settings: { 'import-x/resolver-next': [servedAs, importX.createNodeResolver()] },
    rules: {
      'import-x/no-unused-modules': [
        'error',
        { unusedExports: true, src: ['web', 'site/static', 'demo/static', 'test', 'e2e', 'scripts'] },
      ],
    },
  },

  prettier,
  { rules: { curly: ['error', 'all'] } },
]);
