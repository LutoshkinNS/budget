import type { z } from "zod";

import { AuthRefreshResponse } from "./generate/authentication/authentication.zod.gen.ts";
import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
  createApiHttpError,
  isCancellationError,
} from "./api-error.ts";
import type {
  ApiHttpMethod,
  ApiObserver,
  ApiOperation,
  ApiRequestMethod,
} from "./api-observation.ts";
import { safeObserve } from "./api-observation.ts";

declare const __API_BASE_URL__: string;

const BASE_URL = __API_BASE_URL__;
const HTTP_STATUS = {
  unauthorized: 401,
  noContent: 204,
  resetContent: 205,
} as const;
const API_PATH = { authRefresh: "/api/v1/auth/refresh" } as const;
const API_OPERATION = {
  authRefresh: "authRefresh",
  unknown: "unknown-operation",
} as const;
const HTTP_OUTCOME = {
  success: "success",
  error: "http-error",
  cancelled: "cancelled",
  bodyError: "body-error",
} as const;
const INVALID_RESPONSE_REASON = {
  invalidJson: "invalid-json",
  schemaMismatch: "schema-mismatch",
} as const;
const JSON_BODY_KIND = { parsed: "parsed" } as const;

type RefreshState = { promise: Promise<void> | null };
type RequestAttempt = {
  response: Response;
  operation: ApiOperation;
  method: ApiHttpMethod;
  startedAt: number;
};
type JsonBodyResult =
  | { kind: typeof JSON_BODY_KIND.parsed; body: unknown }
  | { kind: typeof INVALID_RESPONSE_REASON.invalidJson }
  | { kind: typeof HTTP_OUTCOME.bodyError };
type InvalidResponseReason =
  (typeof INVALID_RESPONSE_REASON)[keyof typeof INVALID_RESPONSE_REASON];

export type ApiRequestOptions = Omit<RequestInit, "method"> & {
  method: ApiRequestMethod;
  operation: ApiOperation;
};

type RequestCoreOptions = {
  fetch: typeof globalThis.fetch;
  observe?: ApiObserver;
  refreshState: RefreshState;
};

type LegacyRequestOptions = {
  refreshUnauthorized?: boolean;
};

type RequestDispatchOptions = RequestInit & {
  operation?: ApiOperation;
  refreshUnauthorized?: boolean;
};

export function createRefreshState(): RefreshState {
  return { promise: null };
}

