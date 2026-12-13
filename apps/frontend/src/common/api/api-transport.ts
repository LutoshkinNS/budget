import type { z } from "zod";

import {
  type AuthDiagnosticEventName,
  type AuthDiagnosticReason,
  createDiagnosticId,
  isAuthDiagnosticJournalInitialized,
  reportAuthDiagnostic,
} from "./diagnostics/auth-diagnostic-journal.ts";
import {
  authDiagnosticEventDTODurationMsMax,
  SuccessResponseDTO,
} from "./generate/model";
import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
  createApiHttpError,
  isCancellationError,
} from "./api-error.ts";

declare const __API_BASE_URL__: string;

const BASE_URL = __API_BASE_URL__;
const HTTP_STATUS = {
  unauthorized: 401,
  noContent: 204,
  resetContent: 205,
} as const;
const API_PATH = {
  authPrefix: "/api/v1/auth/",
  authClientEvent: "/api/v1/auth/client-event",
  authMe: "/api/v1/auth/me",
  authRefresh: "/api/v1/auth/refresh",
  authLogout: "/api/v1/auth/logout",
} as const;
const DIAGNOSTIC_HEADERS = {
  requestId: "X-Budget-Diagnostic-Request-Id",
  refreshId: "X-Budget-Diagnostic-Refresh-Id",
} as const;
export type ApiRequestOptions = RequestInit & {
  refreshUnauthorized?: boolean;
  diagnosticActionId?: string;
};

export type ApiTransport = {
  requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>>;
  requestVoid(url: string, options: ApiRequestOptions): Promise<void>;
};

type TrackedResponse = {
  response: Response;
  requestId: string;
  refreshId?: string;
  durationMs: number;
};

