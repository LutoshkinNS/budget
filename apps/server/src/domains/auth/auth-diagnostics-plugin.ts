import { TokenError } from 'fast-jwt';

import type { FastifyApp } from '#src/app-init.js';
import { readHttpStatus } from '#src/plugins/error-handler/http-error-status.js';

import {
  getAuthDiagnosticWriter,
  warnAuthDiagnosticWriteFailure
} from './auth-diagnostic-writer.js';
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from './constants.js';

const AUTH_METHODS = ['login', 'me', 'refresh', 'logout'] as const;
type AuthMethod = (typeof AUTH_METHODS)[number];

const FASTIFY_JWT_ERROR_CODES = {
  expired: 'FST_JWT_AUTHORIZATION_TOKEN_EXPIRED',
  invalid: 'FST_JWT_AUTHORIZATION_TOKEN_INVALID'
} as const;

type FastifyJwtError = Error & { code: string };

export function installAuthDiagnosticsHooks(app: FastifyApp, enabled: boolean) {
  if (enabled) {
    registerDiagnosticHooks(app);
  }
}

function registerDiagnosticHooks(app: FastifyApp) {
  const startedAt = new WeakMap<object, number>();

  app.addHook('onRequest', async (request) => {
    const method = getAuthMethod(request.routeOptions.url);
    if (!method) return;
    startedAt.set(request, Date.now());
    writeDiagnostic(request, {
      event: 'auth_method_started',
      method,
      requestId: request.id,
      clientRequestId: getDiagnosticId(
        request.headers['x-budget-diagnostic-request-id']
      ),
      refreshId: getDiagnosticId(
        request.headers['x-budget-diagnostic-refresh-id']
      ),
      occurredAt: new Date().toISOString()
    });
  });

  app.addHook('onError', async (request, _reply, error) => {
    const method = getAuthMethod(request.routeOptions.url);
    if (
      !method ||
      (method !== 'me' && method !== 'refresh' && method !== 'logout') ||
      readHttpStatus(error) !== 401
    )
      return;
    const hasExpectedCookie =
      method === 'refresh'
        ? Boolean(request.cookies?.[REFRESH_TOKEN_COOKIE])
        : Boolean(request.cookies?.[ACCESS_TOKEN_COOKIE]);
    writeDiagnostic(request, {
      event: 'auth_jwt_rejected',
      method,
      requestId: request.id,
      reason: hasExpectedCookie
        ? (getJwtFailureReason(error) ?? 'unclassified')
        : 'missing_cookie',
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

  app.addHook('onClose', async (instance) => {
    try {
      await getAuthDiagnosticWriter().close();
    } catch {
      warnAuthDiagnosticWriteFailure(instance.log);
    }
  });
}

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

function getJwtFailureReason(error: Error): 'expired' | 'invalid' | undefined {
  const cause = getErrorCause(error) ?? error;
  if (!(cause instanceof Error)) return undefined;
  if (cause instanceof TokenError) return classifyTokenError(cause);
  if (isFastifyJwtError(cause)) return classifyFastifyJwtError(cause.code);
  return undefined;
}

function getErrorCause(error: Error): unknown {
  if (!('cause' in error)) return undefined;
  return error.cause;
}

function isFastifyJwtError(error: Error): error is FastifyJwtError {
  return 'code' in error && typeof error.code === 'string';
}

function classifyFastifyJwtError(
  code: string
): 'expired' | 'invalid' | undefined {
  if (code === FASTIFY_JWT_ERROR_CODES.expired) return 'expired';
  if (code === FASTIFY_JWT_ERROR_CODES.invalid) return 'invalid';
  return undefined;
}

function classifyTokenError(
  error: InstanceType<typeof TokenError>
): 'expired' | 'invalid' | undefined {
  if (error.code === TokenError.codes.expired) return 'expired';
  if (
    error.code === TokenError.codes.invalidSignature ||
    error.code === TokenError.codes.malformed ||
    error.code === TokenError.codes.invalidType ||
    error.code === TokenError.codes.invalidPayload ||
    error.code === TokenError.codes.inactive ||
    error.code === TokenError.codes.missingSignature
  ) {
    return 'invalid';
  }
  return undefined;
}

function writeDiagnostic(
  request: { log: { warn: (fields: object) => void } },
  record: Record<string, string | number | undefined>
) {
  try {
    void getAuthDiagnosticWriter()
      .append([{ source: 'server', ...record }])
      .catch(() => warnAuthDiagnosticWriteFailure(request.log));
  } catch {
    warnAuthDiagnosticWriteFailure(request.log);
  }
}
