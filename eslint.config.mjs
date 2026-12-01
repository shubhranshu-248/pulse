// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/out/**', '**/dist/**', '**/node_modules/**', 'eval/**', '**/*.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      // R5: no `any` without a comment explaining why (use an eslint-disable line with the reason).
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
    },
  },
  {
    // DSP hot loops index typed arrays whose bounds the loop guarantees; with noUncheckedIndexedAccess
    // that needs `x[i]!`. Allowed here only (engine, render, scenes, tools, tests), not in app/UI code.
    files: [
      'packages/pulse-engine/src/**/*.ts',
      'packages/pulse-render/src/**/*.ts',
      'packages/pulse-scenes/src/**/*.ts',
      'apps/desktop/src/renderer/src/render/**/*.ts',
      'tools/**/*.ts',
      '**/*.test.ts',
    ],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
);
