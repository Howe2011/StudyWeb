import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

// Note: @typescript-eslint/parser does not yet support TypeScript 7.0
// (upstream issue: typescript-eslint/typescript-eslint#10940).
// TypeScript typechecking runs via `npm run typecheck` (`tsc --noEmit`),
// while ESLint validates Firestore security rules and JavaScript config files.
export default [
  {
    ignores: [
      'dist/**/*',
      'build/**/*',
      'node_modules/**/*',
      'data/**/*',
      'public/**/*',
      'coverage/**/*',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-debugger': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-undef': 'error',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
];
