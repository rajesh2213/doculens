import type { Express } from 'express';
import type { Response } from 'supertest';
import request from 'supertest';
import { expect } from 'vitest';
import { env, SESSION_TTL_MS } from '../config/env.js';
import {
  TEST_CLIENT_HEADER,
  TEST_CLIENT_TRUSTED_VALUE,
} from '../middleware/require-origin.js';

const cookieName = env.SESSION_COOKIE_NAME;

/** Browser-like mutating request: exact WEB_URL Origin. */
export function withBrowserOrigin(req: request.Test): request.Test {
  return req.set('Origin', env.WEB_URL);
}

/** Explicit test-only trusted non-browser client (NODE_ENV=test only). */
export function withTrustedTestClient(req: request.Test): request.Test {
  return req.set(TEST_CLIENT_HEADER, TEST_CLIENT_TRUSTED_VALUE);
}

export function extractSessionCookie(
  setCookie: string | string[] | undefined,
): string | undefined {
  if (!setCookie) return undefined;
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  const match = values.find((value) => value.startsWith(`${cookieName}=`));
  if (!match) return undefined;
  return match.split(';')[0];
}

export function getSetCookieHeaders(response: Response): string[] {
  const header = response.headers['set-cookie'];
  if (!header) return [];
  return Array.isArray(header) ? header : [header];
}

export function findSessionSetCookie(response: Response): string | undefined {
  return getSetCookieHeaders(response).find((value) => value.startsWith(`${cookieName}=`));
}

export function assertSessionCookieAttributes(setCookieHeader: string): void {
  expect(setCookieHeader).toMatch(/HttpOnly/i);
  expect(setCookieHeader).toMatch(/Path=\//i);
  expect(setCookieHeader).toMatch(/SameSite=Lax/i);

  const maxAgeMatch = setCookieHeader.match(/Max-Age=(\d+)/i);
  expect(maxAgeMatch).toBeTruthy();
  const maxAgeSeconds = Number(maxAgeMatch?.[1]);
  const expectedSeconds = Math.floor(SESSION_TTL_MS / 1000);
  // Allow small clock skew / rounding.
  expect(maxAgeSeconds).toBeGreaterThan(expectedSeconds - 5);
  expect(maxAgeSeconds).toBeLessThanOrEqual(expectedSeconds);
}

export function assertClearedSessionCookie(setCookieHeader: string): void {
  expect(setCookieHeader).toMatch(new RegExp(`^${cookieName}=`));
  expect(setCookieHeader).toMatch(/HttpOnly/i);
  expect(setCookieHeader).toMatch(/Path=\//i);
  expect(setCookieHeader).toMatch(/SameSite=Lax/i);

  const maxAgeMatch = setCookieHeader.match(/Max-Age=(\d+)/i);
  const expiresMatch = setCookieHeader.match(/Expires=([^;]+)/i);

  const clearedByMaxAge = maxAgeMatch !== null && Number(maxAgeMatch[1]) === 0;
  const expiresValue = expiresMatch?.[1];
  const clearedByExpires =
    expiresValue !== undefined && new Date(expiresValue).getTime() <= Date.now();

  expect(clearedByMaxAge || clearedByExpires).toBe(true);
}

export async function registerWithBrowser(
  app: Express,
  email: string,
  password = 'password123',
  name?: string,
) {
  const response = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
    email,
    password,
    ...(name !== undefined ? { name } : { name: email.split('@')[0] }),
  });

  return response;
}