export function createRequestCore({
  fetch: fetchImpl,
  observe,
  refreshState,
}: RequestCoreOptions) {
  async function fetchResponse(
    url: string,
    wireMethod: string,
    operation: ApiOperation,
    options: RequestInit,
  ): Promise<RequestAttempt> {
    const startedAt = performance.now();
    const method = getObservationMethod(wireMethod);

    try {
      const response = await fetchImpl(`${BASE_URL}${url}`, {
        ...options,
        method: wireMethod,
        credentials: "include",
      });
      return { response, operation, method, startedAt };
    } catch (error) {
      if (isCancellationError(error)) {
        emitHttpEvent(operation, method, "cancelled", undefined, startedAt);
        throw error;
      }

      emitHttpEvent(operation, method, "network-error", undefined, startedAt);
      throw new ApiError({
        kind: API_ERROR_KIND.network,
        message: API_ERROR_FEEDBACK.request.message,
        statusCode: 0,
      });
    }
  }

  function emitHttpEvent(
    operation: ApiOperation,
    method: ApiHttpMethod,
    outcome:
      | "success"
      | "http-error"
      | "network-error"
      | "cancelled"
      | "body-error",
    status: number | undefined,
    startedAt: number,
  ) {
    const durationMs = Math.max(0, performance.now() - startedAt);
    safeObserve(observe, {
      runtime: "frontend",
      event: "http-completed",
      operation,
      method,
      outcome,
      ...(status !== undefined && { status }),
      durationMs: Number.isFinite(durationMs) ? durationMs : 0,
    });
  }

  function completeAttempt(
    attempt: RequestAttempt,
    outcome: "success" | "http-error" | "body-error" | "cancelled",
  ) {
    emitHttpEvent(
      attempt.operation,
      attempt.method,
      outcome,
      attempt.response.status,
      attempt.startedAt,
    );
  }

  async function refreshAccessToken(): Promise<void> {
    const attempt = await fetchResponse(
      API_PATH.authRefresh,
      "POST",
      API_OPERATION.authRefresh,
      {},
    );

    if (!attempt.response.ok) {
      throw await createHttpError(attempt);
    }

    const body = await parseSuccessJson(attempt);
    const validation = AuthRefreshResponse.safeParse(body);
    if (!validation.success || !validation.data.success) {
      emitInvalidResponse(
        API_OPERATION.authRefresh,
        INVALID_RESPONSE_REASON.schemaMismatch,
        attempt.response.status,
      );
      throw invalidResponseError(attempt.response.status);
    }
  }

  async function ensureRefresh(): Promise<void> {
    refreshState.promise ??= refreshAccessToken().finally(() => {
      refreshState.promise = null;
    });
    await refreshState.promise;
  }

  async function fetchWithRefresh(
    url: string,
    options: RequestDispatchOptions,
  ): Promise<RequestAttempt> {
    const {
      method = "GET",
      operation = API_OPERATION.unknown,
      refreshUnauthorized = true,
      ...requestOptions
    } = options;
    const attempt = await fetchResponse(url, method, operation, requestOptions);

    if (
      !refreshUnauthorized ||
      attempt.response.status !== HTTP_STATUS.unauthorized ||
      operation === API_OPERATION.authRefresh ||
      url === API_PATH.authRefresh
    ) {
      return attempt;
    }

    completeAttempt(attempt, HTTP_OUTCOME.error);
    try {
      await ensureRefresh();
    } catch (error) {
      if (requestOptions.signal?.aborted) {
        throw getAbortReason(requestOptions.signal);
      }
      throw error;
    }
    if (requestOptions.signal?.aborted) {
      throw getAbortReason(requestOptions.signal);
    }

    return fetchResponse(url, method, operation, requestOptions);
  }

  async function requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>> {
    const attempt = await fetchWithRefresh(url, options);
    if (!attempt.response.ok) throw await createHttpError(attempt);
    if (isVoidSuccessStatus(attempt.response.status)) {
      completeAttempt(attempt, HTTP_OUTCOME.success);
      emitInvalidResponse(
        options.operation,
        INVALID_RESPONSE_REASON.schemaMismatch,
        attempt.response.status,
      );
      throw invalidResponseError(attempt.response.status);
    }

    const body = await parseSuccessJson(attempt);
    const validation = schema.safeParse(body);
    if (!validation.success) {
      emitInvalidResponse(
        options.operation,
        INVALID_RESPONSE_REASON.schemaMismatch,
        attempt.response.status,
      );
      throw invalidResponseError(attempt.response.status);
    }
    return validation.data;
  }

  async function requestVoid(
    url: string,
    options: ApiRequestOptions,
  ): Promise<void> {
    const attempt = await fetchWithRefresh(url, options);
    if (!attempt.response.ok) throw await createHttpError(attempt);
    if (!isVoidSuccessStatus(attempt.response.status)) {
      completeAttempt(attempt, HTTP_OUTCOME.success);
      emitInvalidResponse(
        options.operation,
        INVALID_RESPONSE_REASON.schemaMismatch,
        attempt.response.status,
      );
      throw invalidResponseError(attempt.response.status);
    }
    completeAttempt(attempt, HTTP_OUTCOME.success);
  }

  async function readJsonBody(
    attempt: RequestAttempt,
  ): Promise<JsonBodyResult> {
    let text: string;
    try {
      text = await attempt.response.text();
    } catch (error) {
      if (isCancellationError(error)) {
        completeAttempt(attempt, HTTP_OUTCOME.cancelled);
        throw error;
      }
      completeAttempt(attempt, HTTP_OUTCOME.bodyError);
      return { kind: HTTP_OUTCOME.bodyError };
    }

    let result: JsonBodyResult;
    try {
      const body: unknown = JSON.parse(text);
      result = { kind: JSON_BODY_KIND.parsed, body };
    } catch {
      result = { kind: INVALID_RESPONSE_REASON.invalidJson };
    }

    completeAttempt(
      attempt,
      attempt.response.ok ? HTTP_OUTCOME.success : HTTP_OUTCOME.error,
    );
    return result;
  }

  async function parseSuccessJson(attempt: RequestAttempt) {
    const result = await readJsonBody(attempt);
    if (result.kind === JSON_BODY_KIND.parsed) return result.body;
    if (result.kind === INVALID_RESPONSE_REASON.invalidJson) {
      emitInvalidResponse(
        attempt.operation,
        INVALID_RESPONSE_REASON.invalidJson,
        attempt.response.status,
      );
    }
    throw invalidResponseError(attempt.response.status);
  }

  async function createHttpError(attempt: RequestAttempt): Promise<ApiError> {
    const result = await readJsonBody(attempt);
    return createApiHttpError(
      result.kind === JSON_BODY_KIND.parsed ? result.body : undefined,
      attempt.response.status,
    );
  }

  function emitInvalidResponse(
    operation: ApiOperation,
    reason: InvalidResponseReason,
    status: number,
  ) {
    safeObserve(observe, {
      runtime: "frontend",
      event: "response-invalid",
      operation,
      reason,
      status,
    });
  }

  function invalidResponseError(statusCode: number): ApiError {
    return new ApiError({
      kind: API_ERROR_KIND.invalidResponse,
      message: API_ERROR_FEEDBACK.invalidResponse.message,
      statusCode,
    });
  }

  async function requestLegacyData(
    url: string,
    options?: RequestInit,
    requestOptions?: LegacyRequestOptions,
  ): Promise<unknown> {
    const attempt = await fetchWithRefresh(url, {
      ...options,
      refreshUnauthorized: requestOptions?.refreshUnauthorized ?? true,
    });
    if (!attempt.response.ok) throw await createHttpError(attempt);
    if (isVoidSuccessStatus(attempt.response.status)) {
      completeAttempt(attempt, HTTP_OUTCOME.success);
      return undefined;
    }
    return parseSuccessJson(attempt);
  }

  return {
    requestLegacyData,
    requestValidated,
    requestVoid,
  };
}

function isVoidSuccessStatus(status: number): boolean {
  return (
    status === HTTP_STATUS.noContent || status === HTTP_STATUS.resetContent
  );
}

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function getObservationMethod(method: string): ApiHttpMethod {
  const normalized = method.toUpperCase();
  return isApiHttpMethod(normalized) ? normalized : "unknown-method";
}

function isApiHttpMethod(
  method: string,
): method is Exclude<ApiHttpMethod, "unknown-method"> {
  return ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(
    method,
  );
}
