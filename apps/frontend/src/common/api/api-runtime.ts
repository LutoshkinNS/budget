import type { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";

import type { ApiError } from "./api-error.ts";
import type { ApiObserver } from "./api-observation.ts";
import { safeObserve } from "./api-observation.ts";
import { createAppQueryClient } from "./app-query.ts";
import {
  type ApiRequestOptions,
  createRefreshState,
  createRequestCore,
} from "./request-validated.ts";

export type ApiTransport = {
  requestValidated<S extends z.ZodType>(
    url: string,
    options: ApiRequestOptions,
    schema: S,
  ): Promise<z.output<S>>;
  requestVoid(url: string, options: ApiRequestOptions): Promise<void>;
};

export type ApiRuntime = {
  transport: ApiTransport;
  queryClient: QueryClient;
  dispose(): void;
};

export type ApiRuntimeDependencies = {
  fetch: typeof globalThis.fetch;
  observe?: ApiObserver;
  notifyError: (feedback: { title: string; message: string }) => void;
};

export function createApiRuntime({
  fetch,
  observe,
  notifyError,
}: ApiRuntimeDependencies): ApiRuntime {
  let isDisposed = false;
  const runtimeObserver: ApiObserver = (event) => {
    if (!isDisposed) safeObserve(observe, event);
  };
  const requestCore = createRequestCore({
    fetch,
    observe: runtimeObserver,
    refreshState: createRefreshState(),
  });
  const queryClient = createAppQueryClient({
    observe: runtimeObserver,
    onQueryError: (error) => {
      if (isDisposed) return;
      notifyError(getErrorFeedback(error));
    },
  });

  return {
    transport: {
      requestValidated: (url, options, schema) =>
        requestCore.requestValidated(url, options, schema),
      requestVoid: (url, options) => requestCore.requestVoid(url, options),
    },
    queryClient,
    dispose: () => {
      if (isDisposed) return;
      isDisposed = true;
      void queryClient.cancelQueries();
    },
  };
}

function getErrorFeedback(error: ApiError) {
  return {
    title: "Не удалось выполнить запрос",
    message: error.message,
  };
}
