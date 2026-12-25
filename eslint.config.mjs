import js from '@eslint/js'
import ts from 'typescript-eslint'

export default [
  { ignores: ['dist/**', '**/.venv/**', 'coverage/**', 'vite.config.js', '**/*.d.ts'] },
  {
    files: ['src/**/*.{ts,tsx}', 'shared/**/*.ts', 'server/**/*.ts', '*.config.ts'],
    languageOptions: { parser: ts.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { '@typescript-eslint': ts.plugin },
    rules: {
      ...js.configs.recommended.rules,
      ...ts.configs.eslintRecommended.rules,
      // noUnusedLocals and noUnusedParameters run in both TS projects.
      'no-undef': 'off',
      'no-unused-vars': 'off',
      'no-redeclare': 'off',
      'no-dupe-class-members': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/no-duplicate-enum-values': 'error',
      '@typescript-eslint/no-non-null-asserted-optional-chain': 'error',
    },
  },
]
