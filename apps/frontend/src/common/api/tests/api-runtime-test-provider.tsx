import { type PropsWithChildren, useEffect, useMemo } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { createApiTransport } from "../api-transport.ts";
import type { ApiRuntime } from "../runtime/api-runtime.ts";
import { ApiRuntimeContext } from "../runtime/api-runtime-context.tsx";

type ApiRuntimeQueryClientProviderProps = PropsWithChildren<{
  client: QueryClient;
}>;

export function ApiRuntimeQueryClientProvider({
  client,
  children,
}: ApiRuntimeQueryClientProviderProps) {
  const runtime = useMemo(() => createTestApiRuntime(client), [client]);

  useEffect(() => () => runtime.dispose(), [runtime]);

  return (
    <ApiRuntimeContext.Provider value={runtime}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ApiRuntimeContext.Provider>
  );
}

function createTestApiRuntime(queryClient: QueryClient): ApiRuntime {
  return {
    transport: createApiTransport((input, init) =>
      globalThis.fetch(input, init),
    ),
    queryClient,
    dispose: () => {
      void queryClient.cancelQueries();
    },
  };
}
