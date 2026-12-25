import js from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import { resolve } from 'node:path';

import { ownerImportStyle } from './scripts/owner-import-style.mjs';
import tsconfig from './tsconfig.json' with { type: 'json' };

export default [
  {
    ignores: [
      'build/**',
      'coverage/**',
      'node_modules/**',
      'src/generated/**',
      '**/*.spec.ts',
      '**/*.test.ts',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
        sourceType: 'module',
      },
      globals: {
        ...globals.node,
        ...globals.vitest,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      'no-unused-vars': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      'prefer-const': 'error',
      eqeqeq: 'error',
      curly: 'error',
      'no-duplicate-imports': 'error',
      'no-console': 'warn',
    },
  },
  {
    files: ['src/**/*.ts'],
    plugins: {
      'owner-import': ownerImportStyle({
        root: import.meta.dirname,
        paths: tsconfig.compilerOptions.paths,
        sourceRootFor: () => resolve(import.meta.dirname, 'src'),
      }),
    },
    rules: { 'owner-import/style': 'error' },
  },
  prettierRecommended,
];
