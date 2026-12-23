/**
 * signedInAgent.ts — a supertest agent that is already signed in, for tests of
 * routes that need a session (files). Registers a user through the real
 * /api/auth/register route, so the session cookie is the real one. The caller
 * installs the memory auth repository first (setAuthRepository).
 */

import type { Express } from 'express';
import request from 'supertest';

export async function signedInAgent(app: Express, email = 'files-user@example.com') {
  const agent = request.agent(app);
  await agent.post('/api/auth/register').send({ email, password: 'password123' }).expect(201);
  return agent;
}
