import { isCancellationError } from "../api-error.ts";
import { SuccessResponseDTO } from "../generate/model/index.ts";

import type { createHttpClient } from "./http-client.ts";
import { parseValidatedResponse } from "./response-parser.ts";
import {
  API_REQUEST_FAILURE_REASON,
  type ApiRequestObservation,
  type ApiRequestOptions,
  type ApiTransportObserver,
} from "./types.ts";

const HTTP_UNAUTHORIZED = 401;
const AUTH_REFRESH_PATH = "/api/v1/auth/refresh";
const RefreshResponse = SuccessResponseDTO.refine((body) => body.success);

type RefreshOperation = { context: object; promise: Promise<void> };
type Attempt = {
  response: Response;
  operation?: RefreshOperation;
};
type AttemptOptions = {
  requestContext?: object;
  refreshContext?: object;
  allowRefresh?: boolean;
};

export function createAuthRefresh(
  httpClient: ReturnType<typeof createHttpClient>,
  observer?: ApiTransportObserver,
): (url: string, options: ApiRequestOptions) => Promise<Response> {
  let currentRefresh: RefreshOperation | undefined;

  async function attempt(
    url: string,
    options: RequestInit,
    tracking: AttemptOptions = {},
  ): Promise<Attempt> {
    const observation: ApiRequestObservation | undefined = observer
      ? {
          url,
          method: options.method ?? "GET",
          ...(tracking.requestContext
            ? { requestContext: tracking.requestContext }
            : {}),
          ...(tracking.refreshContext
            ? { refreshContext: tracking.refreshContext }
            : {}),
        }
      : undefined;
    const startedAt = observation ? Date.now() : 0;
    const additional = observation
      ? safelyObserve(() => observer?.onRequestStarted?.(observation))
      : undefined;
    let response: Response;
    try {
      response = await httpClient(url, options, additional);
    } catch (error) {
      if (observation) {
        safelyObserve(() =>
          observer?.onRequestCompleted?.(observation, {
            status: 0,
            durationMs: Date.now() - startedAt,
            reason: isCancellationError(error)
              ? API_REQUEST_FAILURE_REASON.cancelled
              : API_REQUEST_FAILURE_REASON.network,
          }),
        );
      }
      throw error;
    }

    const durationMs = observation ? Date.now() - startedAt : 0;
    const operation =
      tracking.allowRefresh &&
      url !== AUTH_REFRESH_PATH &&
      response.status === HTTP_UNAUTHORIZED
        ? ensureRefresh()
        : undefined;
    if (observation) {
      if (operation) {
        safelyObserve(() =>
          observer?.onRequestJoinedRefresh?.(observation, operation.context),
        );
      }
      safelyObserve(() =>
        observer?.onRequestCompleted?.(observation, {
          status: response.status,
          durationMs,
        }),
      );
    }
    return operation ? { response, operation } : { response };
  }

  async function refreshAccessToken(context: object): Promise<void> {
    const { response } = await attempt(
      AUTH_REFRESH_PATH,
      { method: "POST" },
      { refreshContext: context },
    );
    await parseValidatedResponse(response, RefreshResponse);
  }

  function ensureRefresh(): RefreshOperation {
    if (currentRefresh) return currentRefresh;

    const context = {};
    const operation: RefreshOperation = {
      context,
      promise: Promise.resolve()
        .then(() => refreshAccessToken(context))
        .finally(() => {
          if (currentRefresh === operation) currentRefresh = undefined;
        }),
    };
    currentRefresh = operation;
    safelyObserve(() => observer?.onRefreshStarted?.(context));
    return operation;
  }

  return async (url, options) => {
    const {
      method = "GET",
      refreshUnauthorized = true,
      requestContext,
      ...requestOptions
    } = options;
    const fetchOptions = { ...requestOptions, method };
    const initial = await attempt(url, fetchOptions, {
      ...(requestContext ? { requestContext } : {}),
      allowRefresh: refreshUnauthorized,
    });
    const { operation } = initial;
    if (!operation) return initial.response;

    try {
      await operation.promise;
    } catch (error) {
      if (requestOptions.signal?.aborted)
        throw getAbortReason(requestOptions.signal);
      throw error;
    }
    if (requestOptions.signal?.aborted)
      throw getAbortReason(requestOptions.signal);

    return (
      await attempt(url, fetchOptions, {
        ...(requestContext ? { requestContext } : {}),
        refreshContext: operation.context,
      })
    ).response;
  };
}

function safelyObserve<T>(callback: () => T | undefined): T | undefined {
  try {
    return callback();
  } catch {
    return undefined;
  }
}

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}
