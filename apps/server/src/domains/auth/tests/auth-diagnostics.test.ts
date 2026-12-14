import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import appInit from '#src/app-init.js';

import authRoutes from '../routes.js';

const directories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function createApp(writeFailure = false, enabled = true) {
  const directory = await mkdtemp(join(tmpdir(), 'budget-auth-diagnostics-'));
  directories.push(directory);
  const environment = {
    DATABASE_URL: 'file:' + join(directory, 'test.db').replaceAll('\\', '/'),
    PORT: '3000',
    JWT_SECRET: 'diagnostics-test-secret',
    FRONTEND_URL: 'http://localhost:3001',
    NODE_ENV: 'test',
    TELEGRAM_BOT_TOKEN: 'diagnostics-test-token',
    AUTH_DIAGNOSTICS_ENABLED: String(enabled),
    AUTH_DIAGNOSTICS_DIRECTORY: writeFailure
      ? join(directory, 'file')
      : enabled
        ? directory
        : join(directory, 'disabled-journal')
  };
  if (writeFailure)
    await writeFile(environment.AUTH_DIAGNOSTICS_DIRECTORY, 'blocked');
  for (const [key, value] of Object.entries(environment))
    vi.stubEnv(key, value);
  const app = await appInit();
  app.get('/test-expired-token', (_request, reply) =>
    reply.accessJwtSign({ userId: 1, exp: 1 })
  );
  await app.register(authRoutes, { prefix: '/api/v1/auth' });
  await app.ready();
  return { app, directory };
}

function event() {
  return {
    eventId: '00000000-0000-4000-8000-000000000001',
    tabId: '00000000-0000-4000-8000-000000000002',
    pageId: '00000000-0000-4000-8000-000000000003',
    sequence: 1,
    occurredAt: '2026-12-12T10:00:00.000Z',
    event: 'page_loaded',
    buildVersion: 'test',
    displayMode: 'browser',
    online: true,
    visibility: 'visible'
  };
}

async function journalText(directory: string) {
  const files = await readdir(directory);
  return (
    await Promise.all(
      files
        .filter((file) => file.endsWith('.jsonl'))
        .map((file) => readFile(join(directory, file), 'utf8'))
    )
  ).join('\n');
}

