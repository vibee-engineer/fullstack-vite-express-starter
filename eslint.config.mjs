import tsParser from '@typescript-eslint/parser';

/**
 * Lint rules that enforce architecture, not style (style is prettier's job).
 *
 * The session gate: client/src/auth is the ONE owner of "who is signed in".
 * Nothing outside it may call /api/auth/me or reach into its files.
 *
 * noInlineConfig: an `eslint-disable` comment can neither silence these rules
 * nor fail the run (a disable for a rule that is not loaded, e.g.
 * `@typescript-eslint/no-explicit-any`, only warns).
 */
const ME_MESSAGE =
  "Only client/src/auth may call /api/auth/me. Use useSession() or the '@/auth' loaders.";
// Regex source, anchored: '/auth/me' and '/api/auth/me' (optionally followed by ?, # or /),
// never '/auth/members' or '/oauth/me'.
const ME_ENDPOINT = String.raw`^(\/api)?\/auth\/me(?:[\/?#]|$)`;

export default [
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  // Global (no `files`), so it also covers .js/.mjs/.cjs: a disable comment can never fail lint.
  { linterOptions: { noInlineConfig: true } },
  {
    files: ['client/src/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@/auth/.+',
              message: "Import the session gate from '@/auth' only, not its internal files.",
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: `Literal[value=/${ME_ENDPOINT}/]`, message: ME_MESSAGE },
        { selector: `TemplateElement[value.raw=/${ME_ENDPOINT}/]`, message: ME_MESSAGE },
      ],
    },
  },
  {
    // The owner itself may do both; tests may mock the endpoint (MSW handlers, fetch stubs).
    files: [
      'client/src/auth/**/*.{ts,tsx}',
      'client/src/**/__tests__/**/*.{ts,tsx}',
      'client/src/**/*.test.{ts,tsx}',
      'client/src/test/**/*.{ts,tsx}',
    ],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // Only the owner may reach into its own files.
    files: ['client/src/auth/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': 'off' },
  },
];
