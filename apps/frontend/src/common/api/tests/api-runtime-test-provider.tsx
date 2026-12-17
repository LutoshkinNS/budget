import { type PropsWithChildren, useEffect, useMemo } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { createApiTransport } from "../api-transport.ts";
import type { ApiRuntime } from "../runtime/api-runtime.ts";
import { ApiRuntimeContext } from "../runtime/api-runtime-context.tsx";
import { createConnectionRefresh } from "../runtime/connection-refresh.ts";

type ApiRuntimeQueryClientProviderProps = PropsWithChildren<{
  client: QueryClient;
  getSessionToken?: () => object;
}>;

export function ApiRuntimeQueryClientProvider({
  client,
  children,
  getSessionToken,
}: ApiRuntimeQueryClientProviderProps) {
  const runtime = useMemo(
    () => createTestApiRuntime(client, getSessionToken),
    [client, getSessionToken],
  );

  useEffect(() => () => runtime.dispose(), [runtime]);

  return (
    <ApiRuntimeContext.Provider value={runtime}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ApiRuntimeContext.Provider>
  );
}

function createTestApiRuntime(
  queryClient: QueryClient,
  getSessionToken?: () => object,
): ApiRuntime {
  const connectionRefresh = createConnectionRefresh();
  return {
    connectionRefresh,
    transport: createApiTransport(
      (input, init) => globalThis.fetch(input, init),
      undefined,
      getSessionToken,
      connectionRefresh,
    ),
    queryClient,
    dispose: () => {
      void queryClient.cancelQueries();
    },
  };
}
