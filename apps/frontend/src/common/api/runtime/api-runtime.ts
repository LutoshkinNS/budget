import type { QueryClient } from "@tanstack/react-query";

import {
  API_ERROR_FEEDBACK,
  API_ERROR_KIND,
  type ApiError,
} from "../api-error.ts";
import {
  type ApiTransport,
  type ApiTransportObserver,
  createApiTransport,
} from "../api-transport.ts";
import { createAppQueryClient } from "../app-query.ts";

import {
  type ConnectionRefresh,
  createConnectionRefresh,
} from "./connection-refresh.ts";

export type ApiRuntime = {
  connectionRefresh?: ConnectionRefresh;
  transport: ApiTransport;
  queryClient: QueryClient;
  dispose(): void;
};

export type ApiRuntimeDependencies = {
  fetch: typeof globalThis.fetch;
  notifyError: (feedback: { title: string; message: string }) => void;
  captureMutationFeedback?: (client: QueryClient) => () => boolean;
  getSessionToken?: (client: QueryClient) => object;
  observer?: ApiTransportObserver;
};

export function createApiRuntime({
  fetch,
  notifyError,
  captureMutationFeedback,
  getSessionToken,
  observer,
}: ApiRuntimeDependencies): ApiRuntime {
  let isDisposed = false;
  const connectionRefresh = createConnectionRefresh();
  const transport = createApiTransport(
    fetch,
    observer,
    getSessionToken ? () => getSessionToken(queryClient) : undefined,
    connectionRefresh,
  );
  const captureFeedbackAdmission = (client: QueryClient) => {
    const canNotify = captureMutationFeedback?.(client);
    return () => !isDisposed && (canNotify?.() ?? true);
  };
  const queryClient = createAppQueryClient(
    (error) => {
      if (isDisposed) return;
      notifyError(getErrorFeedback(error, false));
    },
    (error) => {
      if (isDisposed) return;
      notifyError(getErrorFeedback(error, true));
    },
    captureFeedbackAdmission,
  );

  return {
    connectionRefresh,
    transport,
    queryClient,
    dispose: () => {
      if (isDisposed) return;
      isDisposed = true;
      void queryClient.cancelQueries();
    },
  };
}

function getErrorFeedback(error: ApiError, isMutation: boolean) {
  if (isMutation && error.kind === API_ERROR_KIND.invalidResponse) {
    return API_ERROR_FEEDBACK.invalidMutationResponse;
  }

  const defaultFeedback = isMutation
    ? API_ERROR_FEEDBACK.action
    : API_ERROR_FEEDBACK.request;

  return {
    title:
      error.kind === API_ERROR_KIND.invalidResponse
        ? API_ERROR_FEEDBACK.invalidResponse.title
        : defaultFeedback.title,
    message: error.message,
  };
}