describe('auth diagnostic HTTP boundary', () => {
  it.each(['missing', 'expired', 'invalid'] as const)(
    'keeps the same %s JWT response with diagnostics enabled and disabled',
    async (reason) => {
      const responses: Array<{ status: number; body: unknown }> = [];
      for (const enabled of [true, false]) {
        const { app } = await createApp(false, enabled);
        try {
          const token =
            reason === 'expired'
              ? (await app.inject('/test-expired-token')).body
              : 'SECRET_JWT_MARKER';
          const response = await app.inject({
            method: 'GET',
            url: '/api/v1/auth/me',
            ...(reason === 'missing'
              ? {}
              : { headers: { cookie: `accessToken=${token}` } })
          });
          expect(response.statusCode).toBe(401);
          responses.push({
            status: response.statusCode,
            body: response.json()
          });
        } finally {
          await app.close();
        }
      }
      expect(responses[0]).toEqual(responses[1]);
    }
  );

  it('discards an old tab batch while disabled without creating a journal and preserves auth failures', async () => {
    const { app, directory } = await createApp(false, false);
    try {
      const batch = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: { events: [event()] }
      });
      expect(batch.statusCode).toBe(200);
      expect(batch.json()).toEqual({ success: true });
      const legacy = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: {
          event: 'auth_callback',
          buildVersion: 'test',
          displayMode: 'browser',
          online: true
        }
      });
      expect(legacy.statusCode).toBe(200);
      expect(legacy.json()).toEqual({ success: true });
      for (const [method, url] of [
        ['GET', '/api/v1/auth/me'],
        ['POST', '/api/v1/auth/refresh'],
        ['POST', '/api/v1/auth/logout']
      ] as const) {
        const response = await app.inject({ method, url });
        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({ statusCode: 401 });
      }
    } finally {
      await app.close();
    }
    expect(await readdir(directory)).not.toContain('disabled-journal');
    expect(await journalText(directory)).toBe('');
  });

  it('does not access even an unwritable journal while disabled', async () => {
    const { app, directory } = await createApp(true, false);
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: { events: [event()] }
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true });
    } finally {
      await app.close();
    }
    expect(await readFile(join(directory, 'file'), 'utf8')).toBe('blocked');
    expect(await journalText(directory)).toBe('');
  });
  it('recognizes replayed event IDs without duplicating a user action', async () => {
    const { app, directory } = await createApp();
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/client-event',
          payload: { events: [event()] }
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ success: true });
      }
      const records = (await journalText(directory))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const actions = records.filter(
        (record) => record.eventId === event().eventId
      );
      expect(actions.length).toBeGreaterThanOrEqual(1);
      expect(new Set(actions.map((record) => record.eventId)).size).toBe(1);
      for (const action of actions)
        expect(action).toMatchObject({
          ...event(),
          source: 'client',
          receivedAt: expect.any(String)
        });
    } finally {
      await app.close();
    }
  });

  it.each(['expired', 'invalid'] as const)(
    'distinguishes a %s JWT before a profile handler',
    async (reason) => {
      const { app, directory } = await createApp();
      try {
        const token =
          reason === 'expired'
            ? (await app.inject('/test-expired-token')).body
            : 'SECRET_JWT_MARKER';
        const response = await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: `accessToken=${token}` }
        });
        expect(response.statusCode).toBe(401);
        await vi.waitFor(async () =>
          expect(await journalText(directory)).toContain(
            'auth_method_completed'
          )
        );
        const text = await journalText(directory);
        expect(text).toContain(`"reason":"${reason}"`);
        expect(text).not.toContain('SECRET_JWT_MARKER');
        expect(text).not.toContain('SECRET_AUTHORIZATION_MARKER');
        expect(text).not.toContain(token);
      } finally {
        await app.close();
      }
    }
  );

  it('preserves authentication responses when diagnostic filesystem writes fail and does not acknowledge the batch', async () => {
    const { app } = await createApp(true);
    try {
      const profile = await app.inject('/api/v1/auth/me');
      expect(profile.statusCode).toBe(401);
      const refresh = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh'
      });
      expect(refresh.statusCode).toBe(401);
      const logout = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout'
      });
      expect(logout.statusCode).toBe(401);
      const batch = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: { events: [event()] }
      });
      expect(batch.statusCode).toBeGreaterThanOrEqual(500);
      const legacy = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: {
          event: 'page_loaded',
          buildVersion: 'test',
          displayMode: 'browser',
          online: true
        }
      });
      expect(legacy.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
  it('accepts a batch before authentication and persists correlation through reload', async () => {
    const { app, directory } = await createApp();
    try {
      const first = event();
      const second = {
        ...first,
        eventId: '00000000-0000-4000-8000-000000000004',
        pageId: '00000000-0000-4000-8000-000000000005',
        sequence: 2
      };
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: { events: [first, second] }
      });
      expect(response.statusCode).toBe(200);
      const text = await journalText(directory);
      expect(text).toContain(first.eventId);
      expect(text).toContain(second.eventId);
      expect(text).toContain(first.tabId);
    } finally {
      await app.close();
    }
  });

  it('keeps the legacy payload compatible and excludes raw headers from the file', async () => {
    const { app, directory } = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        headers: {
          cookie: 'refreshToken=SECRET_COOKIE_MARKER',
          authorization: 'Bearer SECRET_AUTHORIZATION_MARKER',
          referer: 'https://example.test/SECRET_URL_MARKER'
        },
        payload: {
          event: 'page_loaded',
          buildVersion: 'test',
          displayMode: 'browser',
          online: true
        }
      });
      expect(response.statusCode).toBe(200);
      const text = await journalText(directory);
      expect(text).toContain('page_loaded');
      expect(text).not.toContain('SECRET_COOKIE_MARKER');
      expect(text).not.toContain('SECRET_URL_MARKER');
      expect(text).not.toContain('SECRET_AUTHORIZATION_MARKER');
    } finally {
      await app.close();
    }
  });

  it('records an unauthorized profile request before its handler runs', async () => {
    const { app, directory } = await createApp();
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { 'x-budget-diagnostic-request-id': event().eventId }
      });
      expect(response.statusCode).toBe(401);
      await vi.waitFor(async () =>
        expect(await journalText(directory)).toContain('auth_method_completed')
      );
      const text = await journalText(directory);
      expect(text).toContain('auth_method_started');
      expect(text).toContain('auth_jwt_rejected');
      expect(text).toContain('auth_method_completed');
      expect(text).toContain(event().eventId);
      expect(text).toContain('missing_cookie');
    } finally {
      await app.close();
    }
  });
  it('rejects a body over 32 KiB and stores no financial field', async () => {
    const { app, directory } = await createApp();
    try {
      const oversized = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: {
          events: [{ ...event(), description: 'SENSITIVE_MARKER'.repeat(3000) }]
        }
      });
      expect(oversized.statusCode).toBe(413);
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: {
          events: [
            { ...event(), amount: 12345, description: 'SENSITIVE_MARKER' }
          ]
        }
      });
      expect([200, 400]).toContain(response.statusCode);
      expect(await journalText(directory)).not.toContain('SENSITIVE_MARKER');
      expect(await journalText(directory)).not.toContain('12345');
    } finally {
      await app.close();
    }
  });
  it('rejects an oversized batch before storing any supplied event', async () => {
    const { app, directory } = await createApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/client-event',
        payload: { events: Array.from({ length: 21 }, event) }
      });
      expect(response.statusCode).toBe(400);
      expect(await journalText(directory)).not.toContain(event().eventId);
    } finally {
      await app.close();
    }
  });
});
