import assert from 'node:assert/strict';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type AuthClientEventHandlerRequest,
  clientEventHandler,
  createClientEventHandler
} from '../client-event.handler.js';

const { getWriter, append } = vi.hoisted(() => {
  const append = vi.fn(async () => {});
  return {
    append,
    getWriter: vi.fn(() => ({ append, close: async () => {} }))
  };
});

vi.mock(import('../../auth-diagnostic-writer.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthDiagnosticWriter: getWriter
}));

afterEach(() => vi.unstubAllEnvs());

const EVENT = 'auth_callback' as const;

describe('clientEventHandler', () => {
  it('logs a sanitized client auth event and acknowledges it', async () => {
    vi.stubEnv('AUTH_DIAGNOSTICS_ENABLED', 'true');
    const entries: unknown[] = [];
    const request: AuthClientEventHandlerRequest = {
      body: {
        event: EVENT,
        buildVersion: 'build-123',
        attemptId: 'attempt-123',
        displayMode: 'standalone',
        online: true
      },
      headers: {
        'user-agent': 'test-agent',
        origin: 'https://budget-best.ru',
        referer: 'https://budget-best.ru/login'
      },
      log: {
        info(entry: unknown) {
          entries.push(entry);
        },
        warn: vi.fn<(entry: object) => void>()
      }
    };

    const result = await clientEventHandler(request);

    assert.deepEqual(result, { success: true });
    assert.deepEqual(entries, [
      {
        event: 'auth_client_event',
        clientEvent: 'auth_callback',
        buildVersion: 'build-123',
        attemptId: 'attempt-123',
        displayMode: 'standalone',
        online: true,
        userAgent: 'test-agent',
        origin: 'https://budget-best.ru',
        referer: 'https://budget-best.ru/login'
      }
    ]);
  });

  it('keeps the original single-event log while disabled without obtaining a writer', async () => {
    const info = vi.fn<(entry: object) => void>();
    const warn = vi.fn<(entry: object) => void>();
    const result = await createClientEventHandler(false)({
      body: {
        event: EVENT,
        buildVersion: 'build-123',
        attemptId: 'attempt-123',
        displayMode: 'standalone',
        online: true
      },
      headers: {
        'user-agent': 'test-agent',
        origin: 'https://budget-best.ru',
        referer: 'https://budget-best.ru/login'
      },
      log: { info, warn }
    });
    expect(result).toEqual({ success: true });
    expect(info).toHaveBeenCalledExactlyOnceWith({
      event: 'auth_client_event',
      clientEvent: EVENT,
      buildVersion: 'build-123',
      attemptId: 'attempt-123',
      displayMode: 'standalone',
      online: true,
      userAgent: 'test-agent',
      origin: 'https://budget-best.ru',
      referer: 'https://budget-best.ru/login'
    });
    expect(getWriter).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
