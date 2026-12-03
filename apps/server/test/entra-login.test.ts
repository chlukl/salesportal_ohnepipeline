/** Entra login start: Microsoft unreachable or tenant misconfigured → back to the login page, never a bare 500. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './helpers';

describe('entra login start', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({
      env: {
        AUTH_MODE: 'entra',
        PUBLIC_URL: 'http://localhost:3000',
        ENTRA_TENANT_ID: '11111111-1111-1111-1111-111111111111',
        ENTRA_CLIENT_ID: '22222222-2222-2222-2222-222222222222',
        ENTRA_CLIENT_SECRET: 'test-secret',
        TOKEN_ENC_KEY: Buffer.alloc(32, 5).toString('base64'),
      },
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await t?.close();
  });

  it('redirects to /login?fehler=microsoft when discovery fails, and retries on the next click', async () => {
    const fetchMock = vi.fn(async () => new Response('{"error":"invalid_tenant"}', { status: 400, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    for (let i = 0; i < 2; i++) {
      const res = await t.app.inject({ method: 'GET', url: '/api/auth/login?returnTo=%2F' });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/login?fehler=microsoft');
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    // A failed discovery is not cached: each click tries Microsoft again.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
