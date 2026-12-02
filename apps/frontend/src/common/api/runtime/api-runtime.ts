import type { QueryClient } from "@tanstack/react-query";

import type { ApiError } from "../api-error.ts";
import { type ApiTransport, createApiTransport } from "../api-transport.ts";
import { createAppQueryClient } from "../app-query.ts";

export type ApiRuntime = {
  transport: ApiTransport;
  queryClient: QueryClient;
  dispose(): void;
};

export type ApiRuntimeDependencies = {
  fetch: typeof globalThis.fetch;
  notifyError: (feedback: { title: string; message: string }) => void;
};

export function createApiRuntime({
  fetch,
  notifyError,
}: ApiRuntimeDependencies): ApiRuntime {
  let isDisposed = false;
  const transport = createApiTransport(fetch);
  const queryClient = createAppQueryClient((error) => {
    if (isDisposed) return;
    notifyError(getErrorFeedback(error));
  });

  return {
    transport,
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
