import type { z } from "zod";

import { SuccessResponseDTO } from "./generate/model";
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
const API_PATH = { authRefresh: "/api/v1/auth/refresh" } as const;

export type ApiRequestContext = object;

export type ApiRequestObservation = {
  url: string;
  method: string;
  requestContext?: ApiRequestContext;
  refreshContext?: object;
};

export type ApiRequestOutcome = {
  status: number;
  durationMs: number;
  reason?: "cancelled" | "network";
};

export type ApiTransportObserver = {
  onRequestStarted?(request: ApiRequestObservation): HeadersInit | undefined;
  onRequestCompleted?(
    request: ApiRequestObservation,
    outcome: ApiRequestOutcome,
  ): void;
  onRefreshStarted?(refreshContext: object): void;
  onRequestJoinedRefresh?(
    request: ApiRequestObservation,
    refreshContext: object,
  ): void;
};

export type ApiRequestOptions = RequestInit & {
  refreshUnauthorized?: boolean;
  requestContext?: ApiRequestContext;
};

export type ApiTransport = {
  requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>>;
  requestVoid(url: string, options: ApiRequestOptions): Promise<void>;
};

type RefreshOperation = {
  context: object;
  promise: Promise<void>;
};

type TrackedResponse = {
  response: Response;
  request: ApiRequestObservation;
  durationMs: number;
};

export function createApiTransport(
  fetchImpl: typeof globalThis.fetch,
  observer?: ApiTransportObserver,
): ApiTransport {
  let refreshOperation: RefreshOperation | null = null;

  async function fetchResponse(
    url: string,
    options: RequestInit & { requestContext?: ApiRequestContext },
    deferUnauthorizedOutcome = false,
    refreshContext?: object,
  ): Promise<TrackedResponse> {
    const { requestContext, ...fetchOptions } = options;
    const request: ApiRequestObservation = {
      url,
      method: fetchOptions.method ?? "GET",
      ...(requestContext ? { requestContext } : {}),
      ...(refreshContext ? { refreshContext } : {}),
    };
    const startedAt = Date.now();
    const additionalHeaders = safelyObserve(() =>
      observer?.onRequestStarted?.(request),
    );

    try {
      const requestHeaders = mergeHeaders(
        fetchOptions.headers,
        additionalHeaders,
      );
      const response = await fetchImpl(`${BASE_URL}${url}`, {
        ...fetchOptions,
        ...(requestHeaders ? { headers: requestHeaders } : {}),
        credentials: "include",
      });
      const durationMs = Date.now() - startedAt;
      if (
        !(deferUnauthorizedOutcome && response.status === HTTP_STATUS.unauthorized)
      ) {
        safelyObserve(() =>
          observer?.onRequestCompleted?.(request, {
            status: response.status,
            durationMs,
          }),
        );
      }
      return { response, request, durationMs };
    } catch (error) {
      const cancelled = isCancellationError(error);
      safelyObserve(() =>
        observer?.onRequestCompleted?.(request, {
          status: 0,
          durationMs: Date.now() - startedAt,
          reason: cancelled ? "cancelled" : "network",
        }),
      );
      if (cancelled) throw error;

      throw new ApiError({
        kind: API_ERROR_KIND.network,
        message: API_ERROR_FEEDBACK.request.message,
        statusCode: 0,
      });
    }
  }

  async function refreshAccessToken(refreshContext: object): Promise<void> {
    const { response } = await fetchResponse(API_PATH.authRefresh, {
      method: "POST",
    }, false, refreshContext);
    if (!response.ok) throw await createHttpError(response);

    const body = await parseSuccessJson(response);
    const validation = SuccessResponseDTO.safeParse(body);
    if (!validation.success || !validation.data.success)
      throw invalidResponseError(response.status);
  }

  function ensureRefresh(): RefreshOperation {
    if (refreshOperation) return refreshOperation;

    let resolveRefresh: () => void = () => undefined;
    let rejectRefresh: (reason: unknown) => void = () => undefined;
    const promise = new Promise<void>((resolve, reject) => {
      resolveRefresh = resolve;
      rejectRefresh = reject;
    });
    const operation: RefreshOperation = { context: {}, promise };
    refreshOperation = operation;
    safelyObserve(() => observer?.onRefreshStarted?.(operation.context));
    void refreshAccessToken(operation.context).then(
      () => {
        resolveRefresh();
        if (refreshOperation === operation) refreshOperation = null;
      },
      (error: unknown) => {
        rejectRefresh(error);
        if (refreshOperation === operation) refreshOperation = null;
      },
    );
    return operation;
  }

  async function fetchWithRefresh(
    url: string,
    options: ApiRequestOptions,
  ): Promise<Response> {
    const {
      method = "GET",
      refreshUnauthorized = true,
      requestContext,
      ...requestOptions
    } = options;
    const initialRequest = await fetchResponse(
      url,
      {
        ...requestOptions,
        method,
        ...(requestContext ? { requestContext } : {}),
      },
      refreshUnauthorized && url !== API_PATH.authRefresh,
    );
    const response = initialRequest.response;

    if (
      !refreshUnauthorized ||
      response.status !== HTTP_STATUS.unauthorized ||
      url === API_PATH.authRefresh
    ) {
      return response;
    }

    const operation = ensureRefresh();
    safelyObserve(() =>
      observer?.onRequestJoinedRefresh?.(initialRequest.request, operation.context),
    );
    safelyObserve(() =>
      observer?.onRequestCompleted?.(initialRequest.request, {
        status: response.status,
        durationMs: initialRequest.durationMs,
      }),
    );

    try {
      await operation.promise;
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
        ...(requestContext ? { requestContext } : {}),
      },
      false,
      operation.context,
    )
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

function safelyObserve<T>(callback: () => T | undefined): T | undefined {
  try {
    return callback();
  } catch {
    // Наблюдение не участвует в результате HTTP-запроса.
    return undefined;
  }
}

function mergeHeaders(
  existing: HeadersInit | undefined,
  additional: HeadersInit | undefined,
): Headers | undefined {
  if (!additional) return undefined;
  const headers = new Headers(existing);
  try {
    new Headers(additional).forEach((value, name) => {
      if (!headers.has(name)) headers.set(name, value);
    });
  } catch {
    return new Headers(existing);
  }
  return headers;
}

function isVoidSuccessStatus(status: number): boolean {
  return (
    status === HTTP_STATUS.noContent || status === HTTP_STATUS.resetContent
  );
}

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}
