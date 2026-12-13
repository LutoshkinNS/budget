import AuthClientEventRequest from '#s/AuthClientEventRequest.js';
import LoginRequest from '#s/LoginRequest.js';
import SuccessResponse from '#s/SuccessResponse.js';
import UnauthorizedError from '#s/UnauthorizedError.js';
import UserInfo from '#s/UserInfo.js';
import type { FastifyApp } from '#src/app-init.js';
import { readHttpStatus } from '#src/plugins/error-handler/http-error-status.js';
import { getJwtFailureReason } from '#src/plugins/jwt/verify-jwt-request.js';

import { clientEventHandler } from './handlers/client-event.handler.js';
import { devLoginHandler } from './handlers/devLogin.handler.js';
import { loginHandler } from './handlers/login.handler.js';
import { logoutHandler } from './handlers/logout.handler.js';
import { meHandler } from './handlers/me.handler.js';
import { refreshHandler } from './handlers/refresh.handler.js';
import {
  getAuthDiagnosticWriter,
  warnAuthDiagnosticWriteFailure
} from './auth-diagnostic-writer.js';

export default async function authRoutes(app: FastifyApp) {
  const startedAt = new WeakMap<object, number>();

  app.addHook('onRequest', async (request) => {
    const method = getAuthMethod(request.routeOptions.url);
    if (!method) return;
    startedAt.set(request, Date.now());
    await writeDiagnostic(request, {
      event: 'auth_method_started',
      method,
      requestId: request.id,
      clientRequestId: getDiagnosticId(request.headers['x-budget-diagnostic-request-id']),
      refreshId: getDiagnosticId(request.headers['x-budget-diagnostic-refresh-id']),
      occurredAt: new Date().toISOString()
    });
  });

  app.addHook('onError', async (request, _reply, error) => {
    const method = getAuthMethod(request.routeOptions.url);
    if (
      !method ||
      (method !== 'me' && method !== 'refresh' && method !== 'logout') ||
      readHttpStatus(error) !== 401
    ) return;
    const hasExpectedCookie = method === 'refresh'
      ? Boolean(request.cookies?.refreshToken)
      : Boolean(request.cookies?.accessToken);
    writeDiagnostic(request, {
      event: 'auth_jwt_rejected',
      method,
      requestId: request.id,
      reason: hasExpectedCookie ? getJwtFailureReason(error) ?? 'unclassified' : 'missing_cookie',
      occurredAt: new Date().toISOString()
    });
  });

  app.addHook('onResponse', async (request, reply) => {
    const method = getAuthMethod(request.routeOptions.url);
    if (!method) return;
    const start = startedAt.get(request) ?? Date.now();
    writeDiagnostic(request, {
      event: 'auth_method_completed',
      method,
      requestId: request.id,
      status: reply.statusCode,
      durationMs: Math.max(0, Date.now() - start),
      occurredAt: new Date().toISOString()
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    app.get('/dev-login', devLoginHandler);
  }

  app.post(
    '/client-event',
    {
      schema: {
        body: AuthClientEventRequest,
        response: { 200: SuccessResponse }
      },
      bodyLimit: 32 * 1024
    },
    clientEventHandler
  );

  app.post(
    '/login',
    {
      schema: {
        body: LoginRequest,
        response: {
          200: SuccessResponse,
          401: UnauthorizedError
        }
      }
    },
    loginHandler
  );

  app.post(
    '/refresh',
    {
      schema: {
        response: { 200: SuccessResponse, 401: UnauthorizedError }
      }
    },
    refreshHandler
  );

  app.get(
    '/me',
    {
      preHandler: [app.authenticate],
      schema: {
        response: { 200: UserInfo, 401: UnauthorizedError }
      }
    },
    meHandler
  );

  app.post(
    '/logout',
    {
      preHandler: [app.authenticate]
    },
    logoutHandler
  );
}

const AUTH_METHODS = ['login', 'me', 'refresh', 'logout'] as const;
type AuthMethod = (typeof AUTH_METHODS)[number];

function getAuthMethod(route: string | undefined): AuthMethod | null {
  if (!route) return null;
  const segments = route.split('/');
  const method = segments[segments.length - 1];
  return AUTH_METHODS.find((candidate) => candidate === method) ?? null;
}

function getDiagnosticId(value: string | string[] | undefined) {
  const id = Array.isArray(value) ? value[0] : value;
  return id && /^[a-zA-Z0-9-]{1,64}$/.test(id) ? id : undefined;
}

function writeDiagnostic(
  request: { log: { warn: (fields: object) => void } },
  record: Record<string, string | number | undefined>
) {
  void getAuthDiagnosticWriter()
    .append([{ source: 'server', ...record }])
    .catch(() => warnAuthDiagnosticWriteFailure(request.log));
}
