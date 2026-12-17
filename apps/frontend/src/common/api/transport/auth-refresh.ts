import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  ApiError,
  isCancellationError,
} from "../api-error.ts";
import { SuccessResponseDTO } from "../generate/model/index.ts";

import type { createHttpClient } from "./http-client.ts";
import { parseValidatedResponse } from "./response-parser.ts";
import {
  API_REQUEST_FAILURE_REASON,
  type ApiRequestObservation,
  type ApiRequestOptions,
  type ApiTransportObserver,
  type RefreshLifecycle,
} from "./types.ts";

const HTTP_UNAUTHORIZED = 401;
const AUTH_REFRESH_PATH = "/api/v1/auth/refresh";
export const AUTH_REFRESH_TIMEOUT_MS = 30_000;
const RefreshResponse = SuccessResponseDTO.refine((body) => body.success);

type RefreshOperation = {
  context: object;
  session: object;
  promise: Promise<void>;
};
type Attempt = { response: Response; operation?: RefreshOperation };
type AttemptOptions = {
  requestContext?: object;
  refreshContext?: object;
  selectRefresh?: () => RefreshOperation;
};

export function createAuthRefresh(
  httpClient: ReturnType<typeof createHttpClient>,
  observer?: ApiTransportObserver,
  getSessionToken: () => object = createFixedSession(),
  lifecycle?: RefreshLifecycle,
): (url: string, options: ApiRequestOptions) => Promise<Response> {
  let currentRefresh: RefreshOperation | undefined;
  let lastRefresh: RefreshOperation | undefined;
  let refreshVersion = 0;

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

    let operation: RefreshOperation | undefined;
    try {
      if (url !== AUTH_REFRESH_PATH && response.status === HTTP_UNAUTHORIZED) {
        operation = tracking.selectRefresh?.();
      }
      if (operation && observation) {
        const { context } = operation;
        safelyObserve(() =>
          observer?.onRequestJoinedRefresh?.(observation, context),
        );
      }
    } finally {
      if (observation) {
        safelyObserve(() =>
          observer?.onRequestCompleted?.(observation, {
            status: response.status,
            durationMs: Date.now() - startedAt,
          }),
        );
      }
    }
    return operation ? { response, operation } : { response };
  }

  async function refreshAccessToken(context: object): Promise<void> {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(
          new ApiError({
            kind: API_ERROR_KIND.network,
            message: API_ERROR_FEEDBACK.request.message,
            statusCode: 0,
          }),
        );
        controller.abort();
      }, AUTH_REFRESH_TIMEOUT_MS);
    });
    try {
      const refresh = async () => {
        const { response } = await attempt(
          AUTH_REFRESH_PATH,
          { method: "POST", signal: controller.signal },
          { refreshContext: context },
        );
        await parseValidatedResponse(response, RefreshResponse);
      };
      await Promise.race([refresh(), timeout]);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function ensureRefresh(session: object): RefreshOperation {
    if (currentRefresh?.session === session) return currentRefresh;

    const context = {};
    let success = false;
    safelyObserve(() => lifecycle?.start(session));
    const operation: RefreshOperation = {
      context,
      session,
      promise: Promise.resolve()
        .then(() => {
          assertCurrentSession(session, getSessionToken);
          return refreshAccessToken(context);
        })
        .then(() => {
          assertCurrentSession(session, getSessionToken);
          refreshVersion += 1;
          lastRefresh = operation;
          success = true;
        })
        .finally(() => {
          if (currentRefresh === operation) currentRefresh = undefined;
          safelyObserve(() => lifecycle?.finish(session, success));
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
    assertNotAborted(requestOptions.signal);
    const session = getSessionToken();
    const sentVersion = refreshVersion;
    const fetchOptions = { ...requestOptions, method };
    const initial = await attempt(url, fetchOptions, {
      ...(requestContext ? { requestContext } : {}),
      ...(refreshUnauthorized
        ? {
            selectRefresh: () => {
              assertNotAborted(requestOptions.signal);
              assertCurrentSession(session, getSessionToken);
              if (currentRefresh?.session === session) return currentRefresh;
              if (
                sentVersion !== refreshVersion &&
                lastRefresh?.session === session
              ) {
                return lastRefresh;
              }
              return ensureRefresh(session);
            },
          }
        : {}),
    });
    const { operation } = initial;
    if (!operation) return initial.response;

    await waitForRefresh(operation.promise, requestOptions.signal);
    assertNotAborted(requestOptions.signal);
    assertCurrentSession(session, getSessionToken);

    return (
      await attempt(url, fetchOptions, {
        ...(requestContext ? { requestContext } : {}),
        refreshContext: operation.context,
      })
    ).response;
  };
}

function createFixedSession(): () => object {
  const session = {};
  return () => session;
}

function waitForRefresh(
  promise: Promise<void>,
  signal: AbortSignal | null | undefined,
): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(getAbortReason(signal));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(getAbortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function assertNotAborted(signal: AbortSignal | null | undefined): void {
  if (signal?.aborted) throw getAbortReason(signal);
}

function assertCurrentSession(
  session: object,
  getSessionToken: () => object,
): void {
  if (session !== getSessionToken())
    throw new DOMException("Aborted", "AbortError");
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
