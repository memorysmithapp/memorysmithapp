/**
 * Lint configuration for the three projects. Deliberately thin: the rules that
 * carry architecture live in .dependency-cruiser.cjs and in the type system,
 * not here. What is left is what a linter is actually good at.
 */

import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/cdk.out/**',
      '**/coverage/**',
      '**/functional-report/**',
      '**/agent-eval/runs/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'smart'],
    },
  },
  {
    // The SPA runs in a browser and knows nothing about Node. A component
    // calls its hooks in the same order on every render, whatever it returns
    // early (#576).
    files: ['memorysmithapp-frontend/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
    },
  },
  {
    // A button is drawn by Button or ButtonLink, or by buttonClass where the
    // element has to be another (#544, ADR-032): its classes written by hand
    // were how a link dressed as a button came to underline.
    files: ['memorysmithapp-frontend/src/**/*.tsx'],
    ignores: ['**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXAttribute[name.name='className'] :matches(Literal, TemplateElement)[value=/(^|\\s|\\{)(button|bar-button)(\\s|$)/]",
          message: 'Draw a button with Button, ButtonLink or buttonClass (#544).',
        },
      ],
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node, ...globals.commonjs },
    },
  },
  {
    // A capture of the functional report is taken with every CSS animation at
    // its end: Playwright counts an element at opacity 0 as visible, so a menu
    // caught while it fades in is drawn half transparent (#430).
    files: ['tools/functional/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='screenshot']:not(:has(Property[key.name='animations']))",
          message: "Take the capture with { animations: 'disabled' } (#430).",
        },
      ],
    },
  },
  {
    // Tests may lean on non-null assertions to keep the arrange step readable.
    files: ['**/test/**/*.ts', '**/*.test.ts', '**/*.test.tsx'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
