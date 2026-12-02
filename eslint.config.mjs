import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/**
 * Lint rules that enforce architecture, not style (style is prettier's job).
 *
 * The session gate: client/src/auth is the ONE owner of "who is signed in".
 * Nothing outside it may call /api/auth/me or reach into its files.
 */
const ME_ENDPOINT = String.raw`auth\/me`; // regex source for the selectors below

export default tseslint.config(
  { linterOptions: { reportUnusedDisableDirectives: 'off' } },
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  {
    files: ['client/src/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    // Registered (no rules on) so the existing `eslint-disable react-hooks/...` comments resolve.
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // Use `@/auth` (sessionQuery, requireSession, publicOnly, useSession).
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@/auth/.+',
              message: "Import the session gate from '@/auth' only, not its internal files.",
            },
            {
              regex: '^(\\.{1,2}/)+auth/.+',
              message: "Import the session gate from '@/auth' only, not its internal files.",
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: `Literal[value=/${ME_ENDPOINT}/]`,
          message:
            "Only client/src/auth may call /api/auth/me. Use useSession() or '@/auth' loaders.",
        },
        {
          selector: `TemplateElement[value.raw=/${ME_ENDPOINT}/]`,
          message:
            "Only client/src/auth may call /api/auth/me. Use useSession() or '@/auth' loaders.",
        },
      ],
    },
  },
  {
    // The owner itself, and its tests, may do both.
    files: ['client/src/auth/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-syntax': 'off' },
  },
);
