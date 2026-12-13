import assert from 'node:assert/strict';

import { describe, it, vi } from 'vitest';

import {
  type AuthClientEventHandlerRequest,
  clientEventHandler} from '../client-event.handler.js';

vi.mock(import('../../auth-diagnostic-writer.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthDiagnosticWriter: () => ({
    append: async () => {},
    close: async () => {}
  })
}));

const EVENT = 'auth_callback' as const;

describe('clientEventHandler', () => {
  it('logs a sanitized client auth event and acknowledges it', async () => {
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
});
