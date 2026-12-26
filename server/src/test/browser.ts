/**
 * browser.ts: one supertest agent is one browser on http://localhost.
 *
 * A browser there keeps and sends `Secure` cookies over plain http (the file
 * key is one); the cookie jar under supertest only does so for an https URL.
 */

import type { Express } from 'express';
import request from 'supertest';

type Jar = { getCookies: (access: { secure: boolean }) => unknown };

export function browser(app: Express): ReturnType<typeof request.agent> {
  const agent = request.agent(app);
  const { jar } = agent as unknown as { jar: Jar };
  const getCookies = jar.getCookies.bind(jar);
  jar.getCookies = (access) => getCookies(Object.assign(access, { secure: true }));
  return agent;
}
