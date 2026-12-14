import type {
  ApiRequestContext,
  ApiRequestObservation,
  ApiRequestOutcome,
  ApiTransportObserver,
} from "../api-transport.ts";
import {
  authDiagnosticEventDTODurationMsMax,
  type AuthDiagnosticEventNameDTOOutput,
  type AuthDiagnosticReasonDTOOutput,
} from "../generate/model";

import {
  createDiagnosticId,
  reportAuthDiagnostic,
} from "./auth-diagnostic-journal.ts";

const API_PATH = {
  authPrefix: "/api/v1/auth/",
  authClientEvent: "/api/v1/auth/client-event",
  authMe: "/api/v1/auth/me",
  authRefresh: "/api/v1/auth/refresh",
  authLogout: "/api/v1/auth/logout",
  transactions: "/transactions",
} as const;

const HTTP_METHOD = { post: "POST" } as const;

const AUTH_DIAGNOSTIC_EVENTS = {
  transactionCategorySelected: "transaction_category_selected",
  transactionRequestBlocked: "transaction_request_blocked",
  authMeStarted: "auth_me_started",
  authMeSucceeded: "auth_me_succeeded",
  authMeFailed: "auth_me_failed",
  authRefreshStarted: "auth_refresh_started",
  authRefreshSucceeded: "auth_refresh_succeeded",
  authRefreshFailed: "auth_refresh_failed",
  authLogoutStarted: "auth_logout_started",
  authLogoutSucceeded: "auth_logout_succeeded",
  authLogoutFailed: "auth_logout_failed",
  transactionRequestStarted: "transaction_request_started",
  transactionRequestSucceeded: "transaction_request_succeeded",
  transactionRequestFailed: "transaction_request_failed",
} as const satisfies Record<string, AuthDiagnosticEventNameDTOOutput>;

const requestIds = new WeakMap<ApiRequestObservation, string>();
const actionIds = new WeakMap<ApiRequestContext, string>();
const refreshIds = new WeakMap<object, string>();
const refreshLinks = new WeakMap<ApiRequestObservation, string>();

export function reportTransactionCategorySelected(): ApiRequestContext | undefined {
  const actionId = createDiagnosticId();
  if (!actionId) return undefined;

  const requestContext = {};
  actionIds.set(requestContext, actionId);
  reportAuthDiagnostic(AUTH_DIAGNOSTIC_EVENTS.transactionCategorySelected, {
    actionId,
  });
  return requestContext;
}

export function reportTransactionRequestBlocked(
  requestContext: ApiRequestContext | undefined,
  reason: AuthDiagnosticReasonDTOOutput,
): void {
  const actionId = requestContext
    ? actionIds.get(requestContext)
    : undefined;
  reportAuthDiagnostic(AUTH_DIAGNOSTIC_EVENTS.transactionRequestBlocked, {
    ...(actionId ? { actionId } : {}),
    reason,
  });
}

export function createAuthDiagnosticObserver(): ApiTransportObserver {
  return {
    onRequestStarted(request) {
      const event = getRequestStartedEvent(request);
      if (!isDiagnosticTarget(request)) return;

      const requestId = createDiagnosticId();
      if (!requestId) return;
      requestIds.set(request, requestId);
      if (event) {
        reportAuthDiagnostic(event, {
          requestId,
          ...getRequestFields(request),
          ...getRefreshFields(request),
        });
      }
      return {
        [DIAGNOSTIC_HEADERS.requestId]: requestId,
        ...getRefreshHeader(request),
      };
    },
    onRequestCompleted(request, outcome) {
      const event = getRequestCompletedEvent(request, outcome);
      const requestId = requestIds.get(request);
      if (!event || !requestId) return;

      reportAuthDiagnostic(event, {
        requestId,
        ...getRequestFields(request),
        ...getRefreshFields(request),
        ...getOutcomeFields(outcome),
      });
    },
    onRefreshStarted(refreshContext) {
      const refreshId = createDiagnosticId();
      if (!refreshId) return;
      refreshIds.set(refreshContext, refreshId);
    },
    onRequestJoinedRefresh(request, refreshContext) {
      const refreshId = refreshIds.get(refreshContext);
      if (refreshId) refreshLinks.set(request, refreshId);
    },
  };
}

