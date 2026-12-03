import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import type { ApiError } from "./api-error.ts";
import {
  isApiError,
  isCancellationError,
  normalizeApiError,
} from "./api-error.ts";

export function createAppQueryClient(
  onQueryError: (error: ApiError) => void,
  onMutationError: (error: ApiError) => void = onQueryError,
  captureMutationFeedback?: (client: QueryClient) => () => boolean,
): QueryClient {
  const feedbackAdmission = new WeakMap<object, () => boolean>();
  const queryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (
          query.state.data === undefined ||
          query.meta?.queryErrorNotification === false ||
          isCancellationError(error)
        ) {
          return;
        }

        onQueryError(normalizeApiError(error));
      },
    }),
    mutationCache: new MutationCache({
      onMutate: (_variables, mutation) => {
        if (!captureMutationFeedback) return;
        try {
          feedbackAdmission.set(mutation, captureMutationFeedback(queryClient));
        } catch {
          console.warn("Mutation feedback admission setup failed");
          feedbackAdmission.set(mutation, () => false);
        }
      },
      onError: async (error, variables, _onMutateResult, mutation) => {
        if (isCancellationError(error)) return;
        const canNotify = feedbackAdmission.get(mutation);
        if (canNotify && !isFeedbackAdmitted(canNotify)) return;

        const apiError = normalizeApiError(error);
        const handleError = mutation.meta?.handleError;

        if (typeof handleError === "function") {
          try {
            if ((await handleError(apiError, variables)) === true) return;
          } catch {
            console.warn("Mutation error handler failed");
          }
        }

        if (canNotify && !isFeedbackAdmitted(canNotify)) return;
        onMutationError(apiError);
      },
      onSettled: (_data, _error, _variables, _onMutateResult, mutation) => {
        feedbackAdmission.delete(mutation);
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
  return queryClient;
}

function isFeedbackAdmitted(canNotify: () => boolean): boolean {
  try {
    return canNotify();
  } catch {
    console.warn("Mutation feedback admission check failed");
    return false;
  }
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
