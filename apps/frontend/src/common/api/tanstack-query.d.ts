import "@tanstack/react-query";

import type { ApiError } from "./api-error.ts";

declare module "@tanstack/react-query" {
  interface Register {
    defaultError: unknown;
    queryMeta: Record<string, unknown> & {
      queryErrorNotification?: false;
    };
    mutationMeta: Record<string, unknown> & {
      localFeedback?: boolean;
      handleError?: (
        error: ApiError,
        variables: unknown,
      ) => boolean | void | Promise<boolean | void>;
    };
  }
}