export function createApiTransport(
  fetchImpl: typeof globalThis.fetch,
): ApiTransport {
  let refreshPromise: Promise<string> | null = null;
  let activeRefreshId: string | null = null;

  async function fetchResponse(
    url: string,
    options: RequestInit & {
      diagnosticActionId?: string;
      diagnosticRefreshId?: string;
      deferUnauthorizedOutcome?: boolean;
    },
  ): Promise<TrackedResponse> {
    const {
      deferUnauthorizedOutcome = false,
      diagnosticActionId,
      diagnosticRefreshId,
      ...fetchOptions
    } = options;
    const requestId = createDiagnosticId();
    const startedAt = Date.now();
    const requestRefreshId = diagnosticRefreshId;
    const requestEvent = getRequestStartedEvent(url, options.method);
    if (requestEvent) {
      reportAuthDiagnostic(requestEvent, {
        requestId,
        ...(requestRefreshId ? { refreshId: requestRefreshId } : {}),
        ...(diagnosticActionId ? { actionId: diagnosticActionId } : {}),
      });
    }
    let requestHeaders: Headers | undefined;
    if (
      isAuthDiagnosticJournalInitialized() &&
      isDiagnosticTarget(url, fetchOptions.method)
    ) {
      requestHeaders = new Headers(fetchOptions.headers);
      requestHeaders.set(DIAGNOSTIC_HEADERS.requestId, requestId);
      if (requestRefreshId) {
        requestHeaders.set(DIAGNOSTIC_HEADERS.refreshId, requestRefreshId);
      }
    }
    try {
      const response = await fetchImpl(`${BASE_URL}${url}`, {
        ...fetchOptions,
        ...(requestHeaders ? { headers: requestHeaders } : {}),
        credentials: "include",
      });
      const completedAt = Date.now();
      if (
        !(
          deferUnauthorizedOutcome &&
          response.status === HTTP_STATUS.unauthorized
        )
      ) {
        reportRequest(
          url,
          response.status,
          completedAt - startedAt,
          {
            ...fetchOptions,
            ...(diagnosticActionId ? { diagnosticActionId } : {}),
          },
          requestId,
          requestRefreshId,
        );
      }
      return {
        response,
        requestId,
        ...(requestRefreshId ? { refreshId: requestRefreshId } : {}),
        durationMs: completedAt - startedAt,
      };
    } catch (error) {
      reportRequest(
        url,
        0,
        Date.now() - startedAt,
        {
          ...fetchOptions,
          ...(diagnosticActionId ? { diagnosticActionId } : {}),
        },
        requestId,
        requestRefreshId,
        isCancellationError(error) ? "cancelled" : "network",
      );
      if (isCancellationError(error)) {
        throw error;
      }

      throw new ApiError({
        kind: API_ERROR_KIND.network,
        message: API_ERROR_FEEDBACK.request.message,
        statusCode: 0,
      });
    }
  }

  async function refreshAccessToken(attemptId: string): Promise<string> {
    const { response } = await fetchResponse(API_PATH.authRefresh, {
      method: "POST",
      diagnosticRefreshId: attemptId,
    });
    if (!response.ok) throw await createHttpError(response);

    const body = await parseSuccessJson(response);
    const validation = SuccessResponseDTO.safeParse(body);
    if (!validation.success || !validation.data.success)
      throw invalidResponseError(response.status);
    return attemptId;
  }

  async function ensureRefresh(): Promise<string> {
    if (!refreshPromise) {
      const attemptId = createDiagnosticId();
      activeRefreshId = attemptId;
      refreshPromise = refreshAccessToken(attemptId).finally(() => {
        refreshPromise = null;
        activeRefreshId = null;
      });
    }
    return await refreshPromise;
  }

  async function fetchWithRefresh(
    url: string,
    options: ApiRequestOptions,
  ): Promise<Response> {
    const {
      method = "GET",
      refreshUnauthorized = true,
      diagnosticActionId,
      ...requestOptions
    } = options;
    const initialRequest = await fetchResponse(url, {
      ...requestOptions,
      method,
      ...(diagnosticActionId ? { diagnosticActionId } : {}),
      deferUnauthorizedOutcome: refreshUnauthorized,
    });
    const response = initialRequest.response;

    if (
      !refreshUnauthorized ||
      response.status !== HTTP_STATUS.unauthorized ||
      url === API_PATH.authRefresh
    ) {
      return response;
    }

    const refreshPromiseForRequest = ensureRefresh();
    const waiterRefreshId = activeRefreshId;
    reportRequest(
      url,
      response.status,
      initialRequest.durationMs,
      {
        method,
        ...(diagnosticActionId ? { diagnosticActionId } : {}),
      },
      initialRequest.requestId,
      waiterRefreshId,
    );
    let completedRefreshId: string;
    try {
      completedRefreshId = await refreshPromiseForRequest;
    } catch (error) {
      if (requestOptions.signal?.aborted) {
        throw getAbortReason(requestOptions.signal);
      }
      throw error;
    }
    if (requestOptions.signal?.aborted) {
      throw getAbortReason(requestOptions.signal);
    }

    return (
      await fetchResponse(url, {
        ...requestOptions,
        method,
        ...(diagnosticActionId ? { diagnosticActionId } : {}),
        diagnosticRefreshId: completedRefreshId,
      })
    ).response;
  }

  async function requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>> {
    const response = await fetchWithRefresh(url, options);
    if (!response.ok) throw await createHttpError(response);
    if (isVoidSuccessStatus(response.status))
      throw invalidResponseError(response.status);

    const body = await parseSuccessJson(response);
    const validation = schema.safeParse(body);
    if (!validation.success) throw invalidResponseError(response.status);
    return validation.data;
  }

  async function requestVoid(
    url: string,
    options: ApiRequestOptions,
  ): Promise<void> {
    const response = await fetchWithRefresh(url, options);
    if (!response.ok) throw await createHttpError(response);
    if (!isVoidSuccessStatus(response.status))
      throw invalidResponseError(response.status);
  }

  async function readJsonBody(
    response: Response,
  ): Promise<unknown | undefined> {
    try {
      return await response.json();
    } catch (error) {
      if (isCancellationError(error)) throw error;
      return undefined;
    }
  }

  async function parseSuccessJson(response: Response) {
    const body = await readJsonBody(response);
    if (body !== undefined) return body;
    throw invalidResponseError(response.status);
  }

  async function createHttpError(response: Response): Promise<ApiError> {
    const body = await readJsonBody(response);
    return createApiHttpError(body, response.status);
  }

  function invalidResponseError(statusCode: number): ApiError {
    return new ApiError({
      kind: API_ERROR_KIND.invalidResponse,
      message: API_ERROR_FEEDBACK.invalidResponse.message,
      statusCode,
    });
  }

  return { requestValidated, requestVoid };
}

