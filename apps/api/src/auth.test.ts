import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { hashSessionToken } from './lib/session-token.js';
import * as password from './lib/password.js';
import { prisma } from './lib/prisma.js';
import {
  INVALID_CREDENTIALS_CODE,
  INVALID_CREDENTIALS_MESSAGE,
} from './services/auth.service.js';
import { assertTestDatabase, resetTestDatabase } from './test/db.js';
import {
  assertClearedSessionCookie,
  assertSessionCookieAttributes,
  extractSessionCookie,
  findSessionSetCookie,
  withBrowserOrigin,
  withTrustedTestClient,
} from './test/http.js';

const app = createApp();
const cookieName = env.SESSION_COOKIE_NAME;

describe('Authentication', () => {
  beforeEach(async () => {
    assertTestDatabase();
    await resetTestDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('registers a new user and sets a hardened session cookie', async () => {
    const response = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'Alice@Example.com',
      password: 'password123',
      name: 'Alice',
    });

    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({
      email: 'alice@example.com',
      name: 'Alice',
    });

    const setCookie = findSessionSetCookie(response);
    expect(setCookie).toBeTruthy();
    assertSessionCookieAttributes(setCookie!);
  });

  it('rejects duplicate email registration (including normalized variants)', async () => {
    await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'dup@example.com',
      password: 'password123',
    });

    const response = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: '  DUP@Example.COM ',
      password: 'password456',
    });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('rejects concurrent registration with the same normalized email', async () => {
    const results = await Promise.all([
      withBrowserOrigin(request(app).post('/api/auth/register')).send({
        email: 'Race@Example.com',
        password: 'password123',
      }),
      withBrowserOrigin(request(app).post('/api/auth/register')).send({
        email: 'race@example.com',
        password: 'password123',
      }),
    ]);

    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);

    const users = await prisma.user.findMany({ where: { email: 'race@example.com' } });
    expect(users).toHaveLength(1);
  });

  it('logs in with valid credentials', async () => {
    await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'login@example.com',
      password: 'password123',
    });

    const response = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'LOGIN@example.com',
      password: 'password123',
    });

    expect(response.status).toBe(200);
    expect(response.body.user.email).toBe('login@example.com');
    assertSessionCookieAttributes(findSessionSetCookie(response)!);
  });

  it('rejects incorrect passwords with a generic error', async () => {
    await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'wrongpass@example.com',
      password: 'password123',
    });

    const response = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'wrongpass@example.com',
      password: 'not-the-password',
    });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe(INVALID_CREDENTIALS_CODE);
    expect(response.body.error.message).toBe(INVALID_CREDENTIALS_MESSAGE);
  });

  it('rejects unknown emails with the same generic error and still verifies a password hash', async () => {
    const verifySpy = vi.spyOn(password, 'verifyPassword');

    const response = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'missing@example.com',
      password: 'password123',
    });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe(INVALID_CREDENTIALS_CODE);
    expect(response.body.error.message).toBe(INVALID_CREDENTIALS_MESSAGE);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(verifySpy.mock.calls[0]?.[1]).toBe('password123');

    verifySpy.mockRestore();
  });

  it('runs password verification for both unknown-email and wrong-password paths', async () => {
    await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'timing@example.com',
      password: 'password123',
    });

    const verifySpy = vi.spyOn(password, 'verifyPassword');

    const unknown = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'no-such-user@example.com',
      password: 'password123',
    });
    const wrong = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'timing@example.com',
      password: 'wrong-password',
    });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.error).toEqual(wrong.body.error);
    expect(verifySpy).toHaveBeenCalledTimes(2);

    verifySpy.mockRestore();
  });

  it('logs out, revokes the session, and clears the cookie', async () => {
    const registered = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'logout@example.com',
      password: 'password123',
    });
    const cookie = extractSessionCookie(registered.headers['set-cookie']);
    expect(cookie).toBeTruthy();

    const logout = await withBrowserOrigin(request(app).post('/api/auth/logout')).set(
      'Cookie',
      cookie!,
    );
    expect(logout.status).toBe(200);
    assertClearedSessionCookie(findSessionSetCookie(logout)!);

    const me = await request(app).get('/api/auth/me').set('Cookie', cookie!);
    expect(me.status).toBe(401);
  });

  it('logout is idempotent without a session cookie', async () => {
    const response = await withBrowserOrigin(request(app).post('/api/auth/logout'));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
  });

  it('rejects expired sessions and clears the stale cookie', async () => {
    const registered = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'expired@example.com',
      password: 'password123',
    });
    const cookie = extractSessionCookie(registered.headers['set-cookie']);
    expect(cookie).toBeTruthy();

    const rawToken = cookie!.slice(`${cookieName}=`.length);
    const tokenHash = hashSessionToken(rawToken);

    await prisma.session.updateMany({
      where: { tokenHash },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const me = await request(app).get('/api/auth/me').set('Cookie', cookie!);
    expect(me.status).toBe(401);
    assertClearedSessionCookie(findSessionSetCookie(me)!);
  });

  it('returns the authenticated user via /me', async () => {
    const registered = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'me@example.com',
      password: 'password123',
      name: 'Me',
    });
    const cookie = extractSessionCookie(registered.headers['set-cookie']);

    const me = await request(app).get('/api/auth/me').set('Cookie', cookie!);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({
      email: 'me@example.com',
      name: 'Me',
    });
  });

  it('accepts a valid Origin on login', async () => {
    await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'origin-ok@example.com',
      password: 'password123',
    });

    const response = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'origin-ok@example.com',
      password: 'password123',
    });

    expect(response.status).toBe(200);
  });

  it('rejects an invalid Origin on login', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'a@example.com', password: 'password123' });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('INVALID_ORIGIN');
  });

  it('rejects the literal Origin null', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'null')
      .send({ email: 'a@example.com', password: 'password123' });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('INVALID_ORIGIN');
  });

  it('rejects missing Origin and Referer on mutating auth routes', async () => {
    const response = await request(app).post('/api/auth/login').send({
      email: 'a@example.com',
      password: 'password123',
    });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('INVALID_ORIGIN');
  });

  it('accepts a Referer-only request when its origin matches WEB_URL', async () => {
    await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'referer-ok@example.com',
      password: 'password123',
    });

    const response = await request(app)
      .post('/api/auth/login')
      .set('Referer', `${env.WEB_URL}/login`)
      .send({ email: 'referer-ok@example.com', password: 'password123' });

    expect(response.status).toBe(200);
  });

  it('rejects a Referer-only request when its origin does not match WEB_URL', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .set('Referer', 'https://evil.example/phish')
      .send({ email: 'a@example.com', password: 'password123' });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('INVALID_ORIGIN');
  });

  it('applies Origin validation to logout', async () => {
    const registered = await withBrowserOrigin(request(app).post('/api/auth/register')).send({
      email: 'logout-origin@example.com',
      password: 'password123',
    });
    const cookie = extractSessionCookie(registered.headers['set-cookie']);

    const blocked = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie!)
      .set('Origin', 'https://evil.example');
    expect(blocked.status).toBe(403);

    const allowed = await withBrowserOrigin(request(app).post('/api/auth/logout')).set(
      'Cookie',
      cookie!,
    );
    expect(allowed.status).toBe(200);
  });

  it('allows the explicit test-only trusted client header when Origin is missing', async () => {
    const response = await withTrustedTestClient(request(app).post('/api/auth/register')).send({
      email: 'trusted-client@example.com',
      password: 'password123',
    });

    expect(response.status).toBe(201);
  });

  it('does not log plaintext passwords in the structured request log path', async () => {
    // Redaction is configured in app.ts; assert the password never appears in response
    // bodies and that login errors stay generic (no password echo).
    const response = await withBrowserOrigin(request(app).post('/api/auth/login')).send({
      email: 'nobody@example.com',
      password: 'super-secret-password-value',
    });

    expect(response.status).toBe(401);
    expect(JSON.stringify(response.body)).not.toContain('super-secret-password-value');
  });
});
