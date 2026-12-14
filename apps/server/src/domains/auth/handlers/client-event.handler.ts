import type { FastifyRequest } from 'fastify';
import type { FromSchema } from 'json-schema-to-ts';

import type AuthClientEvent from '#s/AuthClientEvent.js';
import AuthClientEventRequest from '#s/AuthClientEventRequest.js';
import type AuthDiagnosticEvent from '#s/AuthDiagnosticEvent.js';
import SuccessResponse from '#s/SuccessResponse.js';

import {
  getAuthDiagnosticWriter,
  warnAuthDiagnosticWriteFailure
} from '../auth-diagnostic-writer.js';
import { isAuthDiagnosticsEnabled } from '../auth-diagnostics-settings.js';

type AuthClientEventBody = FromSchema<typeof AuthClientEventRequest>;

export type AuthClientEventHandlerRequest = {
  body: AuthClientEventBody;
  headers: Pick<FastifyRequest['headers'], 'user-agent' | 'origin' | 'referer'>;
  log: {
    info(fields: object): void;
    warn(fields: object): void;
  };
};

function safeLegacyRecord(event: FromSchema<typeof AuthClientEvent>) {
  return {
    source: 'client',
    receivedAt: new Date().toISOString(),
    event: event.event,
    buildVersion: event.buildVersion,
    displayMode: event.displayMode,
    online: event.online,
    ...(event.attemptId ? { attemptId: event.attemptId } : {})
  };
}

function safeDiagnosticRecord(event: FromSchema<typeof AuthDiagnosticEvent>) {
  return {
    source: 'client',
    receivedAt: new Date().toISOString(),
    eventId: event.eventId,
    tabId: event.tabId,
    pageId: event.pageId,
    sequence: event.sequence,
    occurredAt: event.occurredAt,
    event: event.event,
    buildVersion: event.buildVersion.slice(0, 64),
    displayMode: event.displayMode.slice(0, 16),
    online: event.online,
    visibility: event.visibility,
    ...(event.actionId ? { actionId: event.actionId } : {}),
    ...(event.requestId ? { requestId: event.requestId } : {}),
    ...(event.refreshId ? { refreshId: event.refreshId } : {}),
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.reason ? { reason: event.reason } : {}),
    ...(event.droppedCount !== undefined
      ? { droppedCount: event.droppedCount }
      : {})
  };
}

export async function clientEventHandler(
  request: AuthClientEventHandlerRequest
) {
  return createClientEventHandler()(request);
}

export function createClientEventHandler(enabled = isAuthDiagnosticsEnabled()) {
  return async function handleClientEvent(
    request: AuthClientEventHandlerRequest
  ) {
    if ('events' in request.body) {
      if (!enabled)
        return { success: true } satisfies FromSchema<typeof SuccessResponse>;

      try {
        const records = request.body.events.map(safeDiagnosticRecord);
        await getAuthDiagnosticWriter().append(records);
        request.log.info({
          event: 'auth_diagnostic_batch_written',
          count: records.length
        });
      } catch (error) {
        warnAuthDiagnosticWriteFailure(request.log);
        throw error;
      }
    } else {
      const event = request.body;
      request.log.info({
        event: 'auth_client_event',
        clientEvent: event.event,
        buildVersion: event.buildVersion,
        attemptId: event.attemptId,
        displayMode: event.displayMode,
        online: event.online,
        userAgent: request.headers['user-agent'],
        origin: request.headers.origin,
        referer: request.headers.referer
      });
      if (enabled)
        try {
          await getAuthDiagnosticWriter().append([safeLegacyRecord(event)]);
        } catch {
          warnAuthDiagnosticWriteFailure(request.log);
        }
    }

    return { success: true } satisfies FromSchema<typeof SuccessResponse>;
  };
}
