/**
 * signInOwners.test.ts — each sign-in question has one owner. A second place
 * that answers one is a copy, and fails here.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const src = path.resolve(import.meta.dirname, '..');

const sources = (readdirSync(src, { recursive: true }) as string[])
  .map((f) => f.split(path.sep).join('/'))
  .filter((f) => f.endsWith('.ts') && !/(^|\/)(__tests__|test)\//.test(f))
  .map((file) => ({
    file,
    // Comments may name anything; only code counts.
    code: readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''),
  }));

const using = (pattern: RegExp) => sources.filter((s) => pattern.test(s.code)).map((s) => s.file);

describe('sign-in owners', () => {
  it('a session is created only by issueSession', () => {
    expect(using(/\.createSession\(/)).toEqual(['services/auth/index.ts']);
    const service = sources.find((s) => s.file === 'services/auth/index.ts')!.code;
    expect(service.match(/\.createSession\(/g)).toHaveLength(1);
    expect(service).toMatch(
      /function issueSession\([^{]*\{\s*assertSignInOn\(\);[\s\S]*?\.createSession\(/,
    );
  });

  it('the sign-in settings are read only by env.ts', () => {
    // Nothing can read them without importing the module, by name or whole.
    expect(using(/(from|import|require)\s*\(?\s*'[^']*config\/access'/)).toEqual(['env.ts']);
  });

  it("a browser's file key is made and named only in visitor.ts", () => {
    expect(using(/['`](__Host-)?fv_|'visitor:'/)).toEqual(['middleware/visitor.ts']);
  });

  it('/api/files never acts as the app itself', () => {
    expect(using(/\bappFiles\b/)).not.toContain('routes/files.ts');
  });

  it('every /api/files route names its guard', () => {
    const router = sources.find((s) => s.file === 'routes/files.ts')!.code;
    const routes = [...router.matchAll(/filesRouter\.(\w+)\(\s*([^,]+),\s*(\w+)/g)].map(
      ([, method, route, guard]) => `${method} ${route} ${guard}`,
    );
    expect(routes.sort()).toEqual([
      "delete '/:id' filesAccess",
      "get '/' filesAccess",
      "get '/:id' downloadAccess",
      "get '/:id/meta' filesAccess",
      "post '/' filesAccess",
    ]);
  });
});
