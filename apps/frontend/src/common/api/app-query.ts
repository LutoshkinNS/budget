import { CancelledError, QueryCache, QueryClient } from "@tanstack/react-query";

import type { ApiError } from "./api-error.ts";
import {
  isApiError,
  isCancellationError,
  normalizeApiError,
} from "./api-error.ts";

export function createAppQueryClient(
  onQueryError: (error: ApiError) => void,
): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (
          query.state.data === undefined ||
          query.meta?.queryErrorNotification === false ||
          isCancelledQueryError(error)
        ) {
          return;
        }

        onQueryError(normalizeApiError(error));
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60,
        retry: (failureCount, error) =>
          getHttpStatus(error) >= 500 && failureCount < 3,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

function getHttpStatus(error: unknown): number {
  if (isApiError(error)) return error.statusCode;
  if (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  ) {
    return error.statusCode;
  }
  return 0;
}

function isCancelledQueryError(error: unknown): boolean {
  return error instanceof CancelledError || isCancellationError(error);
}
