import path from 'node:path';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

/**
 * Runs the repo's real eslint.config.mjs over sample files. Keeps the session-gate
 * rule from drifting: what must error, and what everyday code must NOT trip.
 */
const root = path.resolve(import.meta.dirname, '../../../..');
const eslint = new ESLint({ cwd: root, overrideConfigFile: path.join(root, 'eslint.config.mjs') });

async function lint(code: string, file: string) {
  const results = await eslint.lintText(code, { filePath: path.join(root, file) });
  const result = results[0];
  if (!result) throw new Error('eslint returned no result (file ignored?)');
  return result;
}
const errors = async (code: string, file = 'client/src/pages/Sample.tsx') =>
  (await lint(code, file)).messages.filter((m) => m.severity === 2).map((m) => m.ruleId);

it.each([
  ['axios call to /api/auth/me', "api.get('/api/auth/me');"],
  ['relative /auth/me with the api base', "api.get('/auth/me');"],
  ['template literal', 'fetch(`/api/auth/me?x=${1}`);'],
  ['deep @/auth import', "import { sessionQuery } from '@/auth/session';"],
  [
    'a disable comment does not bypass the rule',
    "// eslint-disable-next-line no-restricted-syntax\napi.get('/auth/me');",
  ],
])('errors: %s', async (_name, code) => {
  const found = await errors(code);
  expect(found.length).toBeGreaterThan(0);
  expect(found.every((id) => id?.startsWith('no-restricted'))).toBe(true);
});

it.each([
  ['/auth/members', "api.get('/auth/members');"],
  ['/oauth/me', "api.get('/oauth/me');"],
  ['/api/auth/memo', "api.get('/api/auth/memo');"],
  ["the '@/auth' barrel", "import { useSession } from '@/auth';"],
  ["an agent's own relative auth folder", "import { LoginForm } from './auth/LoginForm';"],
  [
    'an existing eslint-disable for a rule that is not loaded',
    '// eslint-disable-next-line @typescript-eslint/no-explicit-any\nconst x: any = 1;\nexport { x };',
  ],
])('passes: %s', async (_name, code) => {
  expect(await errors(code)).toEqual([]);
});

it('the owner folder and test files may use the endpoint', async () => {
  expect(await errors("api.get('/auth/me');", 'client/src/auth/session.ts')).toEqual([]);
  expect(
    await errors("handlers = ['/api/auth/me'];", 'client/src/pages/__tests__/x.test.tsx'),
  ).toEqual([]);
  expect(await errors("handlers = ['/api/auth/me'];", 'client/src/test/handlers.ts')).toEqual([]);
});

it('a .js file: a disable comment for an unloaded rule does not fail, a real error still does', async () => {
  const ok = await errors(
    '// eslint-disable-next-line @typescript-eslint/no-explicit-any\nexport const x = 1;\n',
    'server/scripts/tool.js',
  );
  expect(ok).toEqual([]);
  // A real problem (a syntax error) in a .js file still fails lint.
  expect((await errors('export const = ;', 'server/scripts/tool.js')).length).toBeGreaterThan(0);
});