function isVoidSuccessStatus(status: number): boolean {
  return (
    status === HTTP_STATUS.noContent || status === HTTP_STATUS.resetContent
  );
}

function reportRequest(
  url: string,
  status: number,
  durationMs: number,
  options: RequestInit & { diagnosticActionId?: string },
  requestId: string,
  requestRefreshId?: string | null,
  reason?: AuthDiagnosticReason,
) {
  const eventPrefix =
    url === API_PATH.authMe
      ? "auth_me"
      : url === API_PATH.authRefresh
        ? "auth_refresh"
        : url === API_PATH.authLogout && options.method === "POST"
          ? "auth_logout"
          : url.includes("/transactions") && options.method === "POST"
            ? "transaction_request"
            : null;
  if (!eventPrefix) return;

  const succeeded = !reason && status >= 200 && status < 400;
  if (eventPrefix === "auth_refresh") {
    reportAuthDiagnostic(
      succeeded ? "auth_refresh_succeeded" : "auth_refresh_failed",
      {
        requestId,
        ...(requestRefreshId ? { refreshId: requestRefreshId } : {}),
        ...getResponseFields(status, durationMs),
        ...(reason ? { reason } : {}),
      },
    );
    return;
  }
  if (eventPrefix === "auth_logout") {
    const event: AuthDiagnosticEventName = succeeded
      ? "auth_logout_succeeded"
      : "auth_logout_failed";
    reportAuthDiagnostic(event, {
      requestId,
      ...getResponseFields(status, durationMs),
      ...(reason ? { reason } : {}),
    });
    return;
  }
  const event: AuthDiagnosticEventName =
    eventPrefix === "auth_me"
      ? succeeded
        ? "auth_me_succeeded"
        : "auth_me_failed"
      : succeeded
        ? "transaction_request_succeeded"
        : "transaction_request_failed";
  reportAuthDiagnostic(event, {
    requestId,
    ...(requestRefreshId ? { refreshId: requestRefreshId } : {}),
    ...(options.diagnosticActionId
      ? { actionId: options.diagnosticActionId }
      : {}),
    ...getResponseFields(status, durationMs),
    ...(reason ? { reason } : {}),
  });
}

function getResponseFields(
  status: number,
  durationMs: number,
): { status?: number; durationMs: number } {
  return {
    ...(status > 0 ? { status } : {}),
    durationMs: Math.min(durationMs, authDiagnosticEventDTODurationMsMax),
  };
}

function getRequestStartedEvent(
  url: string,
  method?: string,
): AuthDiagnosticEventName | null {
  if (url === API_PATH.authMe) return "auth_me_started";
  if (url === API_PATH.authRefresh) return "auth_refresh_started";
  if (url === API_PATH.authLogout && method === "POST") {
    return "auth_logout_started";
  }
  if (url.includes("/transactions") && method === "POST") {
    return "transaction_request_started";
  }
  return null;
}

function isDiagnosticTarget(url: string, method?: string): boolean {
  if (url.startsWith(API_PATH.authPrefix) && url !== API_PATH.authClientEvent) {
    return true;
  }
  return url.includes("/transactions") && method === "POST";
}

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}