const DIAGNOSTIC_HEADERS = {
  requestId: "X-Budget-Diagnostic-Request-Id",
  refreshId: "X-Budget-Diagnostic-Refresh-Id",
} as const;

function getRequestFields(request: ApiRequestObservation) {
  const actionId = request.requestContext
    ? actionIds.get(request.requestContext)
    : undefined;
  return actionId ? { actionId } : {};
}

function getRefreshFields(request: ApiRequestObservation) {
  const refreshId = request.refreshContext
    ? refreshIds.get(request.refreshContext)
    : refreshLinks.get(request);
  return refreshId ? { refreshId } : {};
}

function getRefreshHeader(request: ApiRequestObservation) {
  const refreshId = request.refreshContext
    ? refreshIds.get(request.refreshContext)
    : undefined;
  return refreshId ? { [DIAGNOSTIC_HEADERS.refreshId]: refreshId } : {};
}

function isDiagnosticTarget(request: ApiRequestObservation): boolean {
  if (
    request.url.startsWith(API_PATH.authPrefix) &&
    request.url !== API_PATH.authClientEvent
  ) {
    return true;
  }
  return isTransactionCreate(request);
}

function isTransactionCreate(request: ApiRequestObservation): boolean {
  return (
    request.url.includes(API_PATH.transactions) &&
    request.method === HTTP_METHOD.post
  );
}

function getRequestStartedEvent(
  request: ApiRequestObservation,
): AuthDiagnosticEventNameDTOOutput | null {
  if (request.url === API_PATH.authMe)
    return AUTH_DIAGNOSTIC_EVENTS.authMeStarted;
  if (request.url === API_PATH.authRefresh)
    return AUTH_DIAGNOSTIC_EVENTS.authRefreshStarted;
  if (
    request.url === API_PATH.authLogout &&
    request.method === HTTP_METHOD.post
  ) {
    return AUTH_DIAGNOSTIC_EVENTS.authLogoutStarted;
  }
  if (isTransactionCreate(request)) {
    return AUTH_DIAGNOSTIC_EVENTS.transactionRequestStarted;
  }
  return null;
}

function getRequestCompletedEvent(
  request: ApiRequestObservation,
  outcome: ApiRequestOutcome,
): AuthDiagnosticEventNameDTOOutput | null {
  const succeeded =
    !outcome.reason && outcome.status >= 200 && outcome.status < 400;
  if (request.url === API_PATH.authMe) {
    return succeeded
      ? AUTH_DIAGNOSTIC_EVENTS.authMeSucceeded
      : AUTH_DIAGNOSTIC_EVENTS.authMeFailed;
  }
  if (request.url === API_PATH.authRefresh) {
    return succeeded
      ? AUTH_DIAGNOSTIC_EVENTS.authRefreshSucceeded
      : AUTH_DIAGNOSTIC_EVENTS.authRefreshFailed;
  }
  if (
    request.url === API_PATH.authLogout &&
    request.method === HTTP_METHOD.post
  ) {
    return succeeded
      ? AUTH_DIAGNOSTIC_EVENTS.authLogoutSucceeded
      : AUTH_DIAGNOSTIC_EVENTS.authLogoutFailed;
  }
  if (isTransactionCreate(request)) {
    return succeeded
      ? AUTH_DIAGNOSTIC_EVENTS.transactionRequestSucceeded
      : AUTH_DIAGNOSTIC_EVENTS.transactionRequestFailed;
  }
  return null;
}

function getOutcomeFields(outcome: ApiRequestOutcome) {
  return {
    ...(outcome.status > 0 ? { status: outcome.status } : {}),
    durationMs: Math.min(
      Math.round(outcome.durationMs),
      authDiagnosticEventDTODurationMsMax,
    ),
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}
